//! Wireless pairing: TLS 1.3, then SPAKE2 over the pairing code bound to that
//! TLS session, then an encrypted exchange of peer information.

use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    ops::DerefMut,
    time::Duration,
};

use ring::{
    aead::{AES_128_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    hkdf,
};
use rustls::{ClientConnection, ConnectionCommon, ServerConnection, SideData, StreamOwned};
use zeroize::Zeroizing;

use crate::{
    error::{Error, Result},
    identity::Identity,
    spake2::{Role, Spake2},
    tls,
};

// The terminating NUL is part of all three: AOSP measures them with `sizeof`.
const EXPORT_LABEL: &[u8] = b"adb-label\0";
const CLIENT_NAME: &[u8] = b"adb pair client\0";
const SERVER_NAME: &[u8] = b"adb pair server\0";
const HKDF_INFO: &[u8] = b"adb pairing_auth aes-128-gcm key";

const VERSION: u8 = 1;
const TYPE_SPAKE2: u8 = 0;
const TYPE_PEER_INFO: u8 = 1;
const PEER_INFO_LEN: usize = 8192;
const MAX_PAYLOAD: usize = PEER_INFO_LEN * 2;
const PEER_RSA_KEY: u8 = 0;
const PEER_GUID: u8 = 1;

const TIMEOUT: Duration = Duration::from_secs(15);

/// Pairs with the adbd listening on `addr` and returns the device GUID.
pub fn pair(addr: SocketAddr, code: &str, id: &Identity) -> Result<String> {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Error::WrongCode);
    }
    pair_with(addr, code, id)
}

/// The same with the password of a QR code, which the phone read from our screen.
pub fn pair_with(addr: SocketAddr, code: &str, id: &Identity) -> Result<String> {
    let sock = connect(addr)?;
    let conn = ClientConnection::new(tls::client(id)?, tls::server_name())?;
    let mut s = StreamOwned::new(conn, sock);
    handshake(&mut s)?;
    let secret = secret(&s.conn, code)?;
    let info = peer_info(PEER_RSA_KEY, id.public_text().as_bytes())?;
    let (_, guid) = exchange(&mut s, Role::Alice, &secret, &info)?;
    Ok(guid)
}

/// Device side of the pairing. Only used by tests and by the CLI, where it lets
/// the official `adb pair` act as an independent peer for this implementation.
pub fn serve_once(sock: TcpStream, code: &str, id: &Identity, guid: &str) -> Result<String> {
    sock.set_read_timeout(Some(TIMEOUT))?;
    let conn = ServerConnection::new(tls::server(id)?)?;
    let mut s = StreamOwned::new(conn, sock);
    handshake(&mut s)?;
    let secret = secret(&s.conn, code)?;
    let (_, key) = exchange(&mut s, Role::Bob, &secret, &peer_info(PEER_GUID, guid.as_bytes())?)?;
    Ok(key)
}

pub(crate) fn connect(addr: SocketAddr) -> Result<TcpStream> {
    let sock = TcpStream::connect_timeout(&addr, Duration::from_secs(5))?;
    sock.set_nodelay(true)?;
    sock.set_read_timeout(Some(TIMEOUT))?;
    sock.set_write_timeout(Some(TIMEOUT))?;
    Ok(sock)
}

fn handshake<C, S>(s: &mut StreamOwned<C, TcpStream>) -> Result<()>
where
    C: DerefMut<Target = ConnectionCommon<S>>,
    S: SideData,
{
    while s.conn.is_handshaking() {
        s.conn.complete_io(&mut s.sock).map_err(|e| Error::Tls(e.to_string()))?;
    }
    Ok(())
}

fn secret<S: SideData>(conn: &ConnectionCommon<S>, code: &str) -> Result<Zeroizing<Vec<u8>>> {
    let exported = Zeroizing::new(conn.export_keying_material([0u8; 64], EXPORT_LABEL, None)?);
    let mut secret = Zeroizing::new(Vec::with_capacity(code.len() + 64));
    secret.extend_from_slice(code.as_bytes());
    secret.extend_from_slice(&exported[..]);
    Ok(secret)
}

fn peer_info(kind: u8, data: &[u8]) -> Result<Vec<u8>> {
    // Leaves room for the terminating zero the receiver expects.
    if data.len() > PEER_INFO_LEN - 2 {
        return Err(Error::Protocol("peer info too long".into()));
    }
    let mut info = vec![0u8; PEER_INFO_LEN];
    info[0] = kind;
    info[1..=data.len()].copy_from_slice(data);
    Ok(info)
}

fn exchange(s: &mut (impl Read + Write), role: Role, secret: &[u8], info: &[u8]) -> Result<(u8, String)> {
    let spake = Spake2::new(role, CLIENT_NAME, SERVER_NAME, secret)?;
    send(s, TYPE_SPAKE2, spake.message())?;
    let theirs = receive(s, TYPE_SPAKE2)?;
    let key = derive_key(&spake.finish(&theirs)?[..])?;

    // Each direction counts its own messages; there is exactly one per side.
    let mut sealed = info.to_vec();
    key.seal_in_place_append_tag(nonce(0), Aad::empty(), &mut sealed)
        .map_err(|_| Error::Protocol("seal".into()))?;
    send(s, TYPE_PEER_INFO, &sealed)?;

    // With the wrong code adbd cannot decrypt our packet and simply hangs up,
    // so from here on a closed connection means exactly that.
    let mut theirs = receive(s, TYPE_PEER_INFO).map_err(|e| match e {
        Error::Io(e) if !matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {
            Error::WrongCode
        }
        e => e,
    })?;
    let plain = key
        .open_in_place(nonce(0), Aad::empty(), &mut theirs)
        .map_err(|_| Error::WrongCode)?;
    if plain.len() != PEER_INFO_LEN {
        return Err(Error::Protocol(format!("peer info has {} bytes", plain.len())));
    }
    let text = plain[1..].split(|b| *b == 0).next().unwrap_or_default();
    Ok((plain[0], String::from_utf8_lossy(text).into_owned()))
}

fn derive_key(material: &[u8]) -> Result<LessSafeKey> {
    let okm = hkdf::Salt::new(hkdf::HKDF_SHA256, &[]).extract(material);
    let key: UnboundKey = okm
        .expand(&[HKDF_INFO], &AES_128_GCM)
        .map_err(|_| Error::Protocol("hkdf".into()))?
        .into();
    Ok(LessSafeKey::new(key))
}

fn nonce(counter: u64) -> Nonce {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(&counter.to_le_bytes());
    Nonce::assume_unique_for_key(n)
}

fn send(s: &mut impl Write, kind: u8, payload: &[u8]) -> Result<()> {
    let mut packet = Vec::with_capacity(6 + payload.len());
    packet.extend_from_slice(&[VERSION, kind]);
    packet.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    packet.extend_from_slice(payload);
    s.write_all(&packet)?;
    s.flush()?;
    Ok(())
}

fn receive(s: &mut impl Read, kind: u8) -> Result<Vec<u8>> {
    let mut head = [0u8; 6];
    s.read_exact(&mut head)?;
    let len = u32::from_be_bytes(head[2..6].try_into().unwrap()) as usize;
    if head[0] != VERSION || head[1] != kind || len == 0 || len > MAX_PAYLOAD {
        return Err(Error::Protocol(format!("unexpected pairing packet {head:?}")));
    }
    let mut payload = vec![0u8; len];
    s.read_exact(&mut payload)?;
    Ok(payload)
}
