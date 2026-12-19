//! Signed app releases, independent from the command line agent updater.
use ed25519_dalek::VerifyingKey;
use kukylink::update::{newer, verify};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path, time::Duration};
const BASE: &str = "https://mcp.kuky.solutions/static/apps";
const LIMIT: u64 = 100 * 1024 * 1024;
const KEY: &[u8; 32] = include_bytes!("../../assets/update.pub");
fn request(file: &str) -> Result<ureq::Response, String> {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(150))
        .build()
        .get(&format!("{BASE}/{file}"))
        .set("Cache-Control", "no-cache")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(404, _) => "Canal de atualização ainda não publicado.".into(),
            _ => "Falha ao consultar o servidor. Verifique a conexão.".into(),
        })
}
fn validate(key: &VerifyingKey, raw: &[u8]) -> Result<Value, String> {
    let envelope: Value = serde_json::from_slice(raw).map_err(|_| "Resposta inválida")?;
    let payload = envelope["payload"].as_str().ok_or("Manifesto ausente")?;
    let signature = envelope["signature"].as_str().ok_or("Assinatura ausente")?;
    if !verify(key, payload.as_bytes(), signature) {
        return Err("Assinatura inválida. Atualização bloqueada.".into());
    }
    let data: Value = serde_json::from_str(payload).map_err(|_| "Dados inválidos")?;
    let version = data["version"].as_str().ok_or("Versão ausente")?;
    if data["product"] != "kukylink-gui"
        || version.split('.').count() != 3
        || !version
            .split('.')
            .all(|n| n.parse::<u32>().is_ok() && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("Versão inválida".into());
    }
    Ok(data)
}
pub fn check(dir: &Path, expected: &str) -> Result<Value, String> {
    let mut raw = Vec::new();
    request("channel.json")?
        .into_reader()
        .take(16384)
        .read_to_end(&mut raw)
        .map_err(|_| "Leitura incompleta")?;
    let data = validate(
        &VerifyingKey::from_bytes(KEY).map_err(|_| "Chave ausente")?,
        &raw,
    )?;
    let v = data["version"].as_str().unwrap();
    let available = newer(v, crate::VERSION);
    if expected.is_empty() {
        return Ok(json!({"version":v,"available":available}));
    }
    if expected != v || !available {
        return Err("Versão alterada. Verifique de novo.".into());
    }
    let (platform, name) = if cfg!(target_os = "android") {
        ("android", format!("kukylink-android-{v}.apk"))
    } else {
        ("windows", format!("kukylink-setup-{v}.exe"))
    };
    let meta = &data[platform];
    let size = meta["size"]
        .as_u64()
        .filter(|s| *s > 0 && *s <= LIMIT)
        .ok_or("Tamanho inválido")?;
    let mut bytes = Vec::with_capacity(size as usize);
    request(&name)?
        .into_reader()
        .take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Download incompleto")?;
    if bytes.len() as u64 != size || meta["sha256"] != format!("{:x}", Sha256::digest(&bytes)) {
        return Err("Integridade inválida. Instalação bloqueada.".into());
    }
    fs::create_dir_all(dir).map_err(|_| "Sem acesso ao cache")?;
    let path = dir.join(name);
    if path.exists() {
        fs::remove_file(&path).map_err(|_| "Feche o instalador anterior")?
    }
    use std::io::Write;
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&path)
        .map_err(|_| "Falha ao criar arquivo")?;
    out.write_all(&bytes)
        .and_then(|_| out.sync_all())
        .map_err(|_| "Falha ao salvar o instalador")?;
    Ok(json!({"path":path,"version":v}))
}
#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    #[test]
    fn only_signed_app_manifests() {
        let key = SigningKey::from_bytes(&[33; 32]);
        let body = r#"{"version":"0.4.0","product":"kukylink-gui"}"#;
        let sig: String = key
            .sign(body.as_bytes())
            .to_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let envelope = json!({"payload":body,"signature":sig}).to_string();
        assert!(validate(&key.verifying_key(), envelope.as_bytes()).is_ok());
        assert!(validate(
            &key.verifying_key(),
            envelope.replace("0.4.0", "9.9.9").as_bytes()
        )
        .is_err());
    }
}
