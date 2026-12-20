//! "Assistente do app": the person's own model and key operate this computer's screen (see kl_core::cerebro).
//! Keys are saved per provider, encrypted with Windows DPAPI for the current user (CryptProtectData); elsewhere the
//! file is readable only by the user (0600). The key never goes to Kukylink.

use crate::{AppWindow, CerLinha};
use kl_core::App;
use serde_json::{json, Value};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::path::{Path, PathBuf};
use std::rc::Rc;

/// (preset, provider, base URL, default model). Only Claude gets a default model: for the others the person types one.
const PRESETS: &[(&str, &str, &str, &str)] = &[
    ("claude", "anthropic", "", "claude-opus-5-5"),
    ("openai", "openai", "https://api.openai.com/v1", ""),
    ("gemini", "openai", "https://generativelanguage.googleapis.com/v1beta/openai", ""),
    ("openrouter", "openai", "https://openrouter.ai/api/v1", ""),
    ("ollama", "openai", "http://localhost:11434/v1", ""),
];

fn key_path(dir: &Path, preset: &str) -> PathBuf {
    dir.join(format!("cerebro-{preset}.key"))
}

#[cfg(windows)]
mod dpapi {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

    fn run(data: &[u8], protect: bool) -> Option<Vec<u8>> {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
        // SAFETY: input points to `data` for the call; on success Windows allocates `out`, which we copy and free.
        let ok = unsafe {
            if protect {
                CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
            } else {
                CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
            }
        };
        if ok == 0 || out.pbData.is_null() {
            return None;
        }
        // SAFETY: Windows returned a buffer of cbData bytes.
        let v = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
        unsafe { LocalFree(out.pbData as _) };
        Some(v)
    }
    pub fn protect(d: &[u8]) -> Option<Vec<u8>> {
        run(d, true)
    }
    pub fn unprotect(d: &[u8]) -> Option<Vec<u8>> {
        run(d, false)
    }
}

fn save_key(dir: &Path, preset: &str, key: &str) -> Result<(), String> {
    let p = key_path(dir, preset);
    #[cfg(windows)]
    let bytes = dpapi::protect(key.as_bytes()).ok_or("O Windows não conseguiu cifrar a chave.")?;
    #[cfg(not(windows))]
    let bytes = key.as_bytes().to_vec();
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

fn load_key(dir: &Path, preset: &str) -> Option<String> {
    let b = std::fs::read(key_path(dir, preset)).ok()?;
    #[cfg(windows)]
    let b = dpapi::unprotect(&b)?;
    String::from_utf8(b).ok().filter(|s| !s.is_empty())
}

fn prefs_path(dir: &Path) -> PathBuf {
    dir.join("cerebro.json")
}

fn apply_preset(w: &AppWindow, dir: &Path, preset: &str, saved: Option<&Value>) {
    let Some(&(name, provedor, base, modelo)) = PRESETS.iter().find(|p| p.0 == preset) else { return };
    w.set_cer_preset(name.into());
    w.set_cer_provedor(provedor.into());
    let get = |k: &str, d: &str| saved.and_then(|v| v[k].as_str()).filter(|s| !s.is_empty()).unwrap_or(d).to_string();
    w.set_cer_base(get("base", base).into());
    w.set_cer_modelo(get("modelo", modelo).into());
    w.set_cer_chave(SharedString::new());
    w.set_cer_tem_chave(load_key(dir, name).is_some());
}

fn save_prefs(w: &AppWindow, dir: &Path) {
    let preset = w.get_cer_preset().to_string();
    let mut all: Value = std::fs::read_to_string(prefs_path(dir)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}));
    all["preset"] = json!(preset);
    all[&preset] = json!({"modelo": w.get_cer_modelo().to_string(), "base": w.get_cer_base().to_string()});
    let _ = std::fs::write(prefs_path(dir), all.to_string());
}

pub fn setup(w: &AppWindow, app: &App, dir: PathBuf) {
    let all: Value = std::fs::read_to_string(prefs_path(&dir)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}));
    let preset = all["preset"].as_str().unwrap_or("claude").to_string();
    apply_preset(w, &dir, &preset, all.get(&preset));
    let log = Rc::new(VecModel::<CerLinha>::default());
    w.set_cer_log(ModelRc::from(log.clone()));

    let (ww, d) = (w.as_weak(), dir.clone());
    w.on_cer_preset_set(move |p| {
        let Some(w) = ww.upgrade() else { return };
        save_prefs(&w, &d);
        let all: Value = std::fs::read_to_string(prefs_path(&d)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}));
        apply_preset(&w, &d, &p, all.get(p.as_str()));
        save_prefs(&w, &d);
    });

    let (ww, d) = (w.as_weak(), dir.clone());
    w.on_cer_salvar(move || {
        let Some(w) = ww.upgrade() else { return };
        save_prefs(&w, &d);
        let k = w.get_cer_chave().trim().to_string();
        if k.is_empty() {
            return;
        }
        match save_key(&d, &w.get_cer_preset(), &k) {
            Ok(()) => {
                w.set_cer_chave(SharedString::new());
                w.set_cer_tem_chave(true);
                w.set_cer_aviso("Chave salva, cifrada neste computador.".into());
            }
            Err(e) => w.set_cer_aviso(e.into()),
        }
    });

    let (ww, d) = (w.as_weak(), dir.clone());
    w.on_cer_apagar_chave(move || {
        let Some(w) = ww.upgrade() else { return };
        let _ = std::fs::remove_file(key_path(&d, &w.get_cer_preset()));
        w.set_cer_tem_chave(false);
        w.set_cer_aviso("Chave apagada deste computador.".into());
    });

    let (ww, d, a) = (w.as_weak(), dir.clone(), app.clone());
    w.on_cer_enviar(move || {
        let Some(w) = ww.upgrade() else { return };
        save_prefs(&w, &d);
        let typed = w.get_cer_chave().trim().to_string();
        let chave = if typed.is_empty() { load_key(&d, &w.get_cer_preset()).unwrap_or_default() } else { typed };
        let texto = w.get_cer_texto().to_string();
        let r = a.cerebro_enviar(&json!({"provedor": w.get_cer_provedor().to_string(), "modelo": w.get_cer_modelo().to_string(),
            "base": w.get_cer_base().to_string(), "chave": chave, "texto": texto}));
        match r {
            Ok(()) => {
                w.set_cer_texto(SharedString::new());
                w.set_cer_aviso(SharedString::new());
                w.set_cer_rodando(true);
            }
            Err(e) => w.set_cer_aviso(e.into()),
        }
    });

    let a = app.clone();
    w.on_cer_parar(move || a.cerebro_parar());
    let (a, ww) = (app.clone(), w.as_weak());
    w.on_cer_limpar(move || {
        a.cerebro.limpar();
        if let Some(w) = ww.upgrade() {
            w.set_cer_aviso(SharedString::new());
        }
    });

    // Mirror the assistant's state into the window twice a second.
    let (a, ww) = (app.clone(), w.as_weak());
    let timer = slint::Timer::default();
    timer.start(slint::TimerMode::Repeated, std::time::Duration::from_millis(500), move || {
        let Some(w) = ww.upgrade() else { return };
        let e = a.cerebro.estado();
        w.set_cer_rodando(e["rodando"] == json!(true));
        w.set_cer_passos(e["passos"].as_i64().unwrap_or(0) as i32);
        let linhas = e["log"].as_array().cloned().unwrap_or_default();
        if linhas.len() != log.row_count() || linhas.last().map(|l| l["texto"].as_str().unwrap_or("")) != log.iter().last().map(|l| l.texto.to_string()).as_deref() {
            log.set_vec(linhas.iter().map(|l| CerLinha { quem: l["quem"].as_str().unwrap_or("").into(), texto: l["texto"].as_str().unwrap_or("").into() }).collect::<Vec<_>>());
        }
    });
    std::mem::forget(timer); // lives as long as the window
}

use slint::Model as _;
