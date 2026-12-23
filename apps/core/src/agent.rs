//! The Kukylink agent embedded in the apps. Same wire protocol and the same tools as the terminal agent (`agent-rs`):
//! pairing with a code (`/api/pair/start` + `/api/pair/poll`), the `/node/poll` long-poll, `/node/result`, permission
//! sync with the website (`settings_at` / `settings_dirty`). What the app adds on top:
//! - approvals on the device itself: the app tells the server `approval: "local"`, the command reaches the app and waits
//!   for Aprovar/Recusar on screen (or in the Android notification);
//! - "Pausar 1 hora": the app stops answering (the computer shows offline) until the time runs out;
//! - "O que a IA fez": every call is recorded; changes keep a copy in `.kukylink-lixeira` so they can be undone.
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use kukylink::config::{read_json, write_json, Conf, Paths};
use kukylink::net::{backoff, Http, NetErr};
use kukylink::policy::TRASH;
use kukylink::util::{compact_stamp, now_ms};
use kukylink::workspace::{Out, Workspace};

use crate::fsops;
use crate::tela::{self, Tela};

/// How long a command waits for Aprovar/Recusar on the device before it is refused.
pub const APPROVAL_WAIT: Duration = Duration::from_secs(100);
const MAX_ACTIVITY: usize = 300;
const MUTATING: [&str; 5] = ["write_file", "edit_file", "move_path", "delete_path", "create_directory"];

#[derive(Clone, Debug)]
pub struct Approval {
    pub id: String,
    pub command: String,
    pub cwd: String,
    pub created: u64,
}

#[derive(Clone, Debug)]
pub enum Undo {
    /// Put this saved copy back over the file the AI changed.
    Restore { backup: PathBuf, target: PathBuf },
    /// The AI created this: send it to the trash.
    RemoveCreated { target: PathBuf },
    /// The AI moved (or deleted, i.e. moved to the trash) this: move it back.
    MoveBack { from: PathBuf, to: PathBuf },
}

#[derive(Clone, Debug)]
pub struct Activity {
    pub id: u64,
    pub at: u64,
    pub action: String,
    /// One line in Portuguese: what was done and on what.
    pub summary: String,
    pub ok: bool,
    pub path: Option<PathBuf>,
    pub undo: Option<Undo>,
    pub undone: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Pairing {
    pub code: String,
    pub url: String,
    /// "aguardando", "ok", "recusado", "expirado", "erro: ..."
    pub status: String,
}

#[derive(Clone, Debug)]
pub struct Status {
    pub paired: bool,
    pub name: String,
    pub server: String,
    pub running: bool,
    pub connected: bool,
    pub error: String,
    pub workspace: String,
    pub paused_until: u64,
    pub allow_write: bool,
    pub allow_commands: bool,
    /// "ask" or "always"
    pub approval: String,
    /// "off", "ask" or "always"
    pub admin: String,
    pub web_control: bool,
    /// "off" or "ask": screen control allowed on this device (each session approved in the dashboard)
    pub tela: String,
    /// a screen session is running now (None) or (controlar, since)
    pub tela_ativa: Option<(bool, u64)>,
    pub pairing: Option<Pairing>,
}

#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    running: AtomicBool,
    connected: AtomicBool,
    generation: AtomicU64,
    paused_until: AtomicU64,
    error: Mutex<String>,
    approvals: Mutex<Vec<(Approval, Option<bool>)>>,
    decided: Condvar,
    activity: Mutex<Vec<Activity>>,
    next_activity: AtomicU64,
    pairing: Mutex<Option<Pairing>>,
    /// Called when something the UI shows changed (new approval, connection, activity). Android posts notifications here.
    on_change: Mutex<Option<Arc<dyn Fn(&str) + Send + Sync>>>,
    tela: Tela,
    tela_watch: AtomicBool,
}

#[derive(Clone)]
pub struct Agent {
    pub paths: Arc<Paths>,
    device_name: String,
    os_label: String,
    sh: Arc<Shared>,
}

fn activity_file(p: &Paths) -> PathBuf {
    p.dir.join("atividade.json")
}

impl Agent {
    /// `dir` keeps config.json (same keys as the terminal agent), state and the activity history.
    pub fn new(dir: PathBuf, device_name: &str, os_label: &str) -> Agent {
        let _ = std::fs::create_dir_all(&dir);
        let paths = Paths::at(dir);
        let a = Agent { paths: Arc::new(paths), device_name: device_name.into(), os_label: os_label.into(), sh: Arc::new(Shared::default()) };
        a.load_activity();
        let c = Conf::load(&a.paths);
        a.sh.paused_until.store(c.0.get("paused_until").and_then(Value::as_u64).unwrap_or(0), Ordering::Relaxed);
        a
    }

    pub fn on_change(&self, f: Arc<dyn Fn(&str) + Send + Sync>) {
        *self.sh.on_change.lock().unwrap() = Some(f);
    }

    fn changed(&self, what: &str) {
        let f = self.sh.on_change.lock().unwrap().clone();
        if let Some(f) = f {
            f(what);
        }
    }

    pub fn conf(&self) -> Conf {
        Conf::load(&self.paths)
    }

    fn save_conf(&self, c: &Conf) -> Result<(), String> {
        c.save(&self.paths).map_err(|e| e.to_string())
    }

    pub fn status(&self) -> Status {
        let c = self.conf();
        Status {
            paired: c.token().is_some(),
            name: c.str("name").unwrap_or("").into(),
            server: c.server(),
            running: self.sh.running.load(Ordering::Relaxed),
            connected: self.sh.connected.load(Ordering::Relaxed) && !self.paused(),
            error: self.sh.error.lock().unwrap().clone(),
            workspace: c.str("workspace").unwrap_or("").into(),
            paused_until: if self.paused() { self.sh.paused_until.load(Ordering::Relaxed) } else { 0 },
            allow_write: c.allow_write(),
            allow_commands: c.allow_commands(),
            approval: c.approval().into(),
            admin: c.admin_mode().into(),
            web_control: c.web_control(),
            tela: self.tela_mode(&c).into(),
            tela_ativa: match self.sh.tela.estado() { tela::Estado::Ativo { controlar, desde } => Some((controlar, desde)), _ => None },
            pairing: self.sh.pairing.lock().unwrap().clone(),
        }
    }

    pub fn workspace_path(&self) -> Option<PathBuf> {
        self.conf().str("workspace").map(PathBuf::from)
    }

    pub fn set_server(&self, url: &str) -> Result<(), String> {
        let mut c = self.conf();
        let s = url.trim().trim_end_matches('/').to_string();
        if !(s.starts_with("https://") || s.starts_with("http://127.0.0.1") || s.starts_with("http://localhost")) {
            return Err("endereço inválido (use https://)".into());
        }
        if c.server() != s {
            c.0.remove("token");
            c.0.remove("ai_token");
        }
        c.set("server", json!(s));
        self.save_conf(&c)
    }

    /// The one folder the AI may use. Created when missing, like the terminal agent does.
    pub fn set_workspace(&self, dir: &Path) -> Result<(), String> {
        if !dir.exists() {
            std::fs::create_dir_all(dir).map_err(|e| fsops::msg(&e))?;
            let _ = std::fs::write(dir.join("LEIA-ME.txt"), "Esta é a pasta que a sua IA (ChatGPT/Claude) consegue acessar pelo Kukylink.\nColoque aqui os arquivos com que você quer que ela trabalhe.\n");
        }
        let ws = Workspace::new(dir, true, true)?;
        let mut c = self.conf();
        c.set("workspace", json!(ws.root.to_string_lossy()));
        self.save_conf(&c)
    }

    /// Same keys and values as the terminal agent; marks the change so the next poll tells the website.
    pub fn set_permission(&self, key: &str, value: &str) -> Result<(), String> {
        let mut c = self.conf();
        match (key, value) {
            ("allow_write" | "allow_commands", "true" | "false") => c.set(key, json!(value == "true")),
            ("command_approval", "ask" | "always") => c.set(key, json!(value)),
            ("admin", "off" | "ask" | "always") => c.set(key, json!(value)),
            // Only on the device itself: the website never turns screen control on.
            ("tela", "off" | "ask") => {
                c.set(key, json!(value));
                self.save_conf(&c)?;
                if value == "off" {
                    self.sh.tela.parar_local();
                }
                self.changed("tela");
                return Ok(());
            }
            ("web_control", "true" | "false") => {
                c.set(key, json!(value == "true"));
                return self.save_conf(&c);
            }
            _ => return Err(format!("permissão inválida: {key}={value}")),
        }
        c.mark_dirty();
        self.save_conf(&c)?;
        self.changed("permissoes");
        Ok(())
    }

    // ---------- screen control ----------

    /// The platform's screen backend (Windows engine, Android accessibility). Without one, screen control stays off.
    pub fn set_tela_backend(&self, b: Arc<dyn tela::Backend>) {
        self.sh.tela.set_backend(b);
        if !self.sh.tela_watch.swap(true, Ordering::SeqCst) {
            let me = self.clone();
            std::thread::Builder::new().name("kl-tela".into()).spawn(move || loop {
                std::thread::sleep(Duration::from_millis(500));
                if me.sh.tela.tick() {
                    me.record("tela_parar", "Controle de tela encerrado neste aparelho".into(), true, None, None);
                    me.changed("tela");
                }
            }).ok();
        }
        self.changed("tela");
    }

    fn tela_mode(&self, c: &Conf) -> &'static str {
        if self.sh.tela.has_backend() && c.str("tela") == Some("ask") { "ask" } else { "off" }
    }

    /// The app's own assistant (cerebro) takes the screen. Same rules as a remote session: screen control must be on
    /// in this app and the agent not paused; the indicator and the stop on the device work the same way.
    pub fn tela_local_iniciar(&self) -> Result<(), String> {
        if self.paused() {
            return Err("O Kukylink está pausado neste aparelho.".into());
        }
        if self.tela_mode(&self.conf()) != "ask" {
            return Err("Ligue o controle de tela em Ajustes primeiro.".into());
        }
        self.sh.tela.local_iniciar()?;
        self.record("tela_local", "Você iniciou o assistente do app na tela".into(), true, None, None);
        self.changed("tela");
        Ok(())
    }

    /// One step of the assistant: `tela_ver` or `tela_agir {lines}`, always in "controlar" mode.
    pub fn tela_local_job(&self, action: &str, lines: &[String]) -> Value {
        if self.paused() {
            return json!({"ok": false, "output": "O Kukylink está pausado neste aparelho."});
        }
        let args = json!({"modo": "controlar", "lines": lines});
        let was = matches!(self.sh.tela.estado(), tela::Estado::Ativo { .. });
        let (payload, summary) = self.sh.tela.local_job(action, &args);
        if action == "tela_agir" && !summary.is_empty() {
            self.record("tela_local", format!("Assistente do app: {}", summary.to_lowercase()), payload["ok"] == json!(true), None, None);
        }
        if was != matches!(self.sh.tela.estado(), tela::Estado::Ativo { .. }) {
            self.changed("tela");
        }
        payload
    }

    pub fn tela_local_fim(&self) {
        if self.sh.tela.local_ativo() {
            self.sh.tela.local_fim();
            self.record("tela_local", "Assistente do app encerrado".into(), true, None, None);
            self.changed("tela");
        }
    }

    /// The person stopped screen control here (indicator button). Returns false when nothing was running.
    pub fn tela_parar(&self) -> bool {
        let r = self.sh.tela.parar_local();
        if r {
            self.record("tela_parar", "Você parou o controle de tela".into(), true, None, None);
            self.changed("tela");
        }
        r
    }

    pub fn paused(&self) -> bool {
        self.sh.paused_until.load(Ordering::Relaxed) > now_ms()
    }

    /// Stops answering the AI for `minutes` (0 = turn back on now). Survives an app restart.
    pub fn pause(&self, minutes: u64) {
        let until = if minutes == 0 { 0 } else { now_ms() + minutes * 60_000 };
        self.sh.paused_until.store(until, Ordering::Relaxed);
        let mut c = self.conf();
        c.set("paused_until", json!(until));
        let _ = self.save_conf(&c);
        self.changed("pausa");
    }

    /// Sends a bug report to the account this app is linked to (the server keeps it for the team to review).
    pub fn enviar_bug(&self, body: &Value) -> Result<(), String> {
        let c = self.conf();
        let token = c.token().ok_or("Ligue o app à sua conta (aba IA) para enviar. O relato ficou salvo no celular.")?.to_string();
        Http::new().post(&format!("{}/node/bug", c.server()), body, Some(&token), Duration::from_secs(90))
            .map(|_| ())
            .map_err(|e| match e {
                NetErr::Status(401) => "Este aparelho não está mais ligado à conta. Ligue de novo na aba IA.".to_string(),
                NetErr::Status(413) => "O relato ficou grande demais. Tire uma foto e tente de novo.".to_string(),
                NetErr::Status(429) => "Muitos relatos seguidos. Tente de novo mais tarde.".to_string(),
                e => crate::fsops::net_msg(&e),
            })
    }

    // ---------- pairing ----------

    /// Asks the server for a code. The user confirms it at the returned URL; a thread waits for the answer and, when
    /// approved, saves the token and starts the agent.
    pub fn pair_start(&self) -> Result<Pairing, String> {
        let c = self.conf();
        let server = c.server();
        let http = Http::new();
        let mut body = json!({"name": self.device_name, "os": self.os_label});
        if let Some(t) = c.token() {
            body["device_token"] = json!(t);
        }
        let mut r = http.post(&format!("{server}/api/pair/start"), &body, None, Duration::from_secs(15));
        if matches!(r, Err(NetErr::Status(401))) && body.get("device_token").is_some() {
            // The computer was removed on the site: forget the old token and pair as a new computer.
            let mut c = self.conf();
            c.0.remove("token");
            c.0.remove("ai_token");
            let _ = self.save_conf(&c);
            body.as_object_mut().map(|o| o.remove("device_token"));
            r = http.post(&format!("{server}/api/pair/start"), &body, None, Duration::from_secs(15));
        }
        let r = r.map_err(|e| crate::fsops::net_msg(&e))?;
        if r["user_code"].as_str().unwrap_or("").is_empty() {
            return Err("o site não mandou o código; tente de novo".into());
        }
        let p = Pairing {
            code: r["user_code"].as_str().unwrap_or("").into(),
            url: r["verification_uri_complete"].as_str().unwrap_or("").into(),
            status: "aguardando".into(),
        };
        *self.sh.pairing.lock().unwrap() = Some(p.clone());
        let device_code = r["device_code"].as_str().unwrap_or("").to_string();
        let interval = Duration::from_secs(r["interval"].as_u64().unwrap_or(3).clamp(1, 10));
        let end = Instant::now() + Duration::from_secs(r["expires_in"].as_u64().unwrap_or(600));
        let me = self.clone();
        let code = p.code.clone();
        std::thread::spawn(move || {
            let set = |s: &str| {
                if let Some(p) = me.sh.pairing.lock().unwrap().as_mut().filter(|p| p.code == code) {
                    p.status = s.into();
                }
                me.changed("pareamento");
            };
            while Instant::now() < end {
                std::thread::sleep(interval);
                if me.sh.pairing.lock().unwrap().as_ref().map(|p| p.code != code).unwrap_or(true) {
                    return; // cancelled or replaced by a newer code
                }
                match http.post(&format!("{server}/api/pair/poll"), &json!({"device_code": device_code}), None, Duration::from_secs(15)) {
                    Ok(s) if s["status"] == "approved" => {
                        let mut c = me.conf();
                        if let Some(t) = s["token"].as_str() {
                            c.set("token", json!(t));
                        }
                        if !s["ai_token"].is_null() {
                            c.set("ai_token", s["ai_token"].clone());
                        }
                        if let Some(n) = s["name"].as_str() {
                            c.set("name", json!(n));
                        }
                        let _ = me.save_conf(&c);
                        set("ok");
                        me.start();
                        return;
                    }
                    Ok(s) if s["status"] == "denied" => return set("recusado"),
                    Err(NetErr::Status(400)) => return set("expirado"),
                    _ => {}
                }
            }
            set("expirado");
        });
        Ok(p)
    }

    pub fn pair_cancel(&self) {
        *self.sh.pairing.lock().unwrap() = None;
    }

    /// Forgets the account on this device (the website still lists it until removed there).
    pub fn unpair(&self) {
        self.stop();
        let mut c = self.conf();
        for k in ["token", "ai_token", "name", "settings_at", "settings_dirty"] {
            c.0.remove(k);
        }
        let _ = self.save_conf(&c);
        self.changed("pareamento");
    }

    // ---------- the loop ----------

    /// Starts the background loop (no-op when already running or not paired).
    pub fn start(&self) {
        if self.conf().token().is_none() || self.sh.running.swap(true, Ordering::SeqCst) {
            return;
        }
        self.sh.stop.store(false, Ordering::SeqCst);
        let gen = self.sh.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let me = self.clone();
        std::thread::Builder::new().name("kl-agent".into()).spawn(move || {
            me.run_loop(gen);
            if me.sh.generation.load(Ordering::SeqCst) == gen {
                me.sh.running.store(false, Ordering::SeqCst);
                me.sh.connected.store(false, Ordering::SeqCst);
            }
            me.changed("conexao");
        }).ok();
    }

    /// Asks the loop to stop. It ends after the current long-poll returns (at most ~25 s); nothing runs after that.
    pub fn stop(&self) {
        self.sh.stop.store(true, Ordering::SeqCst);
        self.sh.generation.fetch_add(1, Ordering::SeqCst);
        self.sh.running.store(false, Ordering::SeqCst);
        self.sh.connected.store(false, Ordering::SeqCst);
    }

    fn set_error(&self, e: &str) {
        *self.sh.error.lock().unwrap() = e.into();
    }

    fn run_loop(&self, gen: u64) {
        let http = Http::new();
        let (mut connected, mut failures) = (false, 0u32);
        let alive = || !self.sh.stop.load(Ordering::SeqCst) && self.sh.generation.load(Ordering::SeqCst) == gen;
        while alive() {
            if self.paused() {
                if connected {
                    connected = false;
                    self.sh.connected.store(false, Ordering::Relaxed);
                    self.changed("conexao");
                }
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
            let c = self.conf();
            let Some(token) = c.token().map(str::to_string) else {
                self.set_error("não pareado");
                return;
            };
            let ws = match c.str("workspace").ok_or_else(|| "escolha a pasta da IA".to_string()).and_then(|w| Workspace::new(Path::new(w), c.allow_write(), c.allow_commands())) {
                Ok(mut w) => {
                    w.admin_mode = c.admin_mode();
                    w.approval = c.approval();
                    w
                }
                Err(e) => {
                    self.set_error(&format!("a pasta da IA não abriu: {e}"));
                    std::thread::sleep(Duration::from_secs(3));
                    continue;
                }
            };
            let server = c.server();
            let mut body = json!({
                "wait": if connected { 20 } else { 0 },
                "version": format!("{}-app", kukylink::VERSION),
                "workspace": ws.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                // "local": commands come to this app, which asks the owner on screen before running them.
                "caps": {"write": ws.write, "commands": ws.commands, "approval": if ws.approval == "always" { "none" } else { "local" }, "admin": ws.admin_mode,
                    "tela": self.tela_mode(&c)},
                "settings_at": c.settings_at(),
            });
            if self.sh.tela.take_stop() {
                body["tela_stop"] = json!(true);
            }
            if c.dirty() {
                body["settings_dirty"] = json!(true);
            }
            match http.post(&format!("{server}/node/poll"), &body, Some(&token), Duration::from_secs(35)) {
                Ok(r) => {
                    if r.get("settings_ack").is_some() || r.get("settings").is_some() {
                        kukylink::daemon::apply_settings(&self.paths, r.get("settings"), r.get("settings_at"), r.get("settings_ack"));
                        self.changed("permissoes");
                    }
                    if !connected {
                        connected = true;
                        failures = 0;
                        self.sh.connected.store(true, Ordering::Relaxed);
                        self.set_error("");
                        self.changed("conexao");
                    }
                    if let Some(job) = r.get("job").filter(|j| j.is_object()).cloned() {
                        let (me, http, token) = (self.clone(), http.clone(), token.clone());
                        std::thread::spawn(move || me.handle(&ws, &http, &server, &token, &job));
                    }
                }
                Err(NetErr::Status(401)) => {
                    self.set_error("este aparelho foi removido da conta; conecte de novo");
                    self.sh.connected.store(false, Ordering::Relaxed);
                    self.changed("conexao");
                    return;
                }
                Err(e) => {
                    if connected {
                        self.changed("conexao");
                    }
                    connected = false;
                    self.sh.connected.store(false, Ordering::Relaxed);
                    self.set_error(&crate::fsops::net_msg(&e));
                    let wait = backoff(failures);
                    failures = failures.saturating_add(1);
                    let end = Instant::now() + wait;
                    while Instant::now() < end && alive() {
                        std::thread::sleep(Duration::from_millis(200));
                    }
                }
            }
        }
    }

    /// Runs one job from the server (or a local test call) and returns the payload sent back.
    pub fn execute(&self, ws: &Workspace, action: &str, args: &Value, job_id: &str) -> Value {
        let admin = args.get("admin").and_then(Value::as_bool).unwrap_or(false);
        if self.paused() {
            return json!({"ok": false, "output": "O Kukylink está pausado neste aparelho."});
        }
        if action.starts_with("tela_") {
            let enabled = self.tela_mode(&self.conf()) == "ask";
            let was = matches!(self.sh.tela.estado(), tela::Estado::Ativo { .. });
            let (payload, summary) = self.sh.tela.job(enabled, action, args);
            let now = matches!(self.sh.tela.estado(), tela::Estado::Ativo { .. });
            // "Viu a tela" every few seconds would flood the history: record the start and each batch of actions.
            if !summary.is_empty() && (action != "tela_ver" || !was || payload["ok"] != json!(true)) {
                self.record(action, if action == "tela_ver" && payload["ok"] == json!(true) { "Começou a ver a tela".into() } else { summary }, payload["ok"] == json!(true), None, None);
            }
            if was != now {
                self.changed("tela");
            }
            return payload;
        }
        if action == "run_command" && !admin && ws.approval != "always" {
            let command = args.get("command").and_then(Value::as_str).unwrap_or("").to_string();
            let cwd = args.get("cwd").and_then(Value::as_str).unwrap_or(".").to_string();
            if !self.ask(job_id, &command, &cwd) {
                self.record(action, format!("Comando recusado: {command}"), false, None, None);
                return json!({"ok": false, "output": "O dono recusou o comando neste aparelho (ou não respondeu a tempo)."});
            }
        }
        let w = if admin { ws.as_admin() } else { ws.clone() };
        let undo = if MUTATING.contains(&action) { self.prepare_undo(&w, action, args) } else { None };
        let r = if admin && ws.admin_mode == "off" { Err("modo admin desligado neste aparelho".to_string()) } else { w.run(action, args) };
        let target = undo.as_ref().map(|u| match u {
            Undo::Restore { target, .. } | Undo::RemoveCreated { target } => target.clone(),
            Undo::MoveBack { to, .. } => to.clone(),
        });
        let mut payload = match &r {
            Ok(Out { output, kind, mime }) => {
                let mut o = json!({"ok": true, "output": output});
                if let Some(k) = kind { o["kind"] = json!(k); }
                if let Some(m) = mime { o["mime"] = json!(m); }
                o
            }
            Err(e) => json!({"ok": false, "output": e}),
        };
        let ok = r.is_ok();
        let undo = match (ok, undo, action) {
            (true, Some(Undo::MoveBack { to, .. }), "delete_path") => {
                // "Enviado para a lixeira: <rel> (recuperável)": remember where it came from so the Lixeira can restore it.
                let out = payload["output"].as_str().unwrap_or("");
                let rel = out.trim_start_matches("Enviado para a lixeira: ").trim_end_matches(" (recuperável)");
                let in_trash = if Path::new(rel).is_absolute() { PathBuf::from(rel) } else { w.root.join(rel) };
                if let Some(batch) = in_trash.parent() {
                    fsops::record_origin(batch, &in_trash, &to);
                }
                Some(Undo::MoveBack { from: in_trash, to })
            }
            (true, Some(Undo::MoveBack { from, to }), "move_path") => Some(Undo::MoveBack { from, to }),
            (true, u, _) => u,
            (false, _, _) => None,
        };
        let summary = describe(action, args, &payload);
        self.record(action, summary, ok, if ok { target } else { None }, undo);
        let limit = if payload.get("kind").is_some() { 6_000_000 } else { 400_000 };
        if let Some(s) = payload["output"].as_str() {
            if s.len() > limit {
                payload["output"] = json!(kukylink::util::head_chars(s, limit));
            }
        }
        payload
    }

    fn handle(&self, ws: &Workspace, http: &Http, server: &str, token: &str, job: &Value) {
        let action = job.get("action").and_then(Value::as_str).unwrap_or("");
        let mut args = job.get("args").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
        if action == "run_command" {
            args["deadline"] = job.get("deadline").cloned().unwrap_or(Value::Null);
        }
        let id = job.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let mut payload = self.execute(ws, action, &args, &id);
        payload["id"] = job.get("id").cloned().unwrap_or(Value::Null);
        let _ = http.post(&format!("{server}/node/result"), &payload, Some(token), Duration::from_secs(30));
    }

    /// Workspace with the current permissions (local tool calls and tests).
    pub fn workspace(&self) -> Result<Workspace, String> {
        let c = self.conf();
        let mut w = Workspace::new(Path::new(c.str("workspace").ok_or("escolha a pasta da IA")?), c.allow_write(), c.allow_commands())?;
        w.admin_mode = c.admin_mode();
        w.approval = c.approval();
        Ok(w)
    }

    // ---------- approvals ----------

    fn ask(&self, id: &str, command: &str, cwd: &str) -> bool {
        let id = if id.is_empty() { format!("local-{}", now_ms()) } else { id.to_string() };
        {
            let mut g = self.sh.approvals.lock().unwrap();
            g.push((Approval { id: id.clone(), command: command.into(), cwd: cwd.into(), created: now_ms() }, None));
        }
        self.changed("aprovacao");
        let end = Instant::now() + APPROVAL_WAIT;
        let mut g = self.sh.approvals.lock().unwrap();
        loop {
            if let Some(i) = g.iter().position(|(a, _)| a.id == id) {
                if let Some(d) = g[i].1 {
                    g.remove(i);
                    drop(g);
                    self.changed("aprovacao");
                    return d;
                }
            } else {
                return false;
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() || self.paused() {
                g.retain(|(a, _)| a.id != id);
                drop(g);
                self.changed("aprovacao");
                return false;
            }
            g = self.sh.decided.wait_timeout(g, left.min(Duration::from_millis(500))).unwrap().0;
        }
    }

    pub fn approvals(&self) -> Vec<Approval> {
        self.sh.approvals.lock().unwrap().iter().filter(|(_, d)| d.is_none()).map(|(a, _)| a.clone()).collect()
    }

    pub fn decide(&self, id: &str, approve: bool) -> bool {
        let mut g = self.sh.approvals.lock().unwrap();
        let found = g.iter_mut().find(|(a, _)| a.id == id).map(|e| e.1 = Some(approve)).is_some();
        self.sh.decided.notify_all();
        found
    }

    // ---------- activity and undo ----------

    fn prepare_undo(&self, w: &Workspace, action: &str, a: &Value) -> Option<Undo> {
        let s = |k: &str| a.get(k).and_then(Value::as_str);
        match action {
            "write_file" | "edit_file" => {
                let target = w.resolve(s("path")?, false).ok()?;
                if target.is_file() {
                    let trash_base = if w.inside(&target) { w.root.clone() } else { kukylink::config::home() };
                    // Flat: <trash>/<stamp>-versoes/<name>, with the origin recorded, so the Lixeira lists and restores it.
                    let batch = trash_base.join(TRASH).join(format!("{}-versoes", compact_stamp(now_ms() as i64)));
                    std::fs::create_dir_all(&batch).ok()?;
                    let backup = fsops::free_name(&batch, &target.file_name()?.to_string_lossy());
                    std::fs::copy(&target, &backup).ok()?;
                    fsops::record_origin(&batch, &backup, &target);
                    Some(Undo::Restore { backup, target })
                } else {
                    Some(Undo::RemoveCreated { target })
                }
            }
            "create_directory" => {
                let target = w.resolve(s("path")?, false).ok()?;
                if target.exists() { None } else { Some(Undo::RemoveCreated { target }) }
            }
            "move_path" => Some(Undo::MoveBack { from: w.resolve(s("to")?, false).ok()?, to: w.resolve(s("from")?, true).ok()? }),
            "delete_path" => {
                let p = w.resolve(s("path")?, true).ok()?;
                Some(Undo::MoveBack { from: PathBuf::new(), to: p })
            }
            _ => None,
        }
    }

    fn record(&self, action: &str, summary: String, ok: bool, path: Option<PathBuf>, undo: Option<Undo>) {
        let id = self.sh.next_activity.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut g = self.sh.activity.lock().unwrap();
            g.push(Activity { id, at: now_ms(), action: action.into(), summary, ok, path, undo, undone: false });
            let n = g.len();
            if n > MAX_ACTIVITY {
                g.drain(..n - MAX_ACTIVITY);
            }
        }
        self.save_activity();
        self.changed("atividade");
    }

    /// Newest first.
    pub fn activity(&self) -> Vec<Activity> {
        let mut v = self.sh.activity.lock().unwrap().clone();
        v.reverse();
        v
    }

    /// Paths the AI created or changed (for the "editado pela IA" badge).
    pub fn ai_paths(&self) -> HashSet<PathBuf> {
        self.sh.activity.lock().unwrap().iter().filter(|a| a.ok && !a.undone).filter_map(|a| a.path.clone()).collect()
    }

    pub fn undo(&self, id: u64) -> Result<String, String> {
        let a = self.sh.activity.lock().unwrap().iter().find(|a| a.id == id).cloned().ok_or("item não encontrado")?;
        if a.undone {
            return Err("isso já foi desfeito".into());
        }
        let msg = match a.undo.clone().ok_or("não há como desfazer este item")? {
            Undo::Restore { backup, target } => {
                if !backup.exists() {
                    return Err("a cópia guardada não existe mais (a lixeira foi esvaziada)".into());
                }
                if let Some(d) = target.parent() {
                    std::fs::create_dir_all(d).map_err(|e| fsops::msg(&e))?;
                }
                std::fs::copy(&backup, &target).map_err(|e| fsops::msg(&e))?;
                format!("Versão anterior de {} restaurada", file_name(&target))
            }
            Undo::RemoveCreated { target } => {
                if target.exists() {
                    let trash = self.workspace_path().filter(|w| target.starts_with(w)).map(|w| w.join(TRASH)).unwrap_or_else(|| kukylink::config::home().join(TRASH));
                    fsops::to_trash(&target, &trash)?;
                }
                format!("{} foi para a lixeira", file_name(&target))
            }
            Undo::MoveBack { from, to } => {
                if !from.exists() {
                    return Err("o item não está mais onde a IA deixou".into());
                }
                if to.exists() {
                    return Err("já existe outro item no lugar original".into());
                }
                if let Some(d) = to.parent() {
                    std::fs::create_dir_all(d).map_err(|e| fsops::msg(&e))?;
                }
                kukylink::workspace::move_any(&from, &to)?;
                format!("{} voltou para o lugar", file_name(&to))
            }
        };
        if let Some(x) = self.sh.activity.lock().unwrap().iter_mut().find(|x| x.id == id) {
            x.undone = true;
        }
        self.save_activity();
        self.changed("atividade");
        Ok(msg)
    }

    fn save_activity(&self) {
        let v: Vec<Value> = self.sh.activity.lock().unwrap().iter().map(|a| {
            let undo = a.undo.as_ref().map(|u| match u {
                Undo::Restore { backup, target } => json!({"t": "restore", "a": backup, "b": target}),
                Undo::RemoveCreated { target } => json!({"t": "remove", "b": target}),
                Undo::MoveBack { from, to } => json!({"t": "move", "a": from, "b": to}),
            });
            json!({"id": a.id, "at": a.at, "action": a.action, "summary": a.summary, "ok": a.ok, "path": a.path, "undo": undo, "undone": a.undone})
        }).collect();
        let _ = write_json(&activity_file(&self.paths), &Value::Array(v));
    }

    fn load_activity(&self) {
        let Some(Value::Array(v)) = read_json(&activity_file(&self.paths)) else { return };
        let p = |x: &Value| x.as_str().map(PathBuf::from);
        let list: Vec<Activity> = v.iter().filter_map(|x| {
            let u = &x["undo"];
            let undo = match u["t"].as_str() {
                Some("restore") => Some(Undo::Restore { backup: p(&u["a"])?, target: p(&u["b"])? }),
                Some("remove") => Some(Undo::RemoveCreated { target: p(&u["b"])? }),
                Some("move") => Some(Undo::MoveBack { from: p(&u["a"])?, to: p(&u["b"])? }),
                _ => None,
            };
            Some(Activity { id: x["id"].as_u64()?, at: x["at"].as_u64().unwrap_or(0), action: x["action"].as_str().unwrap_or("").into(),
                summary: x["summary"].as_str().unwrap_or("").into(), ok: x["ok"].as_bool().unwrap_or(false), path: p(&x["path"]), undo, undone: x["undone"].as_bool().unwrap_or(false) })
        }).collect();
        self.sh.next_activity.store(list.iter().map(|a| a.id).max().unwrap_or(0), Ordering::Relaxed);
        *self.sh.activity.lock().unwrap() = list;
    }
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.to_string_lossy().into_owned())
}

/// One short line in Portuguese for the activity list.
fn describe(action: &str, a: &Value, payload: &Value) -> String {
    let s = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let what = match action {
        "list_directory" => format!("Listou a pasta {}", if s("path").is_empty() { ".".into() } else { s("path") }),
        "read_file" => format!("Leu {}", s("path")),
        "file_info" => format!("Viu detalhes de {}", s("path")),
        "search_files" => format!("Buscou \"{}\"", s("pattern")),
        "grep" => format!("Procurou o texto \"{}\"", s("query")),
        "write_file" => format!("Salvou {}", s("path")),
        "edit_file" => format!("Editou {}", s("path")),
        "create_directory" => format!("Criou a pasta {}", s("path")),
        "move_path" => format!("Moveu {} para {}", s("from"), s("to")),
        "delete_path" => format!("Apagou {} (foi para a lixeira)", s("path")),
        "run_command" => format!("Rodou: {}", s("command")),
        "system_info" => "Consultou informações do sistema".into(),
        other => other.to_string(),
    };
    if payload["ok"] == json!(true) {
        what
    } else {
        format!("{what} (falhou: {})", kukylink::util::head_chars(payload["output"].as_str().unwrap_or(""), 120))
    }
}
