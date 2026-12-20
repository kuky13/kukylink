//! Kukylink screen control.
//!
//! The Open Skydive client (capture, accessibility, input, safety and privacy rules) normally talks to its own
//! planner, the "brain", over a local WebSocket. Here the brain is replaced by [`Controle`]: an in-memory brain
//! end that turns MCP tool calls into the same protocol events. Whatever AI the person connected to Kukylink
//! (Claude, ChatGPT, Gemini, Codex, opencode, a local model...) plans; the client still enforces every rule:
//! the session mode, the bound app in private mode, password fields, Esc twice, the user taking over.

use std::time::Duration;

use base64::Engine;
use openskydive_client_core::backend::Backends;
use openskydive_client_core::media;
use openskydive_client_core::privacy::CaptureScope;
use openskydive_client_core::protocol::Mode;
use openskydive_client_core::session::UserMonitor;
use openskydive_client_core::transport::{Incoming, MemTransport, Transport, mem_pair};
use openskydive_client_core::{Client, ClientConfig};
use serde_json::{Value, json};

const WAIT: Duration = Duration::from_millis(400);
pub const MAX_LINES: usize = 20;

/// What the AI sees: the newest frame and, in private mode, the app's controls.
#[derive(Debug, Clone, PartialEq)]
pub struct View {
    pub seq: u32,
    pub jpeg: Vec<u8>,
    pub meta: Value,
    pub elements: Option<Value>,
}

pub struct Controle {
    client: Client<MemTransport>,
    brain: MemTransport,
    mode: Mode,
    seq: u32,
    next_id: u64,
    /// Binary frames drained but not read yet, newest last.
    binary: Vec<Vec<u8>>,
}

impl Controle {
    /// Starts a session in `mode`. Drive (real pointer and keyboard) needs `drive_consent`, which Kukylink gives
    /// only after the owner approved screen control for a limited time.
    pub fn start(
        client_name: &str,
        backends: Backends,
        mode: Mode,
        scope: CaptureScope,
        drive_consent: bool,
        monitor: Option<UserMonitor>,
    ) -> Result<Self, String> {
        if mode == Mode::Drive && !drive_consent {
            return Err("drive_needs_consent".into());
        }
        let (client_end, mut brain) = mem_pair();
        let mut cfg = ClientConfig::new(client_name);
        cfg.mode = mode;
        cfg.scope = scope;
        cfg.drive_consent = drive_consent;
        say(&mut brain, "session.created", json!({"session": "kukylink", "brain": "kukylink/1"}))?;
        let mut client = Client::new(cfg, client_end, backends);
        if let Some(m) = monitor {
            client.set_user_monitor(m);
        }
        client.start(Duration::from_secs(2))?;
        let mut c = Controle { client, brain, mode, seq: 0, next_id: 0, binary: Vec::new() };
        c.drain(); // session.create, client.state
        Ok(c)
    }

    pub fn mode(&self) -> Mode {
        self.mode
    }

    /// Captures the screen (or only the bound app) once.
    pub fn view(&mut self) -> Result<View, String> {
        if !self.client.capture_once()? {
            return Err("capture_stopped".into());
        }
        let mut view = View { seq: 0, jpeg: Vec::new(), meta: Value::Null, elements: None };
        self.binary.clear();
        for (kind, data) in self.drain() {
            match kind.as_str() {
                "media" => {
                    let bytes = self.binary.pop().unwrap_or_default();
                    let (_, _, seq, jpeg) = media::decode(&bytes)?;
                    view.seq = seq;
                    view.jpeg = jpeg.to_vec();
                }
                "media.frame.meta" => view.meta = data,
                "ax.elements" => view.elements = Some(data),
                _ => {}
            }
        }
        if view.jpeg.is_empty() {
            return Err("no_frame".into());
        }
        self.seq = view.seq;
        Ok(view)
    }

    /// Runs command lines (`click 120 300`, `type "oi"`, `press control+c`, `press #3`...) against the latest
    /// frame. Returns one result per line, as the client reports it (planned, done, or the refusal reason).
    pub fn act(&mut self, lines: &[String]) -> Result<Value, String> {
        if lines.is_empty() || lines.len() > MAX_LINES {
            return Err(format!("send 1 to {MAX_LINES} lines"));
        }
        if self.seq == 0 {
            return Err("call tela_ver first: commands refer to a frame".into());
        }
        let cmds: Vec<Value> = lines
            .iter()
            .map(|l| {
                self.next_id += 1;
                json!({"cmd_id": format!("k{}", self.next_id), "line": l, "frame_seq": self.seq, "mode": self.mode.as_str()})
            })
            .collect();
        say(&mut self.brain, "computer.commands", json!({ "cmds": cmds }))?;
        self.client.pump(WAIT)?;
        let mut results = Value::Null;
        for (kind, data) in self.drain() {
            if kind == "computer.command.results" {
                results = data["results"].clone();
            }
        }
        if self.client.stopped() {
            return Err("stopped: the person pressed Esc twice or took over".into());
        }
        Ok(results)
    }

    /// Polls what the person did (Esc twice, taking the mouse back) and says whether the session is stopped.
    pub fn parado(&mut self) -> bool {
        let _ = self.client.poll_user();
        self.client.stopped()
    }

    /// Lets go of every key and button the agent holds.
    pub fn stop(&mut self) -> Vec<String> {
        self.client.release_input()
    }

    /// Everything the client sent since the last call, as (event type, data). Binary frames go to `binary`.
    fn drain(&mut self) -> Vec<(String, Value)> {
        let mut out = Vec::new();
        while let Ok(Some(m)) = self.brain.recv(Duration::from_millis(5)) {
            match m {
                Incoming::Text(t) => {
                    if let Ok(v) = serde_json::from_str::<Value>(&t) {
                        out.push((v["type"].as_str().unwrap_or_default().to_string(), v["data"].clone()));
                    }
                }
                Incoming::Binary(b) => {
                    self.binary.insert(0, b);
                    out.push(("media".into(), Value::Null));
                }
                Incoming::Closed => break,
            }
        }
        out
    }
}

fn say(brain: &mut MemTransport, kind: &str, data: Value) -> Result<(), String> {
    brain.send_text(json!({"type": kind, "id": "evt_k", "session": "kukylink", "ts": 0.0, "data": data}).to_string())
}

// ---------------------------------------------------------------- MCP

pub const INSTRUCTIONS: &str = "Screen control of the person's computer through Kukylink. Call tela_ver to get a screenshot \
(coordinates are pixels of that image) and, when an app is bound, its numbered controls. Then call tela_agir with \
command lines: move X Y, click X Y [right|middle|x2], double X Y, drag X1 Y1 X2 Y2, scroll X Y DX DY, type \"text\", \
press KEY[+KEY], press #N or click #N (a numbered control), focus #N, wait SECONDS, open \"App\". Look again after each \
batch. The person can stop everything with Esc twice; password fields are never read or typed into.";

pub fn tools() -> Value {
    json!([
        {"name": "tela_ver", "description": "Screenshot of the computer's screen (or of the bound app only) and its numbered controls.",
         "inputSchema": {"type": "object", "properties": {}}},
        {"name": "tela_agir", "description": "Run up to 20 command lines on the latest screenshot. Returns one result per line.",
         "inputSchema": {"type": "object", "properties": {"linhas": {"type": "array", "items": {"type": "string"}, "maxItems": MAX_LINES}}, "required": ["linhas"]}},
        {"name": "tela_parar", "description": "Release every key and mouse button the AI is holding.",
         "inputSchema": {"type": "object", "properties": {}}}
    ])
}

/// Answers one MCP JSON-RPC request. `None` for notifications.
pub fn handle(c: &mut Controle, req: &Value) -> Option<Value> {
    let id = req.get("id")?.clone();
    let method = req["method"].as_str().unwrap_or_default();
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": req["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "kukylink-controle", "version": env!("CARGO_PKG_VERSION")},
            "instructions": INSTRUCTIONS,
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools": tools()})),
        "tools/call" => Ok(call(c, &req["params"])),
        _ => Err(json!({"code": -32601, "message": "method not found"})),
    };
    Some(match result {
        Ok(r) => json!({"jsonrpc": "2.0", "id": id, "result": r}),
        Err(e) => json!({"jsonrpc": "2.0", "id": id, "error": e}),
    })
}

fn call(c: &mut Controle, params: &Value) -> Value {
    let text = |s: String, error: bool| json!({"content": [{"type": "text", "text": s}], "isError": error});
    match params["name"].as_str().unwrap_or_default() {
        "tela_ver" => match c.view() {
            Ok(v) => {
                let mut info = json!({"frame_seq": v.seq, "modo": c.mode().as_str(), "frame": v.meta});
                if let Some(e) = v.elements {
                    info["controles"] = e;
                }
                json!({"content": [
                    {"type": "image", "data": base64::engine::general_purpose::STANDARD.encode(&v.jpeg), "mimeType": "image/jpeg"},
                    {"type": "text", "text": info.to_string()}
                ]})
            }
            Err(e) => text(e, true),
        },
        "tela_agir" => {
            let lines: Vec<String> = params["arguments"]["linhas"]
                .as_array()
                .map(|a| a.iter().filter_map(|l| l.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            match c.act(&lines) {
                Ok(r) => text(r.to_string(), false),
                Err(e) => text(e, true),
            }
        }
        "tela_parar" => text(json!({"soltou": c.stop()}).to_string(), false),
        other => text(format!("unknown tool {other}"), true),
    }
}

#[cfg(test)]
mod tests;
