//! The background loop. One thread blocks on the long-poll (no CPU while idle); each job runs on a small bounded pool
//! so a slow command never stops the computer from answering other calls.
use serde_json::{json, Map, Value};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::config::{log, read_pid, set_state, Conf, Paths, NPX};
use crate::net::{backoff, Http, NetErr};
use crate::workspace::{Out, Workspace};

const MAX_JOBS: usize = 4;
const UPDATE_EVERY: Duration = Duration::from_secs(3600);

fn state(p: &Paths, pairs: &[(&str, Value)]) {
    set_state(p, pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect::<Map<_, _>>());
}

/// Counting semaphore for the job pool.
struct Slots(Mutex<usize>, Condvar);
impl Slots {
    fn take(&self) {
        let mut n = self.0.lock().unwrap();
        while *n == 0 {
            n = self.1.wait(n).unwrap();
        }
        *n -= 1;
    }
    fn give(&self) {
        *self.0.lock().unwrap() += 1;
        self.1.notify_one();
    }
}

pub fn run(p: &Paths) -> i32 {
    let _ = std::fs::create_dir_all(&p.dir);
    if let Some(other) = read_pid(p) {
        if other != std::process::id() && crate::service::alive(other) {
            log(p, &format!("já existe uma instância rodando (pid {other}); saindo"));
            return 0;
        }
    }
    let _ = std::fs::write(&p.pid, std::process::id().to_string());
    crate::service::on_terminate(p);

    let c = Conf::load(p);
    let mut ws = match c.str("workspace").ok_or("sem pasta".to_string()).and_then(|w| Workspace::new(std::path::Path::new(w), c.allow_write(), c.allow_commands())) {
        Ok(w) => w,
        Err(e) => {
            log(p, &format!("pasta inválida: {e}"));
            state(p, &[("connected", json!(false)), ("error", json!(format!("pasta inválida: {e}")))]);
            return 1;
        }
    };
    ws.admin_mode = c.admin_mode();
    ws.approval = c.approval();
    let Some(token) = c.token().map(str::to_string) else {
        state(p, &[("connected", json!(false)), ("error", json!("não pareado"))]);
        return 1;
    };
    let server = c.server();
    let http = Http::new();
    log(p, &format!("iniciado v{}-rust · pasta {} · edição {} · comandos {} · admin {}", crate::VERSION, ws.root.display(),
        if ws.write { "sim" } else { "não" }, if ws.commands { "sim" } else { "não" }, ws.admin_mode));

    let slots = Arc::new(Slots(Mutex::new(MAX_JOBS), Condvar::new()));
    let (mut connected, mut failures) = (false, 0u32);
    let mut next_update = Instant::now() + Duration::from_secs(60);
    let workspace_name = ws.root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    loop {
        if crate::config::env("NO_UPDATE").is_none() && Instant::now() >= next_update {
            next_update = Instant::now() + UPDATE_EVERY;
            if let Some(v) = crate::update::apply(&http, &server, p) {
                log(p, &format!("atualizado para v{v}; reiniciando"));
                let _ = std::fs::remove_file(&p.pid);
                crate::service::restart_after_update(p);
            }
        }
        // Permission changes made in the terminal (or applied from the website) are picked up without a restart.
        let cur = match crate::config::read_json(&p.conf) {
            Some(Value::Object(m)) => Conf(m),
            _ => c.clone(),
        };
        if cur.token() != Some(token.as_str()) {
            log(p, "token mudou; saindo");
            return 0;
        }
        ws.write = cur.allow_write();
        ws.commands = cur.allow_commands();
        ws.admin_mode = cur.admin_mode();
        ws.approval = cur.approval();
        let mut body = json!({
            "wait": if connected { 25 } else { 0 },
            "version": format!("{}-rust", crate::VERSION),
            "workspace": workspace_name,
            "caps": {"write": ws.write, "commands": ws.commands, "approval": if ws.approval == "always" { "none" } else { "web" }, "admin": ws.admin_mode},
            "settings_at": cur.settings_at(),
        });
        if cur.dirty() {
            body["settings_dirty"] = json!(true);
        }
        match http.post(&format!("{server}/node/poll"), &body, Some(&token), Duration::from_secs(40)) {
            Ok(r) => {
                if r.get("settings_ack").is_some() || r.get("settings").is_some() {
                    apply_settings(p, r.get("settings"), r.get("settings_at"), r.get("settings_ack"));
                }
                if let Some(latest) = r.get("latest").and_then(Value::as_str) {
                    if crate::update::newer(latest, crate::VERSION) && next_update > Instant::now() + Duration::from_secs(600) {
                        log(p, &format!("nova versão {latest} disponível"));
                        next_update = Instant::now();
                    }
                }
                if !connected {
                    connected = true;
                    failures = 0;
                    log(p, "conectado");
                    state(p, &[("connected", json!(true)), ("since", json!(crate::util::now_ms()))]);
                }
                if let Some(job) = r.get("job").filter(|j| j.is_object()).cloned() {
                    slots.take();
                    let (slots, ws, http, server, token, paths) = (slots.clone(), ws.clone(), http.clone(), server.clone(), token.clone(), Paths::get());
                    std::thread::spawn(move || {
                        handle(&paths, &ws, &http, &server, &token, &job);
                        slots.give();
                    });
                }
            }
            Err(NetErr::Status(401)) => {
                log(p, "computador removido da conta; pareie de novo");
                state(p, &[("connected", json!(false)), ("error", json!("removido da conta: rode o comando de instalação de novo"))]);
                return 1;
            }
            Err(e) => {
                if connected {
                    log(p, &format!("desconectado: {e}"));
                }
                connected = false;
                state(p, &[("connected", json!(false)), ("error", json!(match e { NetErr::Status(s) => format!("HTTP {s}"), _ => "sem conexão".into() }))]);
                std::thread::sleep(backoff(failures));
                failures = failures.saturating_add(1);
            }
        }
    }
}

/// Saves what the website chose (or the server's receipt for a change made here). Re-reads the file so nothing else is lost.
pub fn apply_settings(p: &Paths, settings: Option<&Value>, at: Option<&Value>, ack: Option<&Value>) {
    let Some(Value::Object(m)) = crate::config::read_json(&p.conf) else { return };
    let mut c = Conf(m);
    if let Some(ack) = ack {
        c.set("settings_at", ack.clone());
        c.0.remove("settings_dirty");
    } else if let (Some(s), false) = (settings, c.dirty()) {
        if !c.web_control() {
            c.mark_dirty();
            log(p, "mudança de permissões pelo site ignorada (controle pelo site desligado aqui)");
        } else {
            let b = |k: &str| s.get(k).and_then(Value::as_bool).unwrap_or(false);
            c.set("allow_write", json!(b("write")));
            c.set("allow_commands", json!(b("commands")));
            c.set("command_approval", json!(if s.get("approval").and_then(Value::as_str) == Some("always") { "always" } else { "ask" }));
            let adm = match s.get("admin").and_then(Value::as_str) { Some(m @ ("off" | "ask" | "always")) => m, _ => "ask" };
            c.set("admin", json!(adm));
            c.set("settings_at", at.cloned().unwrap_or(json!(0)));
            log(p, &format!("permissões mudadas pelo site: edição {} · comandos {} · aprovação {} · admin {}",
                if c.allow_write() { "sim" } else { "não" }, if c.allow_commands() { "sim" } else { "não" }, c.approval(), c.admin_mode()));
        }
    }
    let _ = c.save(p);
}

fn handle(p: &Paths, ws: &Workspace, http: &Http, server: &str, token: &str, job: &Value) {
    let action = job.get("action").and_then(Value::as_str).unwrap_or("");
    let mut args = job.get("args").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
    if action == "run_command" {
        args["deadline"] = job.get("deadline").cloned().unwrap_or(Value::Null);
    }
    let admin = args.get("admin").and_then(Value::as_bool).unwrap_or(false);
    let r = if admin && ws.admin_mode == "off" {
        Err("modo admin desligado neste computador".to_string())
    } else {
        let w = if admin { ws.as_admin() } else { ws.clone() };
        if action == "run_command" {
            log(p, &format!("executando{}: {}", if admin { " (admin)" } else { "" }, args.get("command").and_then(Value::as_str).unwrap_or("")));
        }
        w.run(action, &args)
    };
    let mut payload = match r {
        Ok(Out { output, kind, mime }) => {
            let mut o = json!({"ok": true, "output": output});
            if let Some(k) = kind { o["kind"] = json!(k); }
            if let Some(m) = mime { o["mime"] = json!(m); }
            o
        }
        Err(e) => {
            let tcc = cfg!(target_os = "macos") && e.contains("operation not permitted");
            json!({"ok": false, "output": if tcc { format!("{e}\nO macOS bloqueou o acesso a essa pasta. No Mac, abra Ajustes do Sistema > Privacidade e Segurança > Acesso Total ao Disco e ligue para o \"kukylink\". Depois rode: kukylink stop e kukylink start.") } else { e }})
        }
    };
    if ["write_file", "edit_file", "move_path", "delete_path", "create_directory"].contains(&action) && payload["ok"] == json!(true) {
        log(p, payload["output"].as_str().unwrap_or(""));
    }
    let limit = if payload.get("kind").is_some() { 6_000_000 } else { 400_000 };
    if let Some(s) = payload["output"].as_str() {
        if s.len() > limit {
            payload["output"] = json!(crate::util::head_chars(s, limit));
        }
    }
    payload["id"] = job.get("id").cloned().unwrap_or(Value::Null);
    let _ = http.post(&format!("{server}/node/result"), &payload, Some(token), Duration::from_secs(30));
}

pub fn not_paired_hint() -> String {
    format!("Rode: {NPX}")
}
