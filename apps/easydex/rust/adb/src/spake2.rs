//! SPAKE2 over edwards25519, wire compatible with the variant in BoringSSL.
//!
//! Written from the algorithm description in BoringSSL's `spake25519.cc`
//! comments. It is not the RFC 9382 ciphersuite: the points M and N, the
//! password hashing and the transcript are specific to BoringSSL.

use curve25519_dalek::{
    edwards::{CompressedEdwardsY, EdwardsPoint},
    scalar::Scalar,
};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use zeroize::Zeroizing;

use crate::error::{Error, Result};

const M: [u8; 32] = [
    0x5a, 0xda, 0x7e, 0x4b, 0xf6, 0xdd, 0xd9, 0xad, 0xb6, 0x62, 0x6d, 0x32, 0x13, 0x1c, 0x6b, 0x5c, 0x51, 0xa1, 0xe3,
    0x47, 0xa3, 0x47, 0x8f, 0x53, 0xcf, 0xcf, 0x44, 0x1b, 0x88, 0xee, 0xd1, 0x2e,
];
const N: [u8; 32] = [
    0x10, 0xe3, 0xdf, 0x0a, 0xe3, 0x7d, 0x8e, 0x7a, 0x99, 0xb5, 0xfe, 0x74, 0xb4, 0x46, 0x72, 0x10, 0x3d, 0xbd, 0xdc,
    0xbd, 0x06, 0xaf, 0x68, 0x0d, 0x71, 0x32, 0x9a, 0x11, 0x69, 0x3b, 0xc7, 0x78,
];

pub const MSG_LEN: usize = 32;
pub const KEY_LEN: usize = 64;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Alice,
    Bob,
}

pub struct Spake2 {
    role: Role,
    alice_name: Vec<u8>,
    bob_name: Vec<u8>,
    private: Zeroizing<Scalar>,
    password_hash: Zeroizing<[u8; 64]>,
    password_scalar: Zeroizing<Scalar>,
    my_msg: [u8; MSG_LEN],
}

impl Spake2 {
    pub fn new(role: Role, alice_name: &[u8], bob_name: &[u8], password: &[u8]) -> Result<Self> {
        let mut random = Zeroizing::new([0u8; 64]);
        SystemRandom::new()
            .fill(random.as_mut())
            .map_err(|_| Error::Protocol("no system randomness".into()))?;

        let private = Zeroizing::new(Scalar::from_bytes_mod_order_wide(&random));
        let mut password_hash = Zeroizing::new([0u8; 64]);
        password_hash.copy_from_slice(digest::digest(&digest::SHA512, password).as_ref());
        let password_scalar = Zeroizing::new(Scalar::from_bytes_mod_order_wide(&password_hash));

        // BoringSSL uses 8·x as its ephemeral scalar, so the peer sees 8·x·B.
        let public = EdwardsPoint::mul_base(&private).mul_by_cofactor();
        let own_mask = match role {
            Role::Alice => M,
            Role::Bob => N,
        };
        let masked = public + mask(&password_scalar, &own_mask);

        Ok(Self {
            role,
            alice_name: alice_name.to_vec(),
            bob_name: bob_name.to_vec(),
            private,
            password_hash,
            password_scalar,
            my_msg: masked.compress().to_bytes(),
        })
    }

    pub fn message(&self) -> &[u8; MSG_LEN] {
        &self.my_msg
    }

    /// Consumes the state: a second attempt must start over with a new scalar.
    pub fn finish(self, their_msg: &[u8]) -> Result<Zeroizing<[u8; KEY_LEN]>> {
        let bad = || Error::Protocol("invalid SPAKE2 message".into());
        let theirs = CompressedEdwardsY::from_slice(their_msg)
            .map_err(|_| bad())?
            .decompress()
            .ok_or_else(bad)?;
        let their_mask = match self.role {
            Role::Alice => N,
            Role::Bob => M,
        };
        // Clear the cofactor on the point: `Scalar` is reduced modulo the group
        // order, so multiplying the scalar by 8 would not remove small-order parts.
        let unmasked = (theirs - mask(&self.password_scalar, &their_mask)).mul_by_cofactor();
        let shared = unmasked * *self.private;

        let (alice_msg, bob_msg) = match self.role {
            Role::Alice => (&self.my_msg[..], their_msg),
            Role::Bob => (their_msg, &self.my_msg[..]),
        };
        let mut transcript = digest::Context::new(&digest::SHA512);
        for field in [
            &self.alice_name[..],
            &self.bob_name[..],
            alice_msg,
            bob_msg,
            shared.compress().as_bytes(),
            &self.password_hash[..],
        ] {
            transcript.update(&(field.len() as u64).to_le_bytes());
            transcript.update(field);
        }
        let mut key = Zeroizing::new([0u8; KEY_LEN]);
        key.copy_from_slice(transcript.finish().as_ref());
        Ok(key)
    }
}

/// `w'·P`, where `w' ≡ w (mod l)` and `w'` is a multiple of eight.
///
/// BoringSSL adds multiples of the group order to the password scalar until its
/// low three bits are zero. That equals `(w/8 mod l)·(8·P)`, which stays in the
/// prime-order subgroup and so is safe to compute with reduced scalars.
fn mask(w: &Scalar, point: &[u8; 32]) -> EdwardsPoint {
    let point = CompressedEdwardsY(*point)
        .decompress()
        .expect("constant is on the curve");
    let eighth = Scalar::from(8u8).invert();
    point.mul_by_cofactor() * (w * eighth)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(alice_pw: &[u8], bob_pw: &[u8]) -> ([u8; 64], [u8; 64]) {
        let a = Spake2::new(Role::Alice, b"a", b"b", alice_pw).unwrap();
        let b = Spake2::new(Role::Bob, b"a", b"b", bob_pw).unwrap();
        let (ma, mb) = (*a.message(), *b.message());
        (*a.finish(&mb).unwrap(), *b.finish(&ma).unwrap())
    }

    #[test]
    fn same_password_agrees() {
        for i in 0..32u8 {
            let (a, b) = run(&[i, 7], &[i, 7]);
            assert_eq!(a, b);
        }
    }

    #[test]
    fn different_password_disagrees() {
        let (a, b) = run(b"123456", b"123457");
        assert_ne!(a, b);
    }

    #[test]
    fn rejects_malformed_message() {
        let a = Spake2::new(Role::Alice, b"a", b"b", b"x").unwrap();
        assert!(a.finish(&[1, 2, 3]).is_err());
    }

    /// The mask must equal BoringSSL's `w + k·l` computed with plain integers.
    #[test]
    fn mask_matches_integer_definition() {
        let l: [u8; 32] = [
            0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14, 0, 0, 0, 0,
            0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
        ];
        for seed in 0..16u8 {
            let h = digest::digest(&digest::SHA512, &[seed]);
            let w = Scalar::from_bytes_mod_order_wide(h.as_ref().try_into().unwrap());
            let mut int = w.to_bytes();
            while int[0] & 7 != 0 {
                let mut carry = 0u16;
                for i in 0..32 {
                    carry += int[i] as u16 + l[i] as u16;
                    int[i] = carry as u8;
                    carry >>= 8;
                }
            }
            let p = CompressedEdwardsY(M).decompress().unwrap();
            let mut acc = EdwardsPoint::default();
            for bit in (0..256).rev() {
                acc = acc + acc;
                if int[bit / 8] >> (bit % 8) & 1 == 1 {
                    acc += p;
                }
            }
            assert_eq!(acc, mask(&w, &M));
        }
    }
}
