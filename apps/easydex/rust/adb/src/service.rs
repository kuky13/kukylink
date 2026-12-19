//! Shell commands and file push.

use std::{
    io::{self, Read, Write},
    time::{Duration, Instant},
};

use crate::{
    conn::{Connection, Stream},
    error::{Error, Result},
};

pub struct Output {
    pub status: u8,
    pub stdout: String,
    pub stderr: String,
}

/// A running command that reports its output as it happens.
pub struct Process {
    stream: Stream,
    buf: Vec<u8>,
}

pub enum Event {
    Stdout(Vec<u8>),
    Stderr(Vec<u8>),
    Exit(u8),
}

impl Process {
    pub fn start(conn: &Connection, command: &str) -> Result<Self> {
        Ok(Self {
            stream: conn.stream(&format!("shell,v2,raw:{command}"))?,
            buf: Vec::new(),
        })
    }

    /// Next event, or `None` if nothing happened within `timeout`.
    pub fn next(&mut self, timeout: Duration) -> Result<Option<Event>> {
        let deadline = Instant::now() + timeout;
        loop {
            if self.buf.len() >= 5 {
                let len = u32::from_le_bytes(self.buf[1..5].try_into().unwrap()) as usize;
                if self.buf.len() >= 5 + len {
                    let id = self.buf[0];
                    let data: Vec<u8> = self.buf.drain(..5 + len).skip(5).collect();
                    match id {
                        1 => return Ok(Some(Event::Stdout(data))),
                        2 => return Ok(Some(Event::Stderr(data))),
                        3 => return Ok(Some(Event::Exit(data.first().copied().unwrap_or(255)))),
                        _ => continue,
                    }
                }
            }
            let mut chunk = [0u8; 4096];
            match self
                .stream
                .read_timeout(&mut chunk, deadline.saturating_duration_since(Instant::now()))?
            {
                None => return Ok(None),
                Some(0) => return Err(Error::Closed),
                Some(n) => self.buf.extend_from_slice(&chunk[..n]),
            }
        }
    }
}

pub fn shell(conn: &Connection, command: &str, timeout: Duration) -> Result<Output> {
    let mut p = Process::start(conn, command)?;
    let deadline = Instant::now() + timeout;
    let (mut out, mut err) = (Vec::new(), Vec::new());
    loop {
        match p.next(deadline.saturating_duration_since(Instant::now()))? {
            Some(Event::Stdout(d)) => out.extend(d),
            Some(Event::Stderr(d)) => err.extend(d),
            Some(Event::Exit(status)) => {
                let text = |v: Vec<u8>| String::from_utf8_lossy(&v).into_owned();
                return Ok(Output {
                    status,
                    stdout: text(out),
                    stderr: text(err),
                });
            }
            None => return Err(io::Error::from(io::ErrorKind::TimedOut).into()),
        }
    }
}

/// Writes `data` to `path` with the sync service.
pub fn push(conn: &Connection, data: &[u8], path: &str, mode: u32) -> Result<()> {
    let mut s = conn.stream("sync:")?;
    let target = format!("{path},{}", 0o100000 | mode);
    let mut req = Vec::with_capacity(data.len() + 1024);
    let mut packet = |id: &[u8; 4], len: usize, body: &[u8]| {
        req.extend_from_slice(id);
        req.extend_from_slice(&(len as u32).to_le_bytes());
        req.extend_from_slice(body);
    };
    packet(b"SEND", target.len(), target.as_bytes());
    for chunk in data.chunks(64 * 1024) {
        packet(b"DATA", chunk.len(), chunk);
    }
    // "DONE" carries the modification time in the length field.
    packet(b"DONE", 0, &[]);
    s.write_all(&req)?;

    let mut head = [0u8; 8];
    s.read_exact(&mut head)?;
    if &head[..4] == b"OKAY" {
        return Ok(());
    }
    let len = u32::from_le_bytes(head[4..].try_into().unwrap()).min(1024) as usize;
    let mut reason = vec![0u8; len];
    let _ = s.read_exact(&mut reason);
    Err(Error::Protocol(format!(
        "push failed: {}",
        String::from_utf8_lossy(&reason)
    )))
}
