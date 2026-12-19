//! A small adbd stand-in for tests. It shares no multiplexing code with the
//! client on purpose, and records protocol violations it sees.

use std::{
    collections::HashMap,
    io::{self, Read, Write},
    net::{Shutdown, SocketAddr, TcpListener, TcpStream},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, AtomicUsize, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
    thread,
    time::Duration,
};

use rustls::ServerConnection;

use crate::{
    identity::Identity,
    pubkey, tls,
    wire::{self, Message},
};

/// Throwaway key, used by tests only.
pub fn identity() -> Identity {
    let body: String = include_str!("../testdata/test_key.b64")
        .lines()
        .filter(|l| !l.starts_with(['#', '-']))
        .collect();
    Identity::from_pkcs8(&pubkey::unbase64(&body)).expect("test key")
}

pub type Service = Box<dyn FnOnce(Peer) + Send>;
/// Returns what serves a stream, or `None` to refuse it.
pub type Handler = Arc<dyn Fn(&str) -> Option<Service> + Send + Sync>;

pub struct FakeAdbd {
    pub addr: SocketAddr,
    links: Arc<Mutex<Vec<Arc<Link>>>>,
    pub violations: Arc<AtomicUsize>,
}

struct Link {
    sock: TcpStream,
    tls: Mutex<ServerConnection>,
}

impl Link {
    fn send(&self, m: Message) -> io::Result<()> {
        let mut tls = self.tls.lock().unwrap();
        // Small pieces: rustls bounds how much plaintext it buffers.
        for piece in m.encode().chunks(16 * 1024) {
            tls.writer().write_all(piece)?;
            while tls.wants_write() {
                tls.write_tls(&mut &self.sock)?;
            }
        }
        Ok(())
    }
}

/// Device end of one stream.
pub struct Peer {
    local: u32,
    remote: u32,
    link: Arc<Link>,
    data: Receiver<Vec<u8>>,
    acks: Receiver<()>,
    pending: Arc<AtomicUsize>,
}

impl Peer {
    /// Next payload, acknowledged on delivery. `None` once the client closed.
    pub fn recv(&self) -> Option<Vec<u8>> {
        let d = self.data.recv().ok()?;
        self.pending.fetch_sub(1, Ordering::SeqCst);
        let _ = self.link.send(Message::new(wire::OKAY, self.local, self.remote, []));
        Some(d)
    }

    /// Sends and waits for the acknowledgement, as adbd does.
    pub fn send(&self, data: &[u8]) -> io::Result<()> {
        self.link
            .send(Message::new(wire::WRTE, self.local, self.remote, data))?;
        self.acks
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| io::ErrorKind::BrokenPipe.into())
    }

    /// One shell v2 packet: 1 stdout, 2 stderr, 3 exit status.
    pub fn shell(&self, id: u8, data: &[u8]) -> io::Result<()> {
        let mut p = vec![id];
        p.extend_from_slice(&(data.len() as u32).to_le_bytes());
        p.extend_from_slice(data);
        self.send(&p)
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.link.send(Message::new(wire::CLSE, self.local, self.remote, []));
    }
}

struct Open {
    data: Sender<Vec<u8>>,
    acks: Sender<()>,
    pending: Arc<AtomicUsize>,
}

impl FakeAdbd {
    pub fn start(handler: Handler) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let links: Arc<Mutex<Vec<Arc<Link>>>> = Arc::default();
        let violations = Arc::new(AtomicUsize::new(0));
        let (l, v) = (links.clone(), violations.clone());
        thread::spawn(move || {
            for sock in listener.incoming().flatten() {
                let (l, v, h) = (l.clone(), v.clone(), handler.clone());
                thread::spawn(move || serve(sock, &l, &v, &h));
            }
        });
        Self {
            addr,
            links,
            violations,
        }
    }

    /// Drops every connection, as when Wi-Fi goes away.
    pub fn cut(&self) {
        for l in self.links.lock().unwrap().drain(..) {
            let _ = l.sock.shutdown(Shutdown::Both);
        }
    }
}

fn serve(mut sock: TcpStream, links: &Mutex<Vec<Arc<Link>>>, violations: &AtomicUsize, handler: &Handler) {
    let hello = Message::read(&mut sock).unwrap();
    assert_eq!(hello.command, wire::CNXN);
    Message::new(wire::STLS, wire::STLS_VERSION, 0, [])
        .write(&mut sock)
        .unwrap();
    assert_eq!(Message::read(&mut sock).unwrap().command, wire::STLS);
    let mut conn = ServerConnection::new(tls::server(&identity()).unwrap()).unwrap();
    while conn.is_handshaking() {
        if conn.complete_io(&mut sock).is_err() {
            return;
        }
    }
    let link = Arc::new(Link {
        sock: sock.try_clone().unwrap(),
        tls: Mutex::new(conn),
    });
    links.lock().unwrap().push(link.clone());
    link.send(Message::new(
        wire::CNXN,
        wire::VERSION,
        wire::MAX_PAYLOAD as u32,
        *b"device::features=shell_v2",
    ))
    .unwrap();

    let next = AtomicU32::new(1000);
    let mut streams: HashMap<u32, Open> = HashMap::new();
    let mut plain = Vec::new();
    let mut cipher = [0u8; 16 * 1024];
    loop {
        let Ok(n) = sock.read(&mut cipher) else { return };
        if n == 0 {
            return;
        }
        {
            let mut tls = link.tls.lock().unwrap();
            let mut chunk = &cipher[..n];
            while !chunk.is_empty() {
                tls.read_tls(&mut chunk).unwrap();
                let Ok(state) = tls.process_new_packets() else { return };
                let start = plain.len();
                plain.resize(start + state.plaintext_bytes_to_read(), 0);
                if plain.len() > start {
                    tls.reader().read_exact(&mut plain[start..]).unwrap();
                }
            }
        }
        while let Ok(m) = Message::read(&mut &plain[..]) {
            plain.drain(..24 + m.payload.len());
            match m.command {
                wire::OPEN => {
                    let name = String::from_utf8_lossy(&m.payload);
                    let name = name.trim_end_matches('\0');
                    let Some(service) = handler(name) else {
                        link.send(Message::new(wire::CLSE, 0, m.arg0, [])).unwrap();
                        continue;
                    };
                    let local = next.fetch_add(1, Ordering::SeqCst);
                    let (data, data_rx) = channel();
                    let (acks, acks_rx) = channel();
                    let pending = Arc::new(AtomicUsize::new(0));
                    streams.insert(
                        local,
                        Open {
                            data,
                            acks,
                            pending: pending.clone(),
                        },
                    );
                    link.send(Message::new(wire::OKAY, local, m.arg0, [])).unwrap();
                    let peer = Peer {
                        local,
                        remote: m.arg0,
                        link: link.clone(),
                        data: data_rx,
                        acks: acks_rx,
                        pending,
                    };
                    thread::spawn(move || service(peer));
                }
                wire::WRTE => {
                    if let Some(s) = streams.get(&m.arg1) {
                        // The client must wait for our OKAY before writing again.
                        if s.pending.fetch_add(1, Ordering::SeqCst) > 0 {
                            violations.fetch_add(1, Ordering::SeqCst);
                        }
                        let _ = s.data.send(m.payload);
                    }
                }
                wire::OKAY => {
                    if let Some(s) = streams.get(&m.arg1) {
                        let _ = s.acks.send(());
                    }
                }
                wire::CLSE => {
                    streams.remove(&m.arg1);
                }
                _ => {
                    violations.fetch_add(1, Ordering::SeqCst);
                }
            }
        }
    }
}
