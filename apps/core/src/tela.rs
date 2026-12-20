//! Screen control on this device (sessão de tela). The server only sends `tela_ver`, `tela_agir` and `tela_parar`
//! while the owner approved a session in the dashboard; this module checks again here, on the device:
//! - the owner turned "Controle de tela" on in this app (conf `tela` = "ask"; off by default, never set by the website);
//! - `tela_agir` needs a session in mode "controlar";
//! - the person can stop at any moment (Esc twice on the PC, the red square on Android, or the app's button): the
//!   device then refuses screen jobs for a while and tells the server to end the session at the next poll;
//! - after [`IDLE`] without a screen job the session ends here by itself and the indicator goes away.
//!
//! The platform gives a [`Backend`]: Windows uses the Open Skydive engine (apps/controle), Android the accessibility
//! service through [`Fila`] (Kotlin takes requests with `tela_proximo` and answers with `tela_responder`).
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use kukylink::util::now_ms;

/// Without a screen job for this long, the session ends on the device.
pub const IDLE: Duration = Duration::from_secs(180);
/// After the person stops, screen jobs are refused for this long (the server ends the session at the next poll).
pub const STOP_BLOCK_MS: u64 = 120_000;
pub const MAX_LINES: usize = 20;

/// What the AI sees: a JPEG of the screen and a small JSON with the frame size and, when known, numbered controls.
pub struct View {
    pub jpeg: Vec<u8>,
    pub info: Value,
}

pub trait Backend: Send + Sync {
    /// Starts (or keeps) the session in this mode and shows the indicator. `controlar` false = screenshots only.
    fn iniciar(&self, controlar: bool) -> Result<(), String>;
    fn ver(&self) -> Result<View, String>;
    /// Runs command lines on the latest screenshot; one result per line.
    fn agir(&self, lines: &[String]) -> Result<Value, String>;
    /// Releases held keys and buttons, ends the session and hides the indicator.
    fn parar(&self);
    /// True when the person stopped it on the device (Esc twice, red square) since the last call.
    fn parado_pelo_usuario(&self) -> bool {
        false
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Estado {
    Desligado,
    Ativo { controlar: bool, desde: u64 },
}

#[derive(Default)]
struct Inner {
    backend: Option<Arc<dyn Backend>>,
    estado: Option<(bool, u64)>, // (controlar, since)
    last: Option<Instant>,
}

#[derive(Default)]
pub struct Tela {
    inner: Mutex<Inner>,
    blocked_until: AtomicU64,
    stop_pending: std::sync::atomic::AtomicBool,
    /// The owner is using the app's own assistant: remote screen jobs are refused meanwhile.
    local: std::sync::atomic::AtomicBool,
}

impl Tela {
    pub fn set_backend(&self, b: Arc<dyn Backend>) {
        self.inner.lock().unwrap().backend = Some(b);
    }

    pub fn has_backend(&self) -> bool {
        self.inner.lock().unwrap().backend.is_some()
    }

    pub fn estado(&self) -> Estado {
        match self.inner.lock().unwrap().estado {
            Some((controlar, desde)) => Estado::Ativo { controlar, desde },
            None => Estado::Desligado,
        }
    }

    /// The poll body flag: the person stopped, the server must end the session. Cleared once read.
    pub fn take_stop(&self) -> bool {
        self.stop_pending.swap(false, Ordering::SeqCst)
    }

    /// The person stopped screen control on this device.
    pub fn parar_local(&self) -> bool {
        let b = {
            let mut g = self.inner.lock().unwrap();
            let was = g.estado.take().is_some();
            g.last = None;
            if !was {
                return false;
            }
            g.backend.clone()
        };
        if let Some(b) = b {
            b.parar();
        }
        self.blocked_until.store(now_ms() + STOP_BLOCK_MS, Ordering::SeqCst);
        self.stop_pending.store(true, Ordering::SeqCst);
        true
    }

    /// Ends an idle session (called every few seconds). Returns true when it ended one.
    pub fn tick(&self) -> bool {
        let (b, user_stop) = {
            let g = self.inner.lock().unwrap();
            if g.estado.is_none() {
                return false;
            }
            let user_stop = g.backend.as_ref().map(|b| b.parado_pelo_usuario()).unwrap_or(false);
            let idle = g.last.map(|t| t.elapsed() > IDLE).unwrap_or(true);
            if !idle && !user_stop {
                return false;
            }
            (g.backend.clone(), user_stop)
        };
        if user_stop {
            return self.parar_local();
        }
        let mut g = self.inner.lock().unwrap();
        g.estado = None;
        g.last = None;
        drop(g);
        if let Some(b) = b {
            b.parar();
        }
        true
    }

    /// One screen job from the server. `enabled`: the owner turned screen control on in this app.
    /// Returns the payload for /node/result and a one-line summary for "O que a IA fez" (never the typed text).
    pub fn job(&self, enabled: bool, action: &str, args: &Value) -> (Value, String) {
        if action != "tela_parar" && self.local.load(Ordering::SeqCst) {
            return (json!({"ok": false, "output": "o dono está usando o assistente do app nesta tela"}), String::new());
        }
        self.run(enabled, action, args)
    }

    /// The owner starts the app's own assistant. Refused while a remote session is open. Lifts the block left by an
    /// earlier stop: the owner is the one asking.
    pub fn local_iniciar(&self) -> Result<(), String> {
        if !self.has_backend() {
            return Err("este aparelho não tem controle de tela".into());
        }
        if !self.local.load(Ordering::SeqCst) && self.inner.lock().unwrap().estado.is_some() {
            return Err("a IA conectada está usando a tela agora; encerre essa sessão antes".into());
        }
        self.blocked_until.store(0, Ordering::SeqCst);
        self.local.store(true, Ordering::SeqCst);
        Ok(())
    }

    /// One screen step of the app's own assistant (after [`Tela::local_iniciar`]). A stop on the device (Esc twice,
    /// red banner) blocks these too, which is how the assistant learns it must stop.
    pub fn local_job(&self, action: &str, args: &Value) -> (Value, String) {
        if !self.local.load(Ordering::SeqCst) {
            return (json!({"ok": false, "output": "o assistente não está ativo"}), String::new());
        }
        self.run(true, action, args)
    }

    /// The assistant finished or was stopped: hide the indicator and let remote sessions in again.
    pub fn local_fim(&self) {
        if self.local.swap(false, Ordering::SeqCst) {
            let b = self.inner.lock().unwrap().backend.clone();
            let had = self.inner.lock().unwrap().estado.take().is_some();
            if had {
                if let Some(b) = b {
                    b.parar();
                }
            }
        }
    }

    pub fn local_ativo(&self) -> bool {
        self.local.load(Ordering::SeqCst)
    }

    fn run(&self, enabled: bool, action: &str, args: &Value) -> (Value, String) {
        let fail = |m: &str| (json!({"ok": false, "output": m}), format!("Controle de tela recusado: {m}"));
        let b = self.inner.lock().unwrap().backend.clone();
        if action == "tela_parar" {
            let had = self.inner.lock().unwrap().estado.take().is_some();
            if let Some(b) = b {
                b.parar();
            }
            return (json!({"ok": true, "output": "Controle de tela encerrado neste aparelho."}), if had { "Controle de tela encerrado".into() } else { String::new() });
        }
        let Some(b) = b else { return fail("este aparelho não tem controle de tela") };
        if !enabled {
            return fail("o controle de tela está desligado neste aparelho");
        }
        if self.blocked_until.load(Ordering::SeqCst) > now_ms() {
            return fail("o dono parou o controle de tela neste aparelho");
        }
        let controlar = args.get("modo").and_then(Value::as_str) == Some("controlar");
        if action == "tela_agir" && !controlar {
            return fail("a sessão de tela é só para ver");
        }
        // Start, or switch mode (a "ver" session that the owner upgraded to "controlar").
        let need_start = {
            let g = self.inner.lock().unwrap();
            g.estado.map(|(c, _)| c != controlar).unwrap_or(true)
        };
        if need_start {
            if let Err(e) = b.iniciar(controlar) {
                return fail(&e);
            }
            self.inner.lock().unwrap().estado = Some((controlar, now_ms()));
        }
        self.inner.lock().unwrap().last = Some(Instant::now());
        match action {
            "tela_ver" => match b.ver() {
                Ok(v) => {
                    use base64::Engine;
                    (json!({"ok": true, "kind": "image", "mime": "image/jpeg", "output": base64::engine::general_purpose::STANDARD.encode(&v.jpeg),
                        "extra": v.info.to_string()}), "Viu a tela".into())
                }
                Err(e) => fail(&e),
            },
            "tela_agir" => {
                let lines: Vec<String> = args.get("lines").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
                if lines.is_empty() || lines.len() > MAX_LINES {
                    return fail(&format!("mande de 1 a {MAX_LINES} linhas"));
                }
                match b.agir(&lines) {
                    Ok(r) => (json!({"ok": true, "output": r.to_string()}), format!("Agiu na tela ({} comando{})", lines.len(), if lines.len() == 1 { "" } else { "s" })),
                    Err(e) => fail(&e),
                }
            }
            _ => fail("ação de tela desconhecida"),
        }
    }
}

// ---------------------------------------------------------------- queue backend (Android)

/// A backend answered by another thread: the app (Kotlin) takes each request with [`Fila::proximo`] and answers with
/// [`Fila::responder`]. Requests are JSON: `{"id", "op": "iniciar"|"ver"|"agir"|"parar", "controlar"?, "lines"?}`;
/// answers `{"ok", "jpeg"? (base64), "info"?, "result"?, "error"?}`.
pub struct Fila {
    q: Mutex<(VecDeque<Value>, Vec<(u64, Value)>, u64)>,
    cv: Condvar,
    user_stop: std::sync::atomic::AtomicBool,
    timeout: Duration,
}

impl Default for Fila {
    fn default() -> Self {
        Fila { q: Mutex::new((VecDeque::new(), Vec::new(), 0)), cv: Condvar::new(), user_stop: Default::default(), timeout: Duration::from_secs(25) }
    }
}

impl Fila {
    pub fn with_timeout(timeout: Duration) -> Fila {
        Fila { timeout, ..Default::default() }
    }

    fn ask(&self, mut req: Value) -> Result<Value, String> {
        let id = {
            let mut g = self.q.lock().unwrap();
            g.2 += 1;
            let id = g.2;
            req["id"] = json!(id);
            g.0.push_back(req);
            id
        };
        self.cv.notify_all();
        let end = Instant::now() + self.timeout;
        let mut g = self.q.lock().unwrap();
        loop {
            if let Some(i) = g.1.iter().position(|(k, _)| *k == id) {
                let (_, v) = g.1.remove(i);
                return if v["ok"] == json!(true) { Ok(v) } else { Err(v["error"].as_str().unwrap_or("falhou no aparelho").to_string()) };
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                g.0.retain(|r| r["id"] != json!(id));
                return Err("o app não respondeu (o serviço de acessibilidade do Kukylink está ligado?)".into());
            }
            g = self.cv.wait_timeout(g, left).unwrap().0;
        }
    }

    /// Waits up to `wait` for the next request (None when there is none).
    pub fn proximo(&self, wait: Duration) -> Option<Value> {
        let end = Instant::now() + wait;
        let mut g = self.q.lock().unwrap();
        loop {
            if let Some(r) = g.0.pop_front() {
                return Some(r);
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            g = self.cv.wait_timeout(g, left).unwrap().0;
        }
    }

    pub fn responder(&self, id: u64, v: Value) {
        self.q.lock().unwrap().1.push((id, v));
        self.cv.notify_all();
    }

    /// The person tapped the red square.
    pub fn usuario_parou(&self) {
        self.user_stop.store(true, Ordering::SeqCst);
    }
}

impl Backend for Fila {
    fn iniciar(&self, controlar: bool) -> Result<(), String> {
        self.user_stop.store(false, Ordering::SeqCst);
        self.ask(json!({"op": "iniciar", "controlar": controlar})).map(|_| ())
    }
    fn ver(&self) -> Result<View, String> {
        use base64::Engine;
        let v = self.ask(json!({"op": "ver"}))?;
        let jpeg = base64::engine::general_purpose::STANDARD.decode(v["jpeg"].as_str().unwrap_or("")).map_err(|_| "imagem inválida".to_string())?;
        if jpeg.is_empty() {
            return Err("sem imagem da tela".into());
        }
        Ok(View { jpeg, info: v["info"].clone() })
    }
    fn agir(&self, lines: &[String]) -> Result<Value, String> {
        Ok(self.ask(json!({"op": "agir", "lines": lines}))?["result"].clone())
    }
    fn parar(&self) {
        // fire and forget: the app hides the red square
        let mut g = self.q.lock().unwrap();
        g.2 += 1;
        let id = g.2;
        g.0.push_back(json!({"id": id, "op": "parar"}));
        drop(g);
        self.cv.notify_all();
    }
    fn parado_pelo_usuario(&self) -> bool {
        self.user_stop.swap(false, Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Fake {
        log: Mutex<Vec<String>>,
        stop: std::sync::atomic::AtomicBool,
    }
    impl Backend for Fake {
        fn iniciar(&self, c: bool) -> Result<(), String> {
            self.log.lock().unwrap().push(format!("iniciar {c}"));
            Ok(())
        }
        fn ver(&self) -> Result<View, String> {
            Ok(View { jpeg: vec![0xff, 0xd8, 1], info: json!({"w": 10}) })
        }
        fn agir(&self, l: &[String]) -> Result<Value, String> {
            self.log.lock().unwrap().push(format!("agir {}", l.join("|")));
            Ok(json!(["ok"]))
        }
        fn parar(&self) {
            self.log.lock().unwrap().push("parar".into());
        }
        fn parado_pelo_usuario(&self) -> bool {
            self.stop.swap(false, Ordering::SeqCst)
        }
    }

    fn setup() -> (Tela, Arc<Fake>) {
        let t = Tela::default();
        let f = Arc::new(Fake::default());
        t.set_backend(f.clone());
        (t, f)
    }

    #[test]
    fn off_on_device_refuses_everything_but_stop() {
        let (t, f) = setup();
        assert_eq!(t.job(false, "tela_ver", &json!({"modo": "controlar"})).0["ok"], json!(false));
        assert_eq!(t.job(false, "tela_agir", &json!({"modo": "controlar", "lines": ["click 1 1"]})).0["ok"], json!(false));
        assert!(f.log.lock().unwrap().is_empty());
        assert_eq!(t.job(false, "tela_parar", &json!({})).0["ok"], json!(true));
    }

    #[test]
    fn ver_session_never_acts_and_summary_hides_text() {
        let (t, f) = setup();
        let (p, s) = t.job(true, "tela_ver", &json!({"modo": "ver"}));
        assert_eq!(p["kind"], json!("image"));
        assert_eq!(s, "Viu a tela");
        assert_eq!(t.job(true, "tela_agir", &json!({"modo": "ver", "lines": ["type \"segredo\""]})).0["ok"], json!(false));
        let (p, s) = t.job(true, "tela_agir", &json!({"modo": "controlar", "lines": ["type \"segredo\""]}));
        assert_eq!(p["ok"], json!(true));
        assert!(!s.contains("segredo"));
        assert_eq!(*f.log.lock().unwrap(), vec!["iniciar false", "iniciar true", "agir type \"segredo\""]);
    }

    #[test]
    fn user_stop_blocks_and_asks_server_to_end() {
        let (t, f) = setup();
        t.job(true, "tela_ver", &json!({"modo": "controlar"}));
        f.stop.store(true, Ordering::SeqCst);
        assert!(t.tick());
        assert_eq!(t.estado(), Estado::Desligado);
        assert!(t.take_stop());
        assert!(!t.take_stop());
        assert_eq!(t.job(true, "tela_ver", &json!({"modo": "controlar"})).0["ok"], json!(false));
    }

    #[test]
    fn too_many_lines_refused() {
        let (t, _) = setup();
        let lines: Vec<String> = (0..21).map(|i| format!("wait {i}")).collect();
        assert_eq!(t.job(true, "tela_agir", &json!({"modo": "controlar", "lines": lines})).0["ok"], json!(false));
    }

    #[test]
    fn queue_backend_round_trip() {
        let f = Arc::new(Fila::with_timeout(Duration::from_secs(5)));
        let f2 = f.clone();
        let h = std::thread::spawn(move || {
            for _ in 0..2 {
                let r = f2.proximo(Duration::from_secs(5)).unwrap();
                let id = r["id"].as_u64().unwrap();
                match r["op"].as_str().unwrap() {
                    "iniciar" => f2.responder(id, json!({"ok": true})),
                    _ => f2.responder(id, json!({"ok": true, "jpeg": "/9gB", "info": {"w": 1}})),
                }
            }
        });
        f.iniciar(false).unwrap();
        let v = f.ver().unwrap();
        assert_eq!(v.jpeg, vec![0xff, 0xd8, 1]);
        h.join().unwrap();
        let slow = Fila::with_timeout(Duration::from_millis(50));
        assert!(slow.ver().is_err());
    }
}
