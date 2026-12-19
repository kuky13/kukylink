//! What is kept between runs: the pairing key, readable by this Windows user only,
//! and the name the phone goes by on the network.

use std::{fs, io, path::PathBuf};

use easydex_adb::Identity;
use windows::{
    Win32::{
        Foundation::{HLOCAL, LocalFree},
        Security::Cryptography::*,
    },
    core::{PCWSTR, w},
};

fn folder() -> io::Result<PathBuf> {
    let base = std::env::var_os("APPDATA").ok_or(io::ErrorKind::NotFound)?;
    let dir = PathBuf::from(base).join("EasyDex");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
    CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    }
}

/// Encrypts or decrypts for the current Windows user.
fn protect(data: &[u8], lock: bool) -> io::Result<Vec<u8>> {
    let input = blob(data);
    let mut out = CRYPT_INTEGER_BLOB::default();
    unsafe {
        if lock {
            CryptProtectData(
                &input,
                w!("EasyDex"),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )?;
        } else {
            CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out)?;
        }
        let copy = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize).fill(0);
        LocalFree(Some(HLOCAL(out.pbData.cast())));
        Ok(copy)
    }
}

/// A new RSA-2048 key in PKCS#8, made by Windows.
fn generate() -> windows::core::Result<Vec<u8>> {
    unsafe {
        let mut provider = NCRYPT_PROV_HANDLE::default();
        NCryptOpenStorageProvider(&mut provider, MS_KEY_STORAGE_PROVIDER, 0)?;
        let mut key = NCRYPT_KEY_HANDLE::default();
        // Without a name it is never stored by Windows itself.
        NCryptCreatePersistedKey(
            provider,
            &mut key,
            BCRYPT_RSA_ALGORITHM,
            PCWSTR::null(),
            CERT_KEY_SPEC(0),
            NCRYPT_FLAGS(0),
        )?;
        let bits = 2048u32.to_le_bytes();
        NCryptSetProperty(key.into(), NCRYPT_LENGTH_PROPERTY, &bits, NCRYPT_FLAGS(0))?;
        let policy = (NCRYPT_ALLOW_EXPORT_FLAG | NCRYPT_ALLOW_PLAINTEXT_EXPORT_FLAG).to_le_bytes();
        NCryptSetProperty(key.into(), NCRYPT_EXPORT_POLICY_PROPERTY, &policy, NCRYPT_FLAGS(0))?;
        NCryptFinalizeKey(key, NCRYPT_FLAGS(0))?;
        let mut len = 0;
        NCryptExportKey(
            key,
            None,
            NCRYPT_PKCS8_PRIVATE_KEY_BLOB,
            None,
            None,
            &mut len,
            NCRYPT_FLAGS(0),
        )?;
        let mut der = vec![0; len as usize];
        NCryptExportKey(
            key,
            None,
            NCRYPT_PKCS8_PRIVATE_KEY_BLOB,
            None,
            Some(&mut der),
            &mut len,
            NCRYPT_FLAGS(0),
        )?;
        der.truncate(len as usize);
        let _ = NCryptFreeObject(key.into());
        let _ = NCryptFreeObject(provider.into());
        Ok(der)
    }
}

fn invalid(e: impl ToString) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, e.to_string())
}

/// The key of this PC, made on first use.
pub fn identity() -> io::Result<Identity> {
    let file = folder()?.join("key.bin");
    let open = |der: &[u8]| Identity::labelled(der, "easydex-pc").map_err(invalid);
    if let Ok(data) = fs::read(&file)
        && let Ok(der) = protect(&data, false)
        && let Ok(id) = open(&der)
    {
        return Ok(id);
    }
    // Nothing usable: a key from another user or PC cannot be read anyway.
    let der = generate()?;
    let id = open(&der)?;
    fs::write(&file, protect(&der, true)?)?;
    set_phone(None)?;
    Ok(id)
}

/// Name of the paired phone in its network announcements.
pub fn phone() -> Option<String> {
    let name = fs::read_to_string(folder().ok()?.join("phone.txt")).ok()?;
    Some(name.trim().to_string()).filter(|n| !n.is_empty())
}

pub fn set_phone(name: Option<&str>) -> io::Result<()> {
    let file = folder()?.join("phone.txt");
    match name {
        Some(n) => fs::write(file, n),
        None => match fs::remove_file(file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        },
    }
}

/// The log of the last session, without addresses. Nothing sends it anywhere.
pub fn save_log(text: &str) {
    if let Ok(dir) = folder() {
        let _ = fs::write(dir.join("log.txt"), text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_is_usable_and_protected() {
        let der = generate().unwrap();
        assert!(Identity::labelled(&der, "x").is_ok());
        let locked = protect(&der, true).unwrap();
        assert!(!locked.windows(32).any(|w| der.windows(32).any(|d| d == w)));
        assert_eq!(protect(&locked, false).unwrap(), der);
        assert!(protect(&locked[..locked.len() - 1], false).is_err());
    }
}
