//! One desktop, from connecting to adbd until everything is released.

use std::{
    io::{self, Read, Write},
    net::SocketAddr,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{Receiver, RecvTimeoutError, Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

use easydex_adb::{
    Connection, Error, Identity, Stream,
    service::{self, Process},
};
use ring::digest;

use crate::{
    diag::Log,
    janitor,
    scrcpy::{self, Codec, Control, Display, Packet},
};

const SERVER_START: Duration = Duration::from_secs(12);
const SERVER_STOP: Duration = Duration::from_secs(3);
/// The display may take a while to go, and cleaning needs a few slow commands.
const CLEAN: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Connecting,
    Starting,
    Active,
    Stopping,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    State(State),
    /// Video size changed; the viewer must letterbox to it.
    Size(u32, u32),
    /// Last event. `None` after a requested stop, else a stable error code.
    Ended(Option<&'static str>),
    /// The phone's clipboard changed (only with `Config::pc`).
    Clipboard(String),
    /// A file sent with `push_file` arrived in Download (true) or failed.
    Pushed(String, bool),
}

/// Where video goes. Writes must fail rather than block for long.
pub type Sink = Box<dyn Write + Send>;

#[derive(Default)]
struct Viewer {
    sink: Option<Sink>,
    /// Set once a session header was forwarded: frames before it are useless.
    synced: bool,
}

pub struct Session {
    pub log: Arc<Log>,
    size: Arc<(AtomicU32, AtomicU32)>,
    viewer: Arc<Mutex<Viewer>>,
    control: Mutex<Option<Sender<Control>>>,
    events: Mutex<Receiver<Event>>,
    stop: Arc<AtomicBool>,
    close_recents: Arc<AtomicBool>,
    raw: Mutex<Option<Sender<Vec<u8>>>>,
    uploads: Arc<Mutex<Vec<(String, Vec<u8>)>>>,
    audio: Arc<Mutex<Option<Sink>>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Config {
    /// From the `_adb-tls-connect._tcp` advertisement of the phone.
    pub addr: SocketAddr,
    pub display: Display,
    pub codec: Codec,
    pub server: Vec<u8>,
    /// SHA-256 the server must have, in hexadecimal.
    pub sha256: &'static str,
    /// Viewer on a PC: also forward the sound and keep the clipboards in sync.
    pub pc: bool,
}

/// A name that stays inside Download: no folders, no hidden files, no control characters.
pub fn safe_name(name: &str) -> Option<String> {
    let n: String = name.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | '"' | '\'' | '`' | '$')).collect();
    let n = n.trim().trim_start_matches('.').chars().take(180).collect::<String>();
    (!n.is_empty()).then_some(n)
}

pub const PUSH_MAX: usize = 512 * 1024 * 1024;

impl Session {
    pub fn start(id: Identity, cfg: Config, log: Arc<Log>) -> io::Result<Arc<Self>> {
        let (tx, rx) = channel();
        let (control, control_rx) = channel();
        let (raw, raw_rx) = channel();
        let s = Arc::new(Self {
            raw: Mutex::new(Some(raw)),
            uploads: Arc::default(),
            audio: Arc::default(),
            log,
            size: Arc::default(),
            viewer: Arc::default(),
            control: Mutex::new(Some(control)),
            events: Mutex::new(rx),
            stop: Arc::default(),
            close_recents: Arc::default(),
        });
        let run = Run {
            log: s.log.clone(),
            size: s.size.clone(),
            viewer: s.viewer.clone(),
            stop: s.stop.clone(),
            close_recents: s.close_recents.clone(),
            printed: Mutex::default(),
            events: tx,
            uploads: s.uploads.clone(),
            audio: s.audio.clone(),
        };
        thread::Builder::new().name("session".into()).spawn(move || {
            let outcome = run.main(&id, cfg, control_rx, raw_rx);
            lock(&run.viewer).sink = None;
            let reason = match outcome {
                _ if run.stopping() => None,
                Ok(()) => Some("lost"),
                Err(e) => {
                    run.log.add(&format!("session failed: {e}"));
                    Some(match e {
                        Error::Closed => "lost",
                        e => e.code(),
                    })
                }
            };
            run.state(State::Stopped);
            let _ = run.events.send(Event::Ended(reason));
        })?;
        Ok(s)
    }

    /// Next event, or `None` if nothing happens within `timeout`.
    pub fn poll(&self, timeout: Duration) -> Option<Event> {
        match lock(&self.events).recv_timeout(timeout) {
            Ok(e) => Some(e),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => Some(Event::Ended(None)),
        }
    }

    /// Sends video to `sink` from the next keyframe on, replacing any other.
    pub fn attach(&self, sink: Sink) {
        *lock(&self.viewer) = Viewer {
            sink: Some(sink),
            synced: false,
        };
        if self.size().is_some() {
            self.send(Control::ResetVideo);
        }
    }

    pub fn detach(&self) {
        *lock(&self.viewer) = Viewer::default();
    }

    pub fn size(&self) -> Option<(u32, u32)> {
        let s = (self.size.0.load(Ordering::SeqCst), self.size.1.load(Ordering::SeqCst));
        (s.0 != 0).then_some(s)
    }

    /// Never blocks: safe to call from the user interface thread.
    /// Puts `text` on the phone's clipboard; with `paste`, also pastes it where the cursor is.
    pub fn set_clipboard(&self, text: &str, paste: bool) -> bool {
        let mut buf = Vec::new();
        if !scrcpy::set_clipboard(text, paste, &mut buf) {
            return false;
        }
        lock(&self.raw).as_ref().is_some_and(|tx| tx.send(buf).is_ok())
    }

    /// Sends a file to the phone's Download folder. The answer comes as `Event::Pushed`.
    pub fn push_file(&self, name: &str, data: Vec<u8>) -> bool {
        let Some(name) = safe_name(name) else { return false };
        if data.len() > PUSH_MAX {
            return false;
        }
        lock(&self.uploads).push((name, data));
        true
    }

    /// Where the phone's sound goes (PCM s16le, 48 kHz, stereo). Only with `Config::pc`.
    pub fn set_audio(&self, sink: Option<Sink>) {
        *lock(&self.audio) = sink;
    }

    pub fn send(&self, c: Control) {
        if let Some(tx) = &*lock(&self.control) {
            let _ = tx.send(c);
        }
    }

    /// Closes the list of recent apps on the desktop, which One UI may fail to do.
    pub fn close_recents(&self) {
        self.close_recents.store(true, Ordering::SeqCst);
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Run {
    log: Arc<Log>,
    size: Arc<(AtomicU32, AtomicU32)>,
    viewer: Arc<Mutex<Viewer>>,
    stop: Arc<AtomicBool>,
    close_recents: Arc<AtomicBool>,
    /// What the server said until it named its display.
    printed: Mutex<String>,
    events: Sender<Event>,
    uploads: Arc<Mutex<Vec<(String, Vec<u8>)>>>,
    audio: Arc<Mutex<Option<Sink>>>,
}

impl Run {
    fn state(&self, s: State) {
        self.log.add(&format!("state {s:?}"));
        let _ = self.events.send(Event::State(s));
    }

    fn stopping(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    fn checkpoint(&self) -> Result<(), Error> {
        if self.stopping() { Err(Error::Closed) } else { Ok(()) }
    }

    fn main(&self, id: &Identity, cfg: Config, control: Receiver<Control>, raw: Receiver<Vec<u8>>) -> Result<(), Error> {
        let sum = digest::digest(&digest::SHA256, &cfg.server);
        let hex: String = sum.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        if hex != cfg.sha256 {
            return Err(Error::Protocol("bundled server is corrupted".into()));
        }

        self.state(State::Connecting);
        let conn = Connection::open(cfg.addr, id)?;
        self.checkpoint()?;

        self.state(State::Starting);
        let scid = random_scid()?;
        // A new name each time: the server deletes its own file when it starts.
        service::push(&conn, &cfg.server, &scrcpy::jar_path(scid), 0o644)?;
        let display = cfg.display.sanitized();
        let mut server = Process::start(&conn, &scrcpy::command_with(scid, display, cfg.codec, cfg.pc))?;
        let streams = self.open_streams(&conn, &mut server, scid, cfg.pc);
        let (mut video, audio_stream, ctl) = match streams {
            Ok(s) => s,
            Err(e) => {
                // The server normally removes it. Here it may never have run.
                let _ = service::shell(
                    &conn,
                    &format!("rm -f {}", scrcpy::jar_path(scid)),
                    Duration::from_secs(2),
                );
                return Err(e);
            }
        };

        let mut janitor: Option<(Process, u32)> = None;
        let closer = video.writer();
        let control_closer = ctl.writer();
        let audio_closer = audio_stream.as_ref().map(|a| a.writer());
        let outcome = thread::scope(|scope| {
            let (done, finished) = channel::<Result<(), Error>>();
            let events = self.events.clone();
            scope.spawn(move || pump_control(ctl, control, raw, &self.size, events));
            if let Some(mut a) = audio_stream {
                scope.spawn(move || self.pump_audio(&mut a));
            }
            scope.spawn(move || {
                let _ = done.send(self.pump_video(&mut video, cfg.codec));
            });
            let result = loop {
                if self.stopping() {
                    self.state(State::Stopping);
                    break Ok(());
                }
                // On its own line so that the lock is released before the next ones.
                let named = janitor::display(&lock(&self.printed));
                if let Some(id) = named
                    && janitor.is_none()
                {
                    // Without it the desktop still works, and only leaves things behind.
                    let started = service::push(&conn, janitor::SCRIPT.as_bytes(), &janitor::path(scid), 0o600)
                        .and_then(|()| Process::start(&conn, &janitor::watch(scid, id)));
                    match started {
                        Ok(p) => janitor = Some((p, id)),
                        Err(e) => self.log.add(&format!("no janitor: {e}")),
                    }
                    lock(&self.printed).clear();
                }
                let pending: Vec<(String, Vec<u8>)> = std::mem::take(&mut *lock(&self.uploads));
                for (name, data) in pending {
                    let conn = &conn;
                    scope.spawn(move || {
                        let ok = service::push(conn, &data, &format!("/sdcard/Download/{name}"), 0o644)
                            .inspect_err(|e| self.log.add(&format!("file not sent: {e}")))
                            .is_ok();
                        let _ = self.events.send(Event::Pushed(name, ok));
                    });
                }
                if self.close_recents.swap(false, Ordering::SeqCst)
                    && let Some((_, id)) = janitor
                {
                    let conn = &conn;
                    scope.spawn(move || {
                        match service::shell(conn, &janitor::close(scid, id), Duration::from_secs(5)) {
                            Ok(o) => self.log.add(&o.stdout),
                            Err(e) => self.log.add(&format!("recents not closed: {e}")),
                        }
                    });
                }
                match finished.try_recv() {
                    Ok(r) => break r,
                    Err(_) => {
                        if let Some(code) = self.drain_log(&mut server, Duration::from_millis(50))? {
                            self.log.add(&format!("server exited with {code}"));
                            // Dying after it worked is a lost session, which is worth a new
                            // attempt. The video usually ends first and says the same.
                            let worked = self.size.0.load(Ordering::SeqCst) != 0;
                            break Err(if worked {
                                Error::Closed
                            } else {
                                Error::Protocol("server exited".into())
                            });
                        }
                    }
                }
            };
            // Closing both sockets is how the server learns it must quit, which
            // removes the display and restores what it changed.
            closer.close();
            control_closer.close();
            if let Some(a) = &audio_closer {
                a.close();
            }
            result
        });
        let deadline = Instant::now() + SERVER_STOP;
        while Instant::now() < deadline {
            if !matches!(self.drain_log(&mut server, Duration::from_millis(100)), Ok(None)) {
                if let Some((mut p, _)) = janitor {
                    self.await_janitor(&mut p);
                }
                return outcome;
            }
        }
        self.log.add("server did not exit in time");
        outcome
    }

    fn open_streams(&self, conn: &Connection, server: &mut Process, scid: u32, audio: bool) -> Result<(Stream, Option<Stream>, Stream), Error> {
        let name = scrcpy::socket_name(scid);
        let deadline = Instant::now() + SERVER_START;
        loop {
            self.checkpoint()?;
            if let Some(code) = self.drain_log(server, Duration::from_millis(80))? {
                return Err(Error::Protocol(format!("server exited with {code}")));
            }
            // Refused until the server listens.
            match conn.stream(&name) {
                Ok(mut video) => {
                    let mut dummy = [0u8; 1];
                    if video.read_timeout(&mut dummy, Duration::from_secs(5))? == Some(1) {
                        // The server accepts the sockets in this order: video, audio, control.
                        let audio = if audio { Some(conn.stream(&name)?) } else { None };
                        return Ok((video, audio, conn.stream(&name)?));
                    }
                }
                Err(Error::Refused(_)) => {}
                Err(e) => return Err(e),
            }
            if Instant::now() > deadline {
                return Err(io::Error::from(io::ErrorKind::TimedOut).into());
            }
        }
    }

    /// Waits for it on purpose: turning wireless debugging off afterwards may kill it.
    fn await_janitor(&self, p: &mut Process) {
        let deadline = Instant::now() + CLEAN;
        while Instant::now() < deadline {
            match p.next(Duration::from_millis(100)) {
                Ok(Some(service::Event::Stdout(d) | service::Event::Stderr(d))) => {
                    self.log.add(&String::from_utf8_lossy(&d));
                }
                Ok(None) => {}
                // With the connection gone it goes on by itself.
                Ok(Some(service::Event::Exit(_))) | Err(_) => return,
            }
        }
        self.log.add("janitor is slow, left running");
    }

    /// Records what the server prints. Returns its exit status once it ended.
    fn drain_log(&self, server: &mut Process, wait: Duration) -> Result<Option<u8>, Error> {
        match server.next(wait)? {
            Some(service::Event::Stdout(d) | service::Event::Stderr(d)) => {
                let text = String::from_utf8_lossy(&d);
                let mut printed = lock(&self.printed);
                if printed.len() < 4096 {
                    printed.push_str(&text);
                }
                self.log.add(&text);
            }
            Some(service::Event::Exit(code)) => return Ok(Some(code)),
            None => {}
        }
        Ok(None)
    }

    /// Reads the phone's sound at full speed and hands it to the sink, if any.
    fn pump_audio(&self, a: &mut Stream) {
        let mut codec = [0u8; 4];
        if a.read_exact(&mut codec).is_err() {
            return;
        }
        let codec = u32::from_be_bytes(codec);
        if codec != scrcpy::AUDIO_RAW {
            // 0: the phone cannot capture its sound (Android 10 or older); 1: capture failed.
            self.log.add(&format!("no audio ({codec})"));
            return;
        }
        let mut data = Vec::new();
        loop {
            let mut head = [0u8; scrcpy::HEADER];
            if a.read_exact(&mut head).is_err() {
                return;
            }
            let pts = u64::from_be_bytes(head[..8].try_into().unwrap());
            let len = u32::from_be_bytes(head[8..].try_into().unwrap()) as usize;
            if len > 1 << 20 {
                return;
            }
            data.resize(len, 0);
            if a.read_exact(&mut data).is_err() {
                return;
            }
            // Bit 63 marks codec configuration, which raw audio does not need.
            if pts >> 63 == 1 {
                continue;
            }
            let mut sink = lock(&self.audio);
            if let Some(s) = &mut *sink
                && s.write_all(&data).is_err()
            {
                *sink = None;
            }
        }
    }

    /// Always reads at full speed, even with nobody watching: the server gives
    /// up if its socket stays full.
    fn pump_video(&self, video: &mut Stream, codec: Codec) -> Result<(), Error> {
        let lost = |e: io::Error| match e.kind() {
            io::ErrorKind::UnexpectedEof => Error::Closed,
            _ => e.into(),
        };
        scrcpy::read_preamble(video, codec).map_err(lost)?;
        let mut packet = Vec::new();
        loop {
            let mut head = [0u8; scrcpy::HEADER];
            video.read_exact(&mut head).map_err(lost)?;
            packet.clear();
            packet.extend_from_slice(&head);
            let session = match scrcpy::parse_header(&head)? {
                Packet::Session { width, height } => {
                    let first = self.size.0.swap(width, Ordering::SeqCst) == 0;
                    self.size.1.store(height, Ordering::SeqCst);
                    if first {
                        self.state(State::Active);
                    }
                    let _ = self.events.send(Event::Size(width, height));
                    true
                }
                Packet::Frame { len } => {
                    packet.resize(scrcpy::HEADER + len, 0);
                    video.read_exact(&mut packet[scrcpy::HEADER..]).map_err(lost)?;
                    false
                }
            };
            let mut v = lock(&self.viewer);
            v.synced |= session;
            if v.synced
                && let Some(sink) = &mut v.sink
                && sink.write_all(&packet).is_err()
            {
                // Closed or stuck. The next viewer attaches again.
                *v = Viewer::default();
            }
        }
    }
}

fn pump_control(mut ctl: Stream, rx: Receiver<Control>, raw: Receiver<Vec<u8>>, size: &(AtomicU32, AtomicU32), events: Sender<Event>) {
    let mut buf = Vec::new();
    let mut incoming: Vec<u8> = Vec::new();
    loop {
        let got = rx.recv_timeout(Duration::from_millis(50));
        if let Err(RecvTimeoutError::Disconnected) = got {
            return;
        }
        let size = (size.0.load(Ordering::SeqCst), size.1.load(Ordering::SeqCst));
        buf.clear();
        // Whatever piled up while the last write was acknowledged goes together.
        for c in got.ok().into_iter().chain(rx.try_iter()) {
            if size.0 != 0 || c == Control::ResetVideo {
                c.encode(size, &mut buf);
            }
        }
        for b in raw.try_iter() {
            buf.extend_from_slice(&b);
        }
        if !buf.is_empty() && ctl.write_all(&buf).is_err() {
            return;
        }
        // What the phone sends here: clipboard changes. Also notices that the stream was closed.
        let mut chunk = [0u8; 16384];
        loop {
            match ctl.read_timeout(&mut chunk, Duration::ZERO) {
                Ok(Some(0)) | Err(_) => return,
                Ok(Some(n)) => incoming.extend_from_slice(&chunk[..n]),
                Ok(None) => break,
            }
        }
        while let Some(parsed) = scrcpy::parse_device(&incoming) {
            match parsed {
                Ok((msg, used)) => {
                    incoming.drain(..used);
                    if let scrcpy::DeviceMsg::Clipboard(text) = msg {
                        let _ = events.send(Event::Clipboard(text));
                    }
                }
                Err(_) => {
                    incoming.clear();
                    break;
                }
            }
        }
    }
}

fn random_scid() -> Result<u32, Error> {
    let mut b = [0u8; 4];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b)
        .map_err(|_| Error::Protocol("no randomness".into()))?;
    Ok(u32::from_be_bytes(b) & 0x7fff_ffff)
}
