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
}

impl Session {
    pub fn start(id: Identity, cfg: Config, log: Arc<Log>) -> io::Result<Arc<Self>> {
        let (tx, rx) = channel();
        let (control, control_rx) = channel();
        let s = Arc::new(Self {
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
        };
        thread::Builder::new().name("session".into()).spawn(move || {
            let outcome = run.main(&id, cfg, control_rx);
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

    fn main(&self, id: &Identity, cfg: Config, control: Receiver<Control>) -> Result<(), Error> {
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
        let mut server = Process::start(&conn, &scrcpy::command(scid, display, cfg.codec))?;
        let streams = self.open_streams(&conn, &mut server, scid);
        let (mut video, ctl) = match streams {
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
        let outcome = thread::scope(|scope| {
            let (done, finished) = channel::<Result<(), Error>>();
            scope.spawn(move || pump_control(ctl, control, &self.size));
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

    fn open_streams(&self, conn: &Connection, server: &mut Process, scid: u32) -> Result<(Stream, Stream), Error> {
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
                        return Ok((video, conn.stream(&name)?));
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

fn pump_control(mut ctl: Stream, rx: Receiver<Control>, size: &(AtomicU32, AtomicU32)) {
    let mut buf = Vec::new();
    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(first) => {
                let size = (size.0.load(Ordering::SeqCst), size.1.load(Ordering::SeqCst));
                buf.clear();
                // Whatever piled up while the last write was acknowledged goes together.
                for c in std::iter::once(first).chain(rx.try_iter()) {
                    if size.0 != 0 || c == Control::ResetVideo {
                        c.encode(size, &mut buf);
                    }
                }
                if ctl.write_all(&buf).is_err() {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                // Also notices that the stream was closed.
                if matches!(ctl.read_timeout(&mut [0; 64], Duration::ZERO), Ok(Some(0)) | Err(_)) {
                    return;
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn random_scid() -> Result<u32, Error> {
    let mut b = [0u8; 4];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b)
        .map_err(|_| Error::Protocol("no randomness".into()))?;
    Ok(u32::from_be_bytes(b) & 0x7fff_ffff)
}
