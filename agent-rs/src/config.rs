//! Files in ~/.kukylink: config.json (same keys as the Node agent, unknown keys are kept), state.json, the log, the pid file.
use serde_json::{json, Map, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::util::{iso, now_ms};

pub const DEFAULT_SERVER: &str = "https://mcp.kuky.solutions";
pub const NPX: &str = "npx -y --allow-remote=all https://mcp.kuky.solutions/kukylink.tgz";

pub fn env(k: &str) -> Option<String> {
    std::env::var(format!("KUKYLINK_{k}")).ok().or_else(|| std::env::var(format!("DRIPPY_{k}")).ok()).filter(|v| !v.is_empty())
}

pub fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

pub struct Paths {
    pub dir: PathBuf,
    pub conf: PathBuf,
    pub state: PathBuf,
    pub log: PathBuf,
    pub pid: PathBuf,
    pub bin_dir: PathBuf,
}

impl Paths {
    pub fn get() -> Paths {
        Paths::at(env("HOME").map(PathBuf::from).unwrap_or_else(|| home().join(".kukylink")))
    }
    /// Files kept in any folder (the desktop and Android apps keep their own copy of the agent's files).
    pub fn at(dir: PathBuf) -> Paths {
        Paths {
            conf: dir.join("config.json"),
            state: dir.join("state.json"),
            log: dir.join("kukylink.log"),
            pid: dir.join("kukylink.pid"),
            bin_dir: dir.join("bin"),
            dir,
        }
    }
    /// Where the installed copy of this binary lives (the autostart entry points here).
    pub fn installed(&self) -> PathBuf {
        self.bin_dir.join(if cfg!(windows) { "kukylink.exe" } else { "kukylink" })
    }
}

pub fn read_json(f: &Path) -> Option<Value> {
    fs::read(f).ok().and_then(|b| serde_json::from_slice(&b).ok())
}

/// Atomic write (temp file + rename), readable only by this user.
pub fn write_json(f: &Path, v: &Value) -> std::io::Result<()> {
    if let Some(d) = f.parent() {
        fs::create_dir_all(d)?;
    }
    let tmp = f.with_extension("json.tmp");
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut file = o.open(&tmp)?;
    file.write_all(serde_json::to_string_pretty(v).unwrap_or_default().as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, f)
}

/// The config with the Node agent's defaults filled in.
#[derive(Clone)]
pub struct Conf(pub Map<String, Value>);

impl Conf {
    pub fn load(p: &Paths) -> Conf {
        let mut m = match read_json(&p.conf) {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        };
        for (k, v) in [("server", json!(DEFAULT_SERVER)), ("allow_write", json!(true)), ("allow_commands", json!(true)),
            ("command_approval", json!("ask")), ("admin", json!("ask"))] {
            m.entry(k).or_insert(v);
        }
        Conf(m)
    }
    pub fn exists(p: &Paths) -> bool {
        p.conf.exists()
    }
    pub fn save(&self, p: &Paths) -> std::io::Result<()> {
        write_json(&p.conf, &Value::Object(self.0.clone()))
    }
    pub fn str(&self, k: &str) -> Option<&str> {
        self.0.get(k).and_then(Value::as_str)
    }
    pub fn set(&mut self, k: &str, v: Value) {
        self.0.insert(k.into(), v);
    }
    pub fn server(&self) -> String {
        self.str("server").unwrap_or(DEFAULT_SERVER).trim_end_matches('/').to_string()
    }
    pub fn token(&self) -> Option<&str> {
        self.str("token")
    }
    /// `allow_write !== false` in the daemon (missing means on).
    pub fn allow_write(&self) -> bool {
        self.0.get("allow_write") != Some(&Value::Bool(false))
    }
    pub fn allow_commands(&self) -> bool {
        self.0.get("allow_commands") != Some(&Value::Bool(false))
    }
    pub fn approval(&self) -> &'static str {
        if self.str("command_approval") == Some("always") { "always" } else { "ask" }
    }
    pub fn admin_mode(&self) -> &'static str {
        match self.str("admin") {
            Some("off") => "off",
            Some("always") => "always",
            _ => "ask",
        }
    }
    pub fn web_control(&self) -> bool {
        self.0.get("web_control") != Some(&Value::Bool(false))
    }
    pub fn settings_at(&self) -> f64 {
        self.0.get("settings_at").and_then(Value::as_f64).unwrap_or(0.0)
    }
    pub fn dirty(&self) -> bool {
        self.0.get("settings_dirty") == Some(&Value::Bool(true))
    }
    pub fn mark_dirty(&mut self) {
        self.set("settings_dirty", json!(true));
    }
}

pub fn set_state(p: &Paths, mut s: Map<String, Value>) {
    s.insert("pid".into(), json!(std::process::id()));
    s.insert("updated".into(), json!(now_ms()));
    let _ = write_json(&p.state, &Value::Object(s));
}

/// One line per event; rotates at 2 MB (keeps one old file).
pub fn log(p: &Paths, msg: &str) {
    let _ = fs::create_dir_all(&p.dir);
    if fs::metadata(&p.log).map(|m| m.len() > 2_000_000).unwrap_or(false) {
        let _ = fs::rename(&p.log, p.log.with_extension("log.1"));
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&p.log) {
        let _ = writeln!(f, "{} {}", iso(now_ms() as i64), msg);
    }
}

pub fn read_pid(p: &Paths) -> Option<u32> {
    fs::read_to_string(&p.pid).ok()?.trim().parse().ok().filter(|&n| n > 0)
}
