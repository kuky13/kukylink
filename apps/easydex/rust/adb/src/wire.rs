//! ADB message framing: a 24-byte little-endian header and an optional payload.

use std::io::{Read, Write};

use crate::error::{Error, Result};

pub const CNXN: u32 = u32::from_le_bytes(*b"CNXN");
pub const AUTH: u32 = u32::from_le_bytes(*b"AUTH");
pub const OPEN: u32 = u32::from_le_bytes(*b"OPEN");
pub const OKAY: u32 = u32::from_le_bytes(*b"OKAY");
pub const CLSE: u32 = u32::from_le_bytes(*b"CLSE");
pub const WRTE: u32 = u32::from_le_bytes(*b"WRTE");
pub const STLS: u32 = u32::from_le_bytes(*b"STLS");

/// First version that does not require payload checksums.
pub const VERSION: u32 = 0x0100_0001;
pub const STLS_VERSION: u32 = 0x0100_0000;
pub const MAX_PAYLOAD: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    pub command: u32,
    pub arg0: u32,
    pub arg1: u32,
    pub payload: Vec<u8>,
}

impl Message {
    pub fn new(command: u32, arg0: u32, arg1: u32, payload: impl Into<Vec<u8>>) -> Self {
        Self {
            command,
            arg0,
            arg1,
            payload: payload.into(),
        }
    }

    pub fn encode(&self) -> Vec<u8> {
        encode(self.command, self.arg0, self.arg1, &self.payload)
    }

    pub fn read(r: &mut impl Read) -> Result<Self> {
        let mut head = [0u8; 24];
        r.read_exact(&mut head)?;
        let word = |i: usize| u32::from_le_bytes(head[i * 4..i * 4 + 4].try_into().unwrap());
        let (command, len) = (word(0), word(3) as usize);
        if word(5) != !command || len > MAX_PAYLOAD {
            return Err(Error::Protocol("invalid message header".into()));
        }
        let mut payload = vec![0u8; len];
        r.read_exact(&mut payload)?;
        Ok(Self {
            command,
            arg0: word(1),
            arg1: word(2),
            payload,
        })
    }

    pub fn write(&self, w: &mut impl Write) -> Result<()> {
        w.write_all(&self.encode())?;
        w.flush()?;
        Ok(())
    }
}

pub fn encode(command: u32, arg0: u32, arg1: u32, payload: &[u8]) -> Vec<u8> {
    let sum = payload.iter().fold(0u32, |a, b| a.wrapping_add(*b as u32));
    let mut out = Vec::with_capacity(24 + payload.len());
    for w in [command, arg0, arg1, payload.len() as u32, sum, !command] {
        out.extend_from_slice(&w.to_le_bytes());
    }
    out.extend_from_slice(payload);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let m = Message::new(WRTE, 7, 9, *b"hello");
        assert_eq!(Message::read(&mut &m.encode()[..]).unwrap(), m);
    }

    #[test]
    fn rejects_bad_magic_and_huge_payload() {
        let mut b = Message::new(OKAY, 1, 2, []).encode();
        b[20] ^= 1;
        assert!(Message::read(&mut &b[..]).is_err());
        let mut b = Message::new(OKAY, 1, 2, []).encode();
        b[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(Message::read(&mut &b[..]).is_err());
    }
}
