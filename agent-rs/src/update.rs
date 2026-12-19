//! Signed self-update. The server publishes `/kukylink/rs/manifest.json` and `/kukylink/rs/manifest.sig`
//! (Ed25519 over the exact manifest bytes, hex). The manifest lists, per target triple, the binary URL, size and SHA-256.
//!
//! The public key is compiled in (`KUKYLINK_UPDATE_PUBKEY`, 64 hex characters, set by the release workflow). A build
//! without a key never replaces itself: it only logs that a new version exists. Unlike the Node agent, a compromised
//! server or mirror cannot push code to the computers without the offline release key.
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;

use crate::config::{log, Paths};
use crate::net::Http;

pub const TARGET: &str = env!("KUKYLINK_TARGET");
const MAX_BINARY: u64 = 64 * 1024 * 1024;

pub fn newer(a: &str, b: &str) -> bool {
    let p = |s: &str| s.split(['.', '-']).take(3).map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (x, y) = (p(a), p(b));
    for i in 0..3 {
        let (u, v) = (x.get(i).copied().unwrap_or(0), y.get(i).copied().unwrap_or(0));
        if u != v {
            return u > v;
        }
    }
    false
}

fn hex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

pub fn pubkey() -> Option<VerifyingKey> {
    let k: [u8; 32] = hex(option_env!("KUKYLINK_UPDATE_PUBKEY")?.trim())?.try_into().ok()?;
    VerifyingKey::from_bytes(&k).ok()
}

/// Checks manifest bytes against the signature. Public for tests and for the release tooling.
pub fn verify(key: &VerifyingKey, manifest: &[u8], sig_hex: &str) -> bool {
    let Some(sig) = hex(sig_hex.trim()).and_then(|b| <[u8; 64]>::try_from(b).ok()) else { return false };
    key.verify(manifest, &Signature::from_bytes(&sig)).is_ok()
}

/// Returns the new version after replacing the installed binary, or None.
pub fn apply(http: &Http, server: &str, p: &Paths) -> Option<String> {
    let raw = fetch_text(http, &format!("{server}/kukylink/rs/manifest.json"))?;
    let m: Value = serde_json::from_str(&raw).ok()?;
    let version = m.get("version")?.as_str()?.to_string();
    if !newer(&version, crate::VERSION) {
        return None;
    }
    let Some(key) = pubkey() else {
        log(p, &format!("versão {version} disponível; esta compilação não tem chave de atualização, instale pelo site"));
        return None;
    };
    let sig = fetch_text(http, &format!("{server}/kukylink/rs/manifest.sig"))?;
    if !verify(&key, raw.as_bytes(), &sig) {
        log(p, "atualização recusada: assinatura inválida");
        return None;
    }
    let t = m.get("targets")?.get(TARGET)?;
    let (url, sha, size) = (t.get("url")?.as_str()?, t.get("sha256")?.as_str()?, t.get("size")?.as_u64()?);
    let url = if url.starts_with("https://") { url.to_string() } else { format!("{server}{url}") };
    let dest = p.installed();
    let tmp = dest.with_extension("new");
    let _ = std::fs::create_dir_all(&p.bin_dir);
    let ok = http.download(&url, &tmp, MAX_BINARY, Duration::from_secs(300)).ok() == Some(size)
        && std::fs::read(&tmp).map(|b| hex_lower(&Sha256::digest(&b)) == sha.to_ascii_lowercase()).unwrap_or(false);
    if !ok {
        let _ = std::fs::remove_file(&tmp);
        log(p, "atualização recusada: download incompleto ou diferente do manifesto");
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
    }
    // Windows cannot overwrite a running .exe but can rename it.
    #[cfg(windows)]
    {
        let old = dest.with_extension("old");
        let _ = std::fs::remove_file(&old);
        let _ = std::fs::rename(&dest, &old);
    }
    std::fs::rename(&tmp, &dest).ok()?;
    Some(version)
}

fn fetch_text(http: &Http, url: &str) -> Option<String> {
    let dir = std::env::temp_dir().join(format!("kukylink-{}-{}", std::process::id(), crate::util::now_ms()));
    let n = http.download(url, &dir, 1 << 20, Duration::from_secs(15)).ok();
    let s = n.and_then(|_| std::fs::read_to_string(&dir).ok());
    let _ = std::fs::remove_file(&dir);
    s
}

fn hex_lower(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    #[test]
    fn versions() {
        assert!(newer("3.23.0", "3.22.9"));
        assert!(!newer("3.22.0", "3.22.0"));
        assert!(!newer("3.9.0", "3.10.0"));
        assert!(newer("4.0.0-rust", "3.99.99"));
    }
    #[test]
    fn signature_must_match_bytes() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let m = br#"{"version":"9.9.9"}"#;
        let sig = hex_lower(&sk.sign(m).to_bytes());
        assert!(verify(&sk.verifying_key(), m, &sig));
        assert!(!verify(&sk.verifying_key(), br#"{"version":"9.9.8"}"#, &sig));
        assert!(!verify(&sk.verifying_key(), m, "00"));
    }
}
