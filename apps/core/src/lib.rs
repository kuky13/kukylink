//! Kukylink apps core. Everything the apps do lives here; the UIs (Slint on Windows/Linux, Compose on Android) only draw.
//!
//! - [`fsops`]  listing, sorting, rename, new folder, copy/move/trash primitives, restore, open with the system app
//! - [`search`] instant name search over an in-memory index
//! - [`ops`]    background queue for copy, move and trash, with progress and cancel
//! - [`agent`]  the embedded Kukylink agent (pairing, long-poll, approvals, activity with undo, pause, permissions)
//! - [`App`]    ties them together; [`App::call`] is the JSON entry point used by the Android bridge
pub mod agent;
pub mod cerebro;
pub mod clean;
pub mod releases;
pub mod fsops;
pub mod ops;
pub mod search;
pub mod tela;

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub use agent::Agent;
pub use fsops::{Category, Entry, Sort};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone)]
pub struct App {
    pub agent: Agent,
    pub ops: ops::Queue,
    pub index: search::Index,
    pub home: PathBuf,
    pub clean: clean::Cleaner,
    /// Android: the screen requests the accessibility service takes and answers (see tela::Fila).
    pub fila: Arc<std::sync::OnceLock<Arc<tela::Fila>>>,
    /// The app's own assistant (see cerebro).
    pub cerebro: cerebro::Cerebro,
}

/// The assistant's eyes and hands: this device's screen, through the agent (same rules and indicator as a remote session).
struct OlhosDoApp {
    agent: Agent,
    cerebro: cerebro::Cerebro,
}

impl OlhosDoApp {
    fn falhou(&self, v: &Value) -> String {
        let e = v["output"].as_str().unwrap_or("falhou").to_string();
        // A stop on the device (Esc twice, red banner) blocks the screen: the assistant must stop too.
        if e.contains("parou") || e.contains("não está ativo") || e.contains("pausado") {
            self.cerebro.parar();
        }
        e
    }
}

impl cerebro::Olhos for OlhosDoApp {
    fn ver(&self) -> Result<(Vec<u8>, Value), String> {
        let v = self.agent.tela_local_job("tela_ver", &[]);
        if v["ok"] != json!(true) {
            return Err(self.falhou(&v));
        }
        use base64::Engine;
        let jpeg = base64::engine::general_purpose::STANDARD.decode(v["output"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
        let info = serde_json::from_str(v["extra"].as_str().unwrap_or("null")).unwrap_or(Value::Null);
        Ok((jpeg, info))
    }
    fn agir(&self, lines: &[String]) -> Result<String, String> {
        let v = self.agent.tela_local_job("tela_agir", lines);
        if v["ok"] == json!(true) { Ok(v["output"].as_str().unwrap_or("").to_string()) } else { Err(self.falhou(&v)) }
    }
    fn fim(&self) {
        self.agent.tela_local_fim();
    }
}

impl App {
    /// `data_dir` keeps the agent files (config.json, activity). `home` is where browsing starts and the non-shared trash lives.
    pub fn new(data_dir: PathBuf, home: PathBuf, device_name: &str, os_label: &str) -> App {
        let agent = Agent::new(data_dir, device_name, os_label);
        let (a2, h2) = (agent.clone(), home.clone());
        let trash_for: Arc<dyn Fn(&Path) -> PathBuf + Send + Sync> = Arc::new(move |p: &Path| fsops::trash_root_for(p, a2.workspace_path().as_deref(), &h2));
        App { clean: Default::default(), fila: Default::default(), cerebro: Default::default(), agent, ops: ops::Queue::new(trash_for), index: search::Index::new(), home }
    }

    /// Marks the items the AI touched.
    pub fn mark_ai(&self, v: &mut [Entry]) {
        let ai = self.agent.ai_paths();
        if ai.is_empty() {
            return;
        }
        for e in v.iter_mut() {
            e.ai = ai.contains(&e.path);
        }
    }

    pub fn list(&self, dir: &Path, sort: Sort, desc: bool, hidden: bool) -> Result<Vec<Entry>, String> {
        let mut v = fsops::list_dir(dir, sort, desc, hidden)?;
        self.mark_ai(&mut v);
        Ok(v)
    }

    pub fn search(&self, q: &str, category: Option<Category>, limit: usize) -> Vec<Entry> {
        let mut v = self.index.query(q, category, limit);
        self.mark_ai(&mut v);
        v
    }

    /// The trash folders shown in "Lixeira": the shared folder's (where the AI's deletions go) and the home one.
    pub fn trashes(&self) -> Vec<PathBuf> {
        let mut v = vec![];
        if let Some(w) = self.agent.workspace_path() {
            v.push(w.join(kukylink::policy::TRASH));
        }
        let h = self.home.join(kukylink::policy::TRASH);
        if !v.contains(&h) {
            v.push(h);
        }
        v
    }

    /// Sends a goal (or an answer) to the app's own assistant. `a`: provedor, modelo, base, chave, texto.
    pub fn cerebro_enviar(&self, a: &Value) -> Result<(), String> {
        let cfg = cerebro::Config::from_json(a)?;
        self.agent.tela_local_iniciar()?;
        let olhos = Arc::new(OlhosDoApp { agent: self.agent.clone(), cerebro: self.cerebro.clone() });
        self.cerebro.enviar(cfg, a.get("texto").and_then(Value::as_str).unwrap_or(""), olhos).inspect_err(|_| self.agent.tela_local_fim())
    }

    /// Stops the assistant now: the screen session ends at once, the model call in flight is dropped when it returns.
    pub fn cerebro_parar(&self) {
        self.cerebro.parar();
        self.agent.tela_local_fim();
    }

    /// JSON entry point: `method` plus an object of arguments, returns `{"ok": true, ...}` or `{"ok": false, "error": "..."}`.
    /// The Android app calls this through JNI; the desktop app uses the Rust API directly.
    pub fn call(&self, method: &str, a: &Value) -> Value {
        match self.call_inner(method, a) {
            Ok(v) => {
                let mut o = json!({"ok": true});
                if let Value::Object(m) = v {
                    o.as_object_mut().unwrap().extend(m);
                } else if !v.is_null() {
                    o["result"] = v;
                }
                o
            }
            Err(e) => json!({"ok": false, "error": e}),
        }
    }

    fn call_inner(&self, method: &str, a: &Value) -> Result<Value, String> {
        let s = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("");
        let pth = |k: &str| -> Result<PathBuf, String> {
            let v = s(k);
            if v.is_empty() { Err(format!("falta {k}")) } else { Ok(PathBuf::from(v)) }
        };
        let paths = |k: &str| -> Vec<PathBuf> { a.get(k).and_then(Value::as_array).map(|v| v.iter().filter_map(Value::as_str).map(PathBuf::from).collect()).unwrap_or_default() };
        match method {
            "clean" => self.clean.call(&self.home, a),
            "app_update" => releases::check(&self.agent.paths.dir.join("updates"), s("expected")),
            "version" => Ok(json!({"version": VERSION, "agent": kukylink::VERSION})),
            "list" => {
                let dir = pth("path")?;
                let v = self.list(&dir, Sort::from_key(s("sort")), a["desc"] == json!(true), a["hidden"] == json!(true))?;
                Ok(json!({"path": dir, "entries": entries_json(&v)}))
            }
            "search" => {
                let cat = Category::from_key(s("category"));
                let limit = a["limit"].as_u64().unwrap_or(300) as usize;
                Ok(json!({"entries": entries_json(&self.search(s("q"), cat, limit)), "indexed": self.index.count(), "building": self.index.building()}))
            }
            "index" => {
                let roots = paths("roots");
                self.index.rebuild(if roots.is_empty() { vec![self.home.clone()] } else { roots });
                Ok(Value::Null)
            }
            "mkdir" => Ok(json!({"path": fsops::new_folder(&pth("path")?, s("name"))?})),
            "rename" => Ok(json!({"path": fsops::rename(&pth("path")?, s("name"))?})),
            "copy" | "move" | "trash" => {
                let kind = match method { "copy" => ops::OpKind::Copy, "move" => ops::OpKind::Move, _ => ops::OpKind::Trash };
                let srcs = paths("paths");
                if srcs.is_empty() {
                    return Err("nada selecionado".into());
                }
                let dest = if kind == ops::OpKind::Trash { None } else { Some(pth("dest")?) };
                Ok(json!({"op": self.ops.submit(kind, srcs, dest)}))
            }
            "ops" => Ok(json!({"ops": self.ops.list().iter().map(op_json).collect::<Vec<_>>()})),
            "cancel_op" => {
                self.ops.cancel(a["op"].as_u64().unwrap_or(0));
                Ok(Value::Null)
            }
            "trash_list" => Ok(json!({"items": fsops::list_trash(&self.trashes()).iter().map(|t| {
                let mut e = entry_json(&t.entry);
                e["original"] = json!(t.original);
                e
            }).collect::<Vec<_>>()})),
            "restore" => Ok(json!({"path": fsops::restore(&pth("path")?)?})),
            "purge" => fsops::purge(&pth("path")?).map(|_| Value::Null),
            "status" => Ok(status_json(&self.agent.status())),
            "set_server" => self.agent.set_server(s("url")).map(|_| Value::Null),
            "set_workspace" => self.agent.set_workspace(&pth("path")?).map(|_| Value::Null),
            "set_permission" => self.agent.set_permission(s("key"), s("value")).map(|_| Value::Null),
            "pair_start" => {
                let p = self.agent.pair_start()?;
                Ok(json!({"code": p.code, "url": p.url}))
            }
            "pair_cancel" => {
                self.agent.pair_cancel();
                Ok(Value::Null)
            }
            "unpair" => {
                self.agent.unpair();
                Ok(Value::Null)
            }
            "start" => {
                self.agent.start();
                Ok(Value::Null)
            }
            "stop" => {
                self.agent.stop();
                Ok(Value::Null)
            }
            "pause" => {
                self.agent.pause(a["minutes"].as_u64().unwrap_or(60));
                Ok(Value::Null)
            }
            "approvals" => Ok(json!({"approvals": self.agent.approvals().iter().map(|x| json!({"id": x.id, "command": x.command, "cwd": x.cwd, "created": x.created})).collect::<Vec<_>>()})),
            "decide" => {
                if self.agent.decide(s("id"), a["approve"] == json!(true)) { Ok(Value::Null) } else { Err("pedido não encontrado (já expirou?)".into()) }
            }
            "activity" => Ok(json!({"activity": self.agent.activity().iter().map(|x| json!({"id": x.id, "at": x.at, "action": x.action, "summary": x.summary,
                "ok": x.ok, "path": x.path, "can_undo": x.undo.is_some() && !x.undone, "undone": x.undone})).collect::<Vec<_>>()})),
            "undo" => Ok(json!({"message": self.agent.undo(a["id"].as_u64().unwrap_or(0))?})),
            // Runs one AI tool here, with the same rules as a call from the account (tests and the "testar" button).
            "tool" => {
                let ws = self.agent.workspace()?;
                Ok(self.agent.execute(&ws, s("action"), a.get("args").unwrap_or(&json!({})), ""))
            }
            // Screen control through the app (Android): the accessibility service registers, then loops on tela_proximo.
            "tela_registrar" => {
                let f = self.fila.get_or_init(|| Arc::new(tela::Fila::default())).clone();
                self.agent.set_tela_backend(f);
                Ok(Value::Null)
            }
            "tela_proximo" => {
                let f = self.fila.get().ok_or("controle de tela não registrado")?;
                Ok(json!({"pedido": f.proximo(std::time::Duration::from_millis(a["wait_ms"].as_u64().unwrap_or(20_000).min(30_000)))}))
            }
            "tela_responder" => {
                let f = self.fila.get().ok_or("controle de tela não registrado")?;
                f.responder(a["id"].as_u64().unwrap_or(0), a.get("resposta").cloned().unwrap_or(json!({"ok": false})));
                Ok(Value::Null)
            }
            "tela_parar" => Ok(json!({"parou": self.agent.tela_parar()})),
            "bug_enviar" => self.agent.enviar_bug(a).map(|_| Value::Null),
            "cerebro_enviar" => self.cerebro_enviar(a).map(|_| Value::Null),
            "cerebro_estado" => Ok(self.cerebro.estado()),
            "cerebro_parar" => {
                self.cerebro_parar();
                Ok(Value::Null)
            }
            "cerebro_limpar" => {
                self.cerebro.limpar();
                Ok(Value::Null)
            }
            "open" => fsops::open_system(&pth("path")?).map(|_| Value::Null),
            m => Err(format!("método desconhecido: {m}")),
        }
    }
}

pub fn entry_json(e: &Entry) -> Value {
    json!({"name": e.name, "path": e.path, "dir": e.is_dir, "size": e.size, "size_text": if e.is_dir { String::new() } else { fsops::human(e.size) },
        "modified": e.modified, "category": e.category.key(), "ai": e.ai})
}

pub fn entries_json(v: &[Entry]) -> Vec<Value> {
    v.iter().map(entry_json).collect()
}

pub fn op_json(o: &ops::OpStatus) -> Value {
    let (state, error) = match &o.state {
        ops::OpState::Queued => ("fila", None),
        ops::OpState::Running => ("rodando", None),
        ops::OpState::Done => ("pronto", None),
        ops::OpState::Failed(e) => ("erro", Some(e.clone())),
        ops::OpState::Cancelled => ("cancelado", None),
    };
    json!({"id": o.id, "label": o.label, "done": o.done, "total": o.total, "state": state, "error": error})
}

pub fn status_json(s: &agent::Status) -> Value {
    json!({"paired": s.paired, "name": s.name, "server": s.server, "running": s.running, "connected": s.connected, "error": s.error,
        "workspace": s.workspace, "paused_until": s.paused_until, "allow_write": s.allow_write, "allow_commands": s.allow_commands,
        "approval": s.approval, "admin": s.admin, "web_control": s.web_control, "tela": s.tela,
        "tela_ativa": s.tela_ativa.map(|(c, d)| json!({"controlar": c, "desde": d})),
        "pairing": s.pairing.as_ref().map(|p| json!({"code": p.code, "url": p.url, "status": p.status}))})
}
