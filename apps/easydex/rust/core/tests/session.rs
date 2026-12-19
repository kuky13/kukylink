//! Runs whole sessions against a fake adbd with a fake scrcpy-server.

use std::{
    io::{self, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

use easydex_adb::fake::{FakeAdbd, Peer, Service, identity};
use easydex_core::{
    Event, Session, State,
    scrcpy::{Control, DOWN, Display},
    session::Config,
};

const SERVER: &[u8] = b"not the real server";

#[derive(Default)]
struct World {
    command: Mutex<String>,
    pushed: Mutex<Vec<u8>>,
    control: Mutex<Vec<u8>>,
    attempts: AtomicU32,
    opened: AtomicU32,
    reset: AtomicBool,
    quit: AtomicBool,
    server_gone: AtomicBool,
    janitor: Mutex<String>,
    cleaned: AtomicBool,
    closed: AtomicBool,
}

fn session_header(w: u32, h: u32) -> Vec<u8> {
    [0x8000_0000u32, w, h].iter().flat_map(|v| v.to_be_bytes()).collect()
}

fn frame(n: u8) -> Vec<u8> {
    let mut f = (n as u64).to_be_bytes().to_vec();
    f.extend_from_slice(&300u32.to_be_bytes());
    f.extend_from_slice(&[n; 300]);
    f
}

fn device(w: &Arc<World>, listens_after: u32) -> FakeAdbd {
    let w = w.clone();
    FakeAdbd::start(Arc::new(move |name| -> Option<Service> {
        let w = w.clone();
        if name == "sync:" {
            return Some(Box::new(move |p: Peer| {
                let mut all = Vec::new();
                while let Some(d) = p.recv() {
                    all.extend(d);
                    if all.len() >= 8 && all[all.len() - 8..].starts_with(b"DONE") {
                        break;
                    }
                }
                // The server goes first, then the janitor.
                let mut pushed = w.pushed.lock().unwrap();
                if pushed.is_empty() {
                    *pushed = all;
                }
                let _ = p.send(b"OKAY\0\0\0\0");
            }));
        }
        if let Some(cmd) = name.strip_prefix("shell,v2,raw:CLASSPATH") {
            *w.command.lock().unwrap() = cmd.into();
            return Some(Box::new(move |p: Peer| {
                let _ = p.shell(1, b"[server] INFO: New display: 1920x1080/240 (id=7)\n");
                while !w.quit.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(5));
                }
                w.server_gone.store(true, Ordering::SeqCst);
                let _ = p.shell(3, &[0]);
            }));
        }
        if let Some(cmd) = name.strip_prefix("shell,v2,raw:setsid") {
            *w.janitor.lock().unwrap() = cmd.into();
            return Some(Box::new(move |p: Peer| {
                while !w.server_gone.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(5));
                }
                thread::sleep(Duration::from_millis(300));
                w.cleaned.store(true, Ordering::SeqCst);
                let _ = p.shell(1, b"janitor: done\n");
                let _ = p.shell(3, &[0]);
            }));
        }
        if name.starts_with("shell,v2,raw:sh /data") && name.contains(" close ") {
            w.closed.store(true, Ordering::SeqCst);
        }
        if name.starts_with("shell,") {
            return Some(Box::new(|p: Peer| drop(p.shell(3, &[0]))));
        }
        assert!(name.starts_with("localabstract:scrcpy_"), "{name}");
        if w.attempts.fetch_add(1, Ordering::SeqCst) < listens_after {
            return None;
        }
        match w.opened.fetch_add(1, Ordering::SeqCst) {
            0 => Some(Box::new(move |p: Peer| {
                let mut start = vec![0u8; 65];
                start.extend_from_slice(b"h264");
                start.extend(session_header(1920, 1080));
                // Split in an awkward place on purpose.
                p.send(&start[..70]).unwrap();
                p.send(&start[70..]).unwrap();
                for n in 1.. {
                    if w.reset.swap(false, Ordering::SeqCst) && p.send(&session_header(1280, 720)).is_err() {
                        break;
                    }
                    if p.send(&frame(n as u8)).is_err() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(2));
                }
                w.quit.store(true, Ordering::SeqCst);
            })),
            _ => Some(Box::new(move |p: Peer| {
                while let Some(d) = p.recv() {
                    if d.contains(&17) && d.len() == 1 {
                        w.reset.store(true, Ordering::SeqCst);
                    }
                    w.control.lock().unwrap().extend(d);
                }
                w.quit.store(true, Ordering::SeqCst);
            })),
        }
    }))
}

struct Pipe(Sender<Vec<u8>>);
impl Write for Pipe {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        self.0.send(b.to_vec()).map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(b.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn start(dev: &FakeAdbd, server: &[u8]) -> Arc<Session> {
    let display = Display {
        width: 1920,
        height: 1080,
        dpi: 240,
        fps: 60,
        bitrate: 12_000_000,
    };
    let sum = ring::digest::digest(&ring::digest::SHA256, SERVER);
    let hex: String = sum.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    let cfg = Config {
        addr: dev.addr,
        display,
        codec: Default::default(),
        server: server.into(),
        sha256: hex.leak(),
        pc: false,
    };
    Session::start(identity(), cfg, Arc::default()).unwrap()
}

fn until(s: &Session, want: impl Fn(&Event) -> bool) -> Vec<Event> {
    let t = Instant::now();
    let mut seen = vec![];
    while t.elapsed() < Duration::from_secs(20) {
        if let Some(e) = s.poll(Duration::from_millis(100)) {
            seen.push(e);
            if want(seen.last().unwrap()) {
                return seen;
            }
        }
    }
    panic!("never happened, saw {seen:?}\n{}", s.log.text());
}

#[test]
fn full_session_with_viewer_changes_and_clean_stop() {
    let w = Arc::new(World::default());
    let dev = device(&w, 3);
    let s = start(&dev, SERVER);
    let seen = until(&s, |e| matches!(e, Event::Size(..)));
    assert_eq!(
        seen,
        [
            Event::State(State::Connecting),
            Event::State(State::Starting),
            Event::State(State::Active),
            Event::Size(1920, 1080)
        ]
    );
    assert!(w.command.lock().unwrap().contains("new_display=1920x1080/240"));

    // A late viewer gets a fresh start of stream, never a frame it cannot decode.
    for _ in 0..3 {
        let (tx, rx) = channel();
        s.attach(Box::new(Pipe(tx)));
        let first = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(first, session_header(1280, 720));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap().len(), 312);
        // Dropping the receiver makes the sink fail; the session must survive it.
    }
    assert_eq!(s.size(), Some((1280, 720)));

    s.send(Control::touch(DOWN, 4, 10.0, 20.0));
    let t = Instant::now();
    while !w.control.lock().unwrap().ends_with(&[0; 8]) {
        assert!(t.elapsed() < Duration::from_secs(5));
        thread::sleep(Duration::from_millis(5));
    }
    // The size sent with a touch follows the video.
    assert!(w.control.lock().unwrap().windows(4).any(|b| b == [5, 0, 2, 0xd0]));

    let t = Instant::now();
    while !w.closed.load(Ordering::SeqCst) {
        // Asked again because the janitor may not be there yet.
        s.close_recents();
        assert!(t.elapsed() < Duration::from_secs(5), "{}", s.log.text());
        thread::sleep(Duration::from_millis(20));
    }
    assert!(w.janitor.lock().unwrap().contains(" watch "));
    assert!(w.janitor.lock().unwrap().contains(" 7 2>&1"));

    s.stop();
    let seen = until(&s, |e| matches!(e, Event::Ended(_)));
    assert!(w.cleaned.load(Ordering::SeqCst), "ended before the cleaning did");
    assert!(seen.contains(&Event::State(State::Stopping)));
    assert_eq!(seen.last(), Some(&Event::Ended(None)));
    assert!(w.server_gone.load(Ordering::SeqCst), "stopped before the server quit");
    assert_eq!(dev.violations.load(Ordering::SeqCst), 0);
    assert!(s.log.text().contains("New display: 1920x1080/240 (id=7)"));
}

#[test]
fn lost_connection_is_reported() {
    let w = Arc::new(World::default());
    let dev = device(&w, 0);
    let s = start(&dev, SERVER);
    until(&s, |e| *e == Event::State(State::Active));
    dev.cut();
    assert_eq!(
        until(&s, |e| matches!(e, Event::Ended(_))).last(),
        Some(&Event::Ended(Some("lost")))
    );
}

#[test]
fn server_exit_is_reported() {
    let w = Arc::new(World::default());
    let dev = device(&w, u32::MAX);
    w.quit.store(true, Ordering::SeqCst);
    let s = start(&dev, SERVER);
    assert_eq!(
        until(&s, |e| matches!(e, Event::Ended(_))).last(),
        Some(&Event::Ended(Some("protocol")))
    );
}

#[test]
fn stop_while_starting_is_quick() {
    let w = Arc::new(World::default());
    let dev = device(&w, u32::MAX);
    let s = start(&dev, SERVER);
    until(&s, |e| *e == Event::State(State::Starting));
    let t = Instant::now();
    s.stop();
    assert_eq!(
        until(&s, |e| matches!(e, Event::Ended(_))).last(),
        Some(&Event::Ended(None))
    );
    assert!(t.elapsed() < Duration::from_secs(4));
}

#[test]
fn corrupted_server_and_dead_port_fail() {
    let w = Arc::new(World::default());
    let dev = device(&w, 0);
    let s = start(&dev, b"tampered");
    assert_eq!(
        until(&s, |e| matches!(e, Event::Ended(_))).last(),
        Some(&Event::Ended(Some("protocol")))
    );
    assert!(w.pushed.lock().unwrap().is_empty());
}
