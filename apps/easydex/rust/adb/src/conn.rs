//! Authenticated connection to adbd and its multiplexed streams.
//!
//! One thread reads the socket and one writes it. Ciphertext is queued while the
//! TLS lock is held, so records keep their order and the reader never blocks on
//! a slow peer: that rules out both sides waiting on each other's full buffers.

use std::{
    collections::{HashMap, VecDeque},
    io::{self, Read, Write},
    net::{Shutdown, SocketAddr, TcpStream},
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

use rustls::ClientConnection;

use crate::{
    error::{Error, Result},
    identity::Identity,
    pairing, tls,
    wire::{self, Message},
};

const OPEN_TIMEOUT: Duration = Duration::from_secs(10);
/// Keeps single writes well under the peer's limit and the queue short.
const MAX_WRITE: usize = 256 * 1024;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

struct Shared {
    tls: Mutex<ClientConnection>,
    out: Sender<Vec<u8>>,
    sock: TcpStream,
    streams: Mutex<HashMap<u32, Arc<Inner>>>,
    next_id: AtomicU32,
    max_write: usize,
    closed: AtomicBool,
}

/// Owning handle. Dropping it closes the socket and every stream.
pub struct Connection {
    shared: Arc<Shared>,
    pub banner: String,
}

impl Connection {
    /// Connects to the port advertised as `_adb-tls-connect._tcp`.
    pub fn open(addr: SocketAddr, id: &Identity) -> Result<Self> {
        let mut sock = pairing::connect(addr)?;
        Message::new(
            wire::CNXN,
            wire::VERSION,
            wire::MAX_PAYLOAD as u32,
            *b"host::features=shell_v2",
        )
        .write(&mut sock)?;
        match Message::read(&mut sock)?.command {
            wire::STLS => {}
            // Classic `adb tcpip` port, which needs an on-screen prompt instead.
            wire::AUTH => return Err(Error::Protocol("port does not offer wireless debugging".into())),
            c => return Err(Error::Protocol(format!("unexpected reply {c:08x}"))),
        }
        Message::new(wire::STLS, wire::STLS_VERSION, 0, []).write(&mut sock)?;

        let mut conn = ClientConnection::new(tls::client(id)?, tls::server_name())?;
        while conn.is_handshaking() {
            conn.complete_io(&mut sock).map_err(|e| Error::Tls(e.to_string()))?;
        }
        // In TLS 1.3 a rejected client certificate only shows up on the first read.
        let hello = Message::read(&mut rustls::Stream::new(&mut conn, &mut sock)).map_err(|e| match e {
            Error::Io(e) if !matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => {
                Error::NotAuthorized
            }
            e => e,
        })?;
        if hello.command != wire::CNXN {
            return Err(Error::Protocol("expected CNXN after TLS".into()));
        }
        conn.set_buffer_limit(None);
        sock.set_read_timeout(None)?;

        let (out, rx) = channel();
        let shared = Arc::new(Shared {
            tls: Mutex::new(conn),
            out,
            sock: sock.try_clone()?,
            streams: Mutex::default(),
            next_id: AtomicU32::new(1),
            max_write: (hello.arg1 as usize).clamp(4096, MAX_WRITE),
            closed: AtomicBool::new(false),
        });
        let writer = sock.try_clone()?;
        spawn("adb-write", {
            let s = shared.clone();
            move || write_loop(&s, writer, rx)
        })?;
        spawn("adb-read", {
            let s = shared.clone();
            move || {
                let _ = read_loop(&s, sock);
                s.shut();
            }
        })?;
        Ok(Self {
            shared,
            banner: String::from_utf8_lossy(&hello.payload).into_owned(),
        })
    }

    /// Opens a service such as `shell,v2,raw:id` or `localabstract:name`.
    pub fn stream(&self, service: &str) -> Result<Stream> {
        let s = &self.shared;
        let id = s.next_id.fetch_add(1, Ordering::Relaxed);
        let inner = Arc::new(Inner::default());
        lock(&s.streams).insert(id, inner.clone());
        if s.closed.load(Ordering::SeqCst) {
            inner.close();
        }
        let stream = Stream {
            id,
            inner,
            shared: s.clone(),
            current: Vec::new(),
            pos: 0,
        };
        let mut name = service.as_bytes().to_vec();
        name.push(0);
        s.send(wire::OPEN, id, 0, &name)?;

        let deadline = Instant::now() + OPEN_TIMEOUT;
        let mut st = lock(&stream.inner.state);
        while st.remote == 0 {
            if st.closed {
                return Err(if s.closed.load(Ordering::SeqCst) {
                    Error::Closed
                } else {
                    Error::Refused(service.into())
                });
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(io::Error::from(io::ErrorKind::TimedOut).into());
            }
            st = stream
                .inner
                .cond
                .wait_timeout(st, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
        drop(st);
        Ok(stream)
    }

    pub fn is_closed(&self) -> bool {
        self.shared.closed.load(Ordering::SeqCst)
    }

    pub fn close(&self) {
        self.shared.shut();
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.close();
    }
}

fn spawn(name: &str, f: impl FnOnce() + Send + 'static) -> Result<()> {
    thread::Builder::new().name(name.into()).spawn(f)?;
    Ok(())
}

impl Shared {
    fn send(&self, command: u32, arg0: u32, arg1: u32, payload: &[u8]) -> Result<()> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(Error::Closed);
        }
        let mut tls = lock(&self.tls);
        tls.writer().write_all(&wire::encode(command, arg0, arg1, payload))?;
        self.flush(&mut tls)
    }

    /// Must be called with the TLS lock held, hence the parameter.
    fn flush(&self, tls: &mut ClientConnection) -> Result<()> {
        let mut records = Vec::new();
        while tls.wants_write() {
            tls.write_tls(&mut records)?;
        }
        if !records.is_empty() {
            self.out.send(records).map_err(|_| Error::Closed)?;
        }
        Ok(())
    }

    fn shut(&self) {
        self.closed.store(true, Ordering::SeqCst);
        let _ = self.sock.shutdown(Shutdown::Both);
        // An empty buffer tells the writer thread to finish.
        let _ = self.out.send(Vec::new());
        // Never hold the map and a stream at once: other threads take them the other way round.
        let streams = std::mem::take(&mut *lock(&self.streams));
        for s in streams.into_values() {
            s.close();
        }
    }
}

fn write_loop(shared: &Shared, mut sock: TcpStream, rx: Receiver<Vec<u8>>) {
    while let Ok(buf) = rx.recv() {
        if buf.is_empty() {
            return;
        }
        if sock.write_all(&buf).is_err() {
            shared.shut();
            return;
        }
    }
}

fn read_loop(shared: &Shared, mut sock: TcpStream) -> Result<()> {
    let mut cipher = vec![0u8; 64 * 1024];
    let mut plain: Vec<u8> = Vec::new();
    loop {
        // Parse first: the handshake may have left application data behind.
        {
            let mut tls = lock(&shared.tls);
            let state = tls.process_new_packets()?;
            let start = plain.len();
            plain.resize(start + state.plaintext_bytes_to_read(), 0);
            if plain.len() > start {
                tls.reader().read_exact(&mut plain[start..])?;
            }
            shared.flush(&mut tls)?;
        }
        let mut used = 0;
        while plain.len() - used >= 24 {
            let len = u32::from_le_bytes(plain[used + 12..used + 16].try_into().unwrap()) as usize;
            if len <= wire::MAX_PAYLOAD && plain.len() - used < 24 + len {
                break;
            }
            let msg = Message::read(&mut &plain[used..])?;
            used += 24 + len;
            dispatch(shared, msg);
        }
        plain.drain(..used);

        let n = sock.read(&mut cipher)?;
        if n == 0 {
            return Err(Error::Closed);
        }
        let mut chunk = &cipher[..n];
        let mut tls = lock(&shared.tls);
        while !chunk.is_empty() {
            tls.read_tls(&mut chunk)?;
            let state = tls.process_new_packets()?;
            let start = plain.len();
            plain.resize(start + state.plaintext_bytes_to_read(), 0);
            if plain.len() > start {
                tls.reader().read_exact(&mut plain[start..])?;
            }
        }
    }
}

fn dispatch(shared: &Shared, msg: Message) {
    let Some(stream) = lock(&shared.streams).get(&msg.arg1).cloned() else {
        // A stream we already dropped: tell the device so it stops sending.
        if msg.command == wire::WRTE || (msg.command == wire::OKAY && msg.arg1 != 0) {
            let _ = shared.send(wire::CLSE, msg.arg1, msg.arg0, &[]);
        }
        return;
    };
    let mut st = lock(&stream.state);
    match msg.command {
        wire::OKAY => {
            st.remote = msg.arg0;
            st.can_write = true;
        }
        wire::WRTE if st.remote == msg.arg0 => st.rx.push_back(msg.payload),
        wire::CLSE => st.closed = true,
        _ => {}
    }
    let closed = st.closed;
    drop(st);
    stream.cond.notify_all();
    if closed {
        lock(&shared.streams).remove(&msg.arg1);
    }
}

#[derive(Default)]
struct Inner {
    state: Mutex<State>,
    cond: Condvar,
}

#[derive(Default)]
struct State {
    remote: u32,
    can_write: bool,
    closed: bool,
    rx: VecDeque<Vec<u8>>,
}

impl Inner {
    fn close(&self) {
        lock(&self.state).closed = true;
        self.cond.notify_all();
    }
}

/// A bidirectional byte stream. Reads acknowledge data only when it is
/// consumed, so a slow reader pushes back on the device.
pub struct Stream {
    id: u32,
    inner: Arc<Inner>,
    shared: Arc<Shared>,
    current: Vec<u8>,
    pos: usize,
}

impl Stream {
    /// A handle that can write or close from another thread.
    pub fn writer(&self) -> StreamWriter {
        StreamWriter {
            id: self.id,
            inner: self.inner.clone(),
            shared: self.shared.clone(),
        }
    }

    /// Reads whatever arrives within `timeout`; `None` means nothing did.
    pub fn read_timeout(&mut self, buf: &mut [u8], timeout: Duration) -> io::Result<Option<usize>> {
        let deadline = Instant::now() + timeout;
        while self.pos == self.current.len() {
            let mut st = lock(&self.inner.state);
            loop {
                if let Some(next) = st.rx.pop_front() {
                    let remote = st.remote;
                    drop(st);
                    self.current = next;
                    self.pos = 0;
                    let _ = self.shared.send(wire::OKAY, self.id, remote, &[]);
                    break;
                }
                if st.closed {
                    return Ok(Some(0));
                }
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Ok(None);
                }
                st = self
                    .inner
                    .cond
                    .wait_timeout(st, left)
                    .unwrap_or_else(PoisonError::into_inner)
                    .0;
            }
        }
        let n = buf.len().min(self.current.len() - self.pos);
        buf[..n].copy_from_slice(&self.current[self.pos..self.pos + n]);
        self.pos += n;
        Ok(Some(n))
    }
}

impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            if let Some(n) = self.read_timeout(buf, Duration::from_secs(3600))? {
                return Ok(n);
            }
        }
    }
}

impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        write(&self.shared, &self.inner, self.id, buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        close(&self.shared, &self.inner, self.id);
    }
}

pub struct StreamWriter {
    id: u32,
    inner: Arc<Inner>,
    shared: Arc<Shared>,
}

impl StreamWriter {
    pub fn close(&self) {
        close(&self.shared, &self.inner, self.id);
    }
}

impl Write for StreamWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        write(&self.shared, &self.inner, self.id, buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn write(shared: &Shared, inner: &Inner, id: u32, buf: &[u8]) -> io::Result<usize> {
    if buf.is_empty() {
        return Ok(0);
    }
    let mut st = lock(&inner.state);
    while !st.can_write && !st.closed {
        st = inner.cond.wait(st).unwrap_or_else(PoisonError::into_inner);
    }
    if st.closed {
        return Err(io::ErrorKind::BrokenPipe.into());
    }
    st.can_write = false;
    let remote = st.remote;
    drop(st);
    let n = buf.len().min(shared.max_write);
    shared
        .send(wire::WRTE, id, remote, &buf[..n])
        .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
    Ok(n)
}

fn close(shared: &Shared, inner: &Inner, id: u32) {
    if lock(&shared.streams).remove(&id).is_some() {
        let remote = lock(&inner.state).remote;
        let _ = shared.send(wire::CLSE, id, remote, &[]);
    }
    inner.close();
}
