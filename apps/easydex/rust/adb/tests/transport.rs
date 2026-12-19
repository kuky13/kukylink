use std::{
    io::{Read, Write},
    sync::{Arc, Mutex, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

use easydex_adb::{
    Connection, Error,
    fake::{FakeAdbd, Handler, Peer, Service, identity},
    service,
};

fn pattern(len: usize, seed: usize) -> Vec<u8> {
    (0..len).map(|i| (i * 31 + i / 251 + seed) as u8).collect()
}

/// What was pushed: path and content.
type Files = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

fn handler(files: Files) -> Handler {
    Arc::new(move |name| -> Option<Service> {
        let files = files.clone();
        match name {
            "shell,v2,raw:echo" => Some(Box::new(|p: Peer| {
                p.shell(1, b"hel").unwrap();
                p.shell(2, b"warn").unwrap();
                p.shell(1, b"lo\n").unwrap();
                p.shell(3, &[7]).unwrap();
            })),
            "shell,v2,raw:hang" => Some(Box::new(|p: Peer| while p.recv().is_some() {})),
            "echo:" => Some(Box::new(|p: Peer| {
                while let Some(d) = p.recv() {
                    if p.send(&d).is_err() {
                        return;
                    }
                }
            })),
            "flood:" => Some(Box::new(|p: Peer| {
                for i in 0.. {
                    if p.send(&pattern(200_000, i)).is_err() {
                        return;
                    }
                }
            })),
            "sync:" => Some(Box::new(move |p: Peer| sync(&p, &files))),
            _ => None,
        }
    })
}

fn sync(p: &Peer, files: &Mutex<Vec<(String, Vec<u8>)>>) {
    let (mut buf, mut name, mut body) = (Vec::new(), String::new(), Vec::new());
    while let Some(d) = p.recv() {
        buf.extend(d);
        while buf.len() >= 8 {
            let len = u32::from_le_bytes(buf[4..8].try_into().unwrap()) as usize;
            if &buf[..4] == b"DONE" {
                if name.starts_with("/denied") {
                    let mut m = b"FAIL\x06\0\0\0".to_vec();
                    m.extend_from_slice(b"no way");
                    p.send(&m).unwrap();
                } else {
                    files.lock().unwrap().push((name, body));
                    p.send(b"OKAY\0\0\0\0").unwrap();
                }
                return;
            }
            if buf.len() < 8 + len {
                break;
            }
            let chunk: Vec<u8> = buf.drain(..8 + len).skip(8).collect();
            if name.is_empty() {
                name = String::from_utf8(chunk).unwrap()
            } else {
                body.extend(chunk)
            }
        }
    }
}

fn device() -> (FakeAdbd, Files) {
    let files = Arc::default();
    (FakeAdbd::start(handler(Arc::clone(&files))), files)
}

#[test]
fn shell_collects_both_outputs_and_status() {
    let (dev, _) = device();
    let conn = Connection::open(dev.addr, &identity()).unwrap();
    assert_eq!(conn.banner, "device::features=shell_v2");
    let out = service::shell(&conn, "echo", Duration::from_secs(5)).unwrap();
    assert_eq!((out.status, &*out.stdout, &*out.stderr), (7, "hello\n", "warn"));
}

#[test]
fn shell_times_out_and_refusal_is_reported() {
    let (dev, _) = device();
    let conn = Connection::open(dev.addr, &identity()).unwrap();
    assert_eq!(
        service::shell(&conn, "hang", Duration::from_millis(100))
            .err()
            .unwrap()
            .code(),
        "timeout"
    );
    assert!(matches!(conn.stream("nope:"), Err(Error::Refused(_))));
    assert!(!conn.is_closed());
}

#[test]
fn push_keeps_every_byte() {
    let (dev, files) = device();
    let conn = Connection::open(dev.addr, &identity()).unwrap();
    let data = pattern(1_300_001, 3);
    service::push(&conn, &data, "/tmp/x", 0o644).unwrap();
    let files = files.lock().unwrap();
    assert_eq!(files[0].0, "/tmp/x,33188");
    assert!(files[0].1 == data);
    let e = service::push(&conn, b"x", "/denied", 0o644).unwrap_err().to_string();
    assert!(e.contains("no way"), "{e}");
    assert_eq!(dev.violations.load(Ordering::SeqCst), 0);
}

/// A stalled reader must not hold back the other streams.
#[test]
fn streams_are_independent_and_ordered() {
    let (dev, _) = device();
    let conn = Arc::new(Connection::open(dev.addr, &identity()).unwrap());
    let stalled = conn.stream("flood:").unwrap();
    let workers: Vec<_> = (0..4)
        .map(|w| {
            let conn = conn.clone();
            thread::spawn(move || {
                let mut s = conn.stream("echo:").unwrap();
                let mut out = s.writer();
                let sent = pattern(700_000, w);
                let copy = sent.clone();
                let t = thread::spawn(move || out.write_all(&copy).unwrap());
                let mut got = vec![0; sent.len()];
                s.read_exact(&mut got).unwrap();
                t.join().unwrap();
                assert!(got == sent);
            })
        })
        .collect();
    for w in workers {
        w.join().unwrap();
    }
    drop(stalled);
    assert_eq!(dev.violations.load(Ordering::SeqCst), 0);
}

/// Covers the lock order between closing streams and losing the connection.
#[test]
fn abrupt_disconnect_never_hangs() {
    for round in 0..40 {
        let (dev, _) = device();
        let conn = Arc::new(Connection::open(dev.addr, &identity()).unwrap());
        let readers: Vec<_> = (0..4)
            .map(|_| {
                let mut s = conn.stream("flood:").unwrap();
                thread::spawn(move || {
                    let mut buf = [0; 50_000];
                    while matches!(s.read(&mut buf), Ok(n) if n > 0) {}
                })
            })
            .collect();
        thread::sleep(Duration::from_millis(round % 7));
        if round % 2 == 0 {
            dev.cut()
        } else {
            conn.close()
        }
        let t = Instant::now();
        while readers.iter().any(|r| !r.is_finished()) {
            assert!(t.elapsed() < Duration::from_secs(10), "deadlock in round {round}");
            thread::sleep(Duration::from_millis(2));
        }
        assert!(conn.stream("echo:").is_err());
    }
}

#[test]
fn pairing_both_ways_and_wrong_code() {
    use easydex_adb::pairing;
    let run = |theirs: &'static str, ours: &str| {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let t = thread::spawn(move || pairing::serve_once(l.accept().unwrap().0, theirs, &identity(), "guid-1"));
        (pairing::pair(addr, ours, &identity()), t.join().unwrap())
    };
    let (guid, key) = run("012345", "012345");
    assert_eq!(
        (guid.unwrap().as_str(), key.unwrap().as_str()),
        ("guid-1", identity().public_text())
    );
    assert!(matches!(run("012345", "543210").0, Err(Error::WrongCode)));
}
