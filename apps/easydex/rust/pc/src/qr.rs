//! Pairing without typing: the phone reads a name and a password from the screen, and then
//! announces itself under that name, waiting for the password.

use ring::rand::{SecureRandom, SystemRandom};

pub struct Invite {
    pub name: String,
    pub password: String,
}

/// Letters and digits that mean nothing special inside the code.
fn random(len: usize) -> String {
    const LETTERS: &[u8; 32] = b"abcdefghijkmnpqrstuvwxyz23456789";
    let mut bytes = vec![0; len];
    SystemRandom::new()
        .fill(&mut bytes)
        .expect("Windows gives random numbers");
    bytes
        .iter()
        .map(|b| LETTERS[*b as usize % LETTERS.len()] as char)
        .collect()
}

impl Invite {
    pub fn new() -> Self {
        Self {
            name: format!("easydex-{}", random(8)),
            password: random(16),
        }
    }

    /// What Android's "pair device with QR code" looks for.
    pub fn text(&self) -> String {
        format!("WIFI:T:ADB;S:{};P:{};;", self.name, self.password)
    }
}

/// Rows of dark squares, without the empty border.
pub fn squares(text: &str) -> Vec<Vec<bool>> {
    match qrcodegen::QrCode::encode_text(text, qrcodegen::QrCodeEcc::Medium) {
        Ok(q) => {
            let side = 0..q.size();
            side.clone()
                .map(|y| side.clone().map(|x| q.get_module(x, y)).collect())
                .collect()
        }
        Err(_) => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invites_are_different_and_fit() {
        let (a, b) = (Invite::new(), Invite::new());
        assert_ne!(a.name, b.name);
        assert_ne!(a.password, b.password);
        assert!(a.text().starts_with("WIFI:T:ADB;S:easydex-"));
        let s = squares(&a.text());
        assert!(s.len() >= 21 && s.iter().all(|r| r.len() == s.len()));
    }
}
