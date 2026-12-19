//! Everything between the network and the window: pairing, finding the phone again,
//! keeping a session open.

use std::{
    net::SocketAddr,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, RecvTimeoutError},
    },
    time::{Duration, Instant},
};

use easydex_adb::{Error, Identity, pairing};
use easydex_core::{
    diag::Log,
    scrcpy::{self, Codec, Control, Display},
    session::{Config, Event, Session},
};

use crate::{
    find::{Browser, CONNECT, PAIRING},
    qr::Invite,
    store,
    video::{self, Frame},
};

static SERVER: &[u8] = include_bytes!("../../../android/app/src/main/assets/scrcpy-server.bin");

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Screen {
    /// Waiting for the phone to read `qr`, or for the code. `seen` once it shows one.
    Pair {
        qr: String,
        seen: bool,
        error: Option<&'static str>,
    },
    Pairing,
    /// `late` after a while without an answer.
    Searching {
        late: bool,
    },
    Opening,
    Desktop,
    Failed(&'static str),
}

pub enum Command {
    Code(String),
    PairAgain,
    Retry,
}

pub struct Shared {
    pub screen: Mutex<Screen>,
    /// Newest picture not drawn yet.
    pub frame: Mutex<Option<Frame>>,
    session: Mutex<Option<Arc<Session>>>,
    pub log: Arc<Log>,
    quit: AtomicBool,
    /// Tells the window to look again.
    changed: Box<dyn Fn() + Send + Sync>,
}

pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Shared {
    pub fn new(changed: impl Fn() + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self {
            screen: Mutex::new(Screen::Searching { late: false }),
            frame: Mutex::default(),
            session: Mutex::default(),
            log: Arc::default(),
            quit: AtomicBool::new(false),
            changed: Box::new(changed),
        })
    }

    pub fn send(&self, c: Control) {
        if let Some(s) = &*lock(&self.session) {
            s.send(c);
        }
    }

    pub fn quit(&self) {
        self.quit.store(true, Ordering::SeqCst);
        if let Some(s) = &*lock(&self.session) {
            s.stop();
        }
    }

    fn quitting(&self) -> bool {
        self.quit.load(Ordering::SeqCst)
    }

    fn show(&self, screen: Screen) {
        let mut now = lock(&self.screen);
        if *now != screen {
            *now = screen;
            drop(now);
            (self.changed)();
        }
    }
}

/// Runs until [`Shared::quit`]. Returns with the session closed and cleaned up.
pub fn work(s: &Arc<Shared>, commands: &Receiver<Command>, display: Display) {
    let id = match store::identity() {
        Ok(id) => id,
        Err(e) => {
            s.log.add(&format!("no key: {e}"));
            s.show(Screen::Failed("key"));
            return;
        }
    };
    let mut error = None;
    while !s.quitting() {
        let Some(name) = store::phone() else {
            pair(s, commands, &id, error.take());
            continue;
        };
        let Some(code) = connect(s, commands, &id, &name, display) else {
            continue;
        };
        match code {
            "not_authorized" => {
                let _ = store::set_phone(None);
                error = Some(code);
            }
            // The phone left for a moment, or changed ports.
            "lost" | "unreachable" | "timeout" | "io" | "closed" => {
                s.show(Screen::Searching { late: false });
                pause(s, commands, Duration::from_secs(2));
            }
            _ => {
                s.show(Screen::Failed(code));
                pause(s, commands, Duration::MAX);
            }
        }
    }
}

/// Waits for a key press or the end of `limit`.
fn pause(s: &Shared, commands: &Receiver<Command>, limit: Duration) {
    let started = Instant::now();
    while !s.quitting() && started.elapsed() < limit {
        match commands.recv_timeout(Duration::from_millis(200)) {
            Ok(Command::PairAgain) => {
                let _ = store::set_phone(None);
                return;
            }
            Ok(Command::Retry) => return,
            Ok(Command::Code(_)) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn pair(s: &Shared, commands: &Receiver<Command>, id: &Identity, mut error: Option<&'static str>) {
    let mut seen = None;
    let mut invite = Invite::new();
    let Some(browser) = Browser::new(PAIRING) else {
        s.show(Screen::Failed("network"));
        return pause(s, commands, Duration::MAX);
    };
    while !s.quitting() {
        s.show(Screen::Pair {
            qr: invite.text(),
            seen: seen.is_some(),
            error,
        });
        let mut scanned = None;
        if let Some(f) = browser.next(Duration::from_millis(200)) {
            if f.name == invite.name {
                scanned = Some(f.addr);
            } else {
                seen = Some(f.addr);
            }
        }
        let result = if let Some(addr) = scanned {
            s.show(Screen::Pairing);
            pairing::pair_with(addr, &invite.password, id)
        } else {
            let Ok(Command::Code(code)) = commands.try_recv() else {
                continue;
            };
            let Some(addr) = seen else {
                error = Some("no_pairing");
                continue;
            };
            s.show(Screen::Pairing);
            pairing::pair(addr, &code, id)
        };
        match result {
            Ok(name) => {
                s.log.add("paired");
                if let Err(e) = store::set_phone(Some(&name)) {
                    s.log.add(&format!("phone not remembered: {e}"));
                    error = Some("key");
                    continue;
                }
                return;
            }
            Err(e) => {
                s.log.add(&format!("pairing failed: {e}"));
                // The phone closes that port after one try, and opens another with a new code.
                seen = None;
                invite = Invite::new();
                error = Some(match e {
                    Error::WrongCode if scanned.is_none() => "wrong_code",
                    _ => "pairing",
                });
            }
        }
    }
}

/// Where the phone called `name` listens now. `None` when leaving for another reason.
fn search(s: &Shared, commands: &Receiver<Command>, name: &str) -> Option<SocketAddr> {
    let started = Instant::now();
    while !s.quitting() {
        // Asked again from time to time: announcements do get lost.
        let asked = Instant::now();
        let browser = Browser::new(CONNECT);
        while !s.quitting() && asked.elapsed() < Duration::from_secs(12) {
            let late = started.elapsed() > Duration::from_secs(8);
            s.show(Screen::Searching { late });
            let wait = Duration::from_millis(250);
            match &browser {
                Some(b) => {
                    if let Some(f) = b.next(wait)
                        && f.name == name
                    {
                        return Some(f.addr);
                    }
                }
                None => std::thread::sleep(wait),
            }
            if let Ok(Command::PairAgain) = commands.try_recv() {
                let _ = store::set_phone(None);
                return None;
            }
        }
    }
    None
}

/// One session, from finding the phone to the end of it. Returns why it ended, if unasked.
fn connect(
    s: &Arc<Shared>,
    commands: &Receiver<Command>,
    id: &Identity,
    name: &str,
    display: Display,
) -> Option<&'static str> {
    let addr = search(s, commands, name)?;
    s.show(Screen::Opening);
    let cfg = Config {
        addr,
        display,
        // Windows only brings a decoder for this one.
        codec: Codec::H264,
        server: SERVER.to_vec(),
        sha256: scrcpy::SERVER_SHA256,
    };
    let session = match Session::start(id.clone(), cfg, s.log.clone()) {
        Ok(session) => session,
        Err(_) => return Some("session"),
    };
    *lock(&s.session) = Some(session.clone());
    let (to, back) = (s.clone(), s.clone());
    let feed = video::start(
        move |f| {
            *lock(&to.frame) = Some(f);
            to.show(Screen::Desktop);
            (to.changed)();
        },
        move |e| {
            back.log.add(e);
            back.send(Control::ResetVideo);
        },
    );
    match feed {
        Ok(f) => session.attach(Box::new(f)),
        Err(e) => s.log.add(&format!("no video thread: {e}")),
    }
    let end = loop {
        if s.quitting() {
            session.stop();
        }
        if let Some(Event::Ended(code)) = session.poll(Duration::from_millis(200)) {
            break code;
        }
    };
    *lock(&s.session) = None;
    *lock(&s.frame) = None;
    store::save_log(&s.log.text());
    end
}
