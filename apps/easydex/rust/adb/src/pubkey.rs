//! Android's RSA-2048 public key format (`libcrypto_utils/android_pubkey`).

use crate::error::{Error, Result};

const MODULUS: usize = 256;
pub const ENCODED: usize = 4 + 4 + MODULUS + MODULUS + 4;

/// Encodes a big-endian modulus and its exponent.
pub fn encode(modulus_be: &[u8], exponent: u32) -> Result<[u8; ENCODED]> {
    if modulus_be.len() != MODULUS || modulus_be[0] & 0x80 == 0 || modulus_be[MODULUS - 1] & 1 == 0 {
        return Err(Error::Key("ADB needs a 2048-bit RSA key".into()));
    }
    let mut n = [0u32; 64];
    for (i, chunk) in modulus_be.rchunks_exact(4).enumerate() {
        n[i] = u32::from_be_bytes(chunk.try_into().unwrap());
    }

    // n0inv = -1/n[0] mod 2^32, by Newton iteration.
    let mut inv = 1u32;
    for _ in 0..5 {
        inv = inv.wrapping_mul(2u32.wrapping_sub(n[0].wrapping_mul(inv)));
    }

    let mut out = [0u8; ENCODED];
    out[0..4].copy_from_slice(&64u32.to_le_bytes());
    out[4..8].copy_from_slice(&inv.wrapping_neg().to_le_bytes());
    put_words(&mut out[8..8 + MODULUS], &n);
    put_words(&mut out[8 + MODULUS..8 + 2 * MODULUS], &r_squared(&n));
    out[ENCODED - 4..].copy_from_slice(&exponent.to_le_bytes());
    Ok(out)
}

fn put_words(out: &mut [u8], words: &[u32; 64]) {
    for (dst, w) in out.chunks_exact_mut(4).zip(words) {
        dst.copy_from_slice(&w.to_le_bytes());
    }
}

/// `2^4096 mod n` by repeated doubling.
fn r_squared(n: &[u32; 64]) -> [u32; 64] {
    let mut x = [0u32; 64];
    x[0] = 1;
    for _ in 0..4096 {
        let mut carry = 0;
        for w in &mut x {
            let top = *w >> 31;
            *w = *w << 1 | carry;
            carry = top;
        }
        if carry == 1 || x.iter().rev().ge(n.iter().rev()) {
            let mut borrow = 0i64;
            for (w, m) in x.iter_mut().zip(n) {
                let d = *w as i64 - *m as i64 + borrow;
                *w = d as u32;
                borrow = d >> 32;
            }
        }
    }
    x
}

/// The text form ADB exchanges: base64 key, a space and a label.
pub fn to_text(encoded: &[u8; ENCODED], label: &str) -> String {
    format!("{} {label}", base64(encoded))
}

pub fn base64(data: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let v = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            s.push(if i <= c.len() {
                ABC[(v >> (18 - 6 * i) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    s
}

/// Only test fixtures need to decode.
#[cfg(any(test, feature = "fake"))]
pub(crate) fn unbase64(text: &str) -> Vec<u8> {
    let (mut acc, mut bits, mut out) = (0u32, 0, Vec::new());
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        acc = acc << 6 | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_vectors() {
        for (i, o) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foobar", "Zm9vYmFy"),
        ] {
            assert_eq!(base64(i.as_bytes()), o);
        }
    }

    /// The expected text was computed in Python from the modulus OpenSSL prints.
    #[test]
    fn matches_independent_encoding() {
        let id = crate::fake::identity();
        let expected = include_str!("../testdata/test_key.pub")
            .lines()
            .find(|l| !l.starts_with('#'))
            .unwrap();
        assert_eq!(id.public_text().split(' ').next(), expected.split(' ').next());
    }

    #[test]
    fn rejects_wrong_size() {
        assert!(encode(&[0xff; 128], 65537).is_err());
    }

    #[test]
    fn n0inv_is_negative_inverse() {
        let mut m = [0xa7u8; 256];
        m[255] = 0x1d;
        let e = encode(&m, 65537).unwrap();
        let n0 = u32::from_le_bytes(e[8..12].try_into().unwrap());
        let inv = u32::from_le_bytes(e[4..8].try_into().unwrap());
        assert_eq!(n0.wrapping_mul(inv), u32::MAX);
    }
}
