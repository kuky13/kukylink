//! Screen control on Windows: the Open Skydive engine (apps/controle) behind kl-core's screen backend.
//! One worker thread owns the engine (COM and the input hooks live on it). The UI shows an always-on-top notice while
//! a session runs, with a Parar button; Esc twice also stops (the engine's own kill switch).
use kl_core::tela::{Backend, View};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

enum Cmd {
    Iniciar(bool, Sender<Result<(), String>>),
    Ver(Sender<Result<View, String>>),
    Agir(Vec<String>, Sender<Result<Value, String>>),
    Parar,
}

/// Called with Some(controlar) when a session starts and None when it ends (UI thread shows or hides the notice).
pub type OnEstado = Arc<dyn Fn(Option<bool>) + Send + Sync>;

pub struct WinTela {
    tx: Mutex<Sender<Cmd>>,
    user_stop: Arc<AtomicBool>,
}

const WAIT: Duration = Duration::from_secs(20);

impl WinTela {
    pub fn new(on_estado: OnEstado) -> WinTela {
        let (tx, rx) = channel();
        let user_stop = Arc::new(AtomicBool::new(false));
        let us = user_stop.clone();
        std::thread::Builder::new().name("kl-tela-win".into()).spawn(move || worker(rx, us, on_estado)).ok();
        WinTela { tx: Mutex::new(tx), user_stop }
    }

    fn send<T>(&self, make: impl FnOnce(Sender<T>) -> Cmd) -> Result<T, String> {
        let (tx, rx) = channel();
        self.tx.lock().unwrap().send(make(tx)).map_err(|_| "controle de tela indisponível".to_string())?;
        rx.recv_timeout(WAIT).map_err(|_| "a tela não respondeu a tempo".to_string())
    }
}

impl Backend for WinTela {
    fn iniciar(&self, controlar: bool) -> Result<(), String> {
        self.user_stop.store(false, Ordering::SeqCst);
        self.send(|t| Cmd::Iniciar(controlar, t))?
    }
    fn ver(&self) -> Result<View, String> {
        self.send(Cmd::Ver)?
    }
    fn agir(&self, lines: &[String]) -> Result<Value, String> {
        let l = lines.to_vec();
        self.send(|t| Cmd::Agir(l, t))?
    }
    fn parar(&self) {
        let _ = self.tx.lock().unwrap().send(Cmd::Parar);
    }
    fn parado_pelo_usuario(&self) -> bool {
        self.user_stop.swap(false, Ordering::SeqCst)
    }
}

/// `type "..."` lines (and `press` with a letter while a field is focused is fine: only typing text is refused).
fn types_text(line: &str) -> bool {
    line.trim_start().to_ascii_lowercase().starts_with("type ")
}

#[cfg(windows)]
fn worker(rx: Receiver<Cmd>, user_stop: Arc<AtomicBool>, on_estado: OnEstado) {
    use openskydive_client_core::privacy::CaptureScope;
    use openskydive_client_core::protocol::Mode;
    use openskydive_windows::win;

    let ready = win::init();
    let mut c: Option<kl_controle::Controle> = None;
    let name = concat!("kukylink-app/", env!("CARGO_PKG_VERSION"));
    loop {
        let cmd = match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(cmd) => cmd,
            Err(RecvTimeoutError::Timeout) => {
                // Esc twice or the person taking the mouse back: stop at once, tell kl-core.
                if let Some(ctl) = c.as_mut() {
                    if ctl.parado() {
                        ctl.stop();
                        c = None;
                        user_stop.store(true, Ordering::SeqCst);
                        on_estado(None);
                    }
                }
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        };
        match cmd {
            Cmd::Iniciar(controlar, reply) => {
                if let Err(e) = &ready {
                    let _ = reply.send(Err(format!("Windows: {e}")));
                    continue;
                }
                if let Some(mut old) = c.take() {
                    old.stop();
                }
                let started = (|| {
                    let backends = win::backends(None)?;
                    let monitor = win::monitor::Monitor::start()?;
                    let mode = if controlar { Mode::Drive } else { Mode::DryRun };
                    // drive consent: the owner approved a "controlar" session in the dashboard; the server and kl-core checked it
                    kl_controle::Controle::start(name, backends, mode, CaptureScope::FullScreen { display: 1 }, controlar, Some(Box::new(move || monitor.drain())))
                })();
                match started {
                    Ok(ctl) => {
                        c = Some(ctl);
                        on_estado(Some(controlar));
                        let _ = reply.send(Ok(()));
                    }
                    Err(e) => {
                        let _ = reply.send(Err(e));
                    }
                }
            }
            Cmd::Ver(reply) => {
                let r = match c.as_mut() {
                    Some(ctl) => ctl.view().map(|v| View { jpeg: v.jpeg, info: json!({"frame_seq": v.seq, "frame": v.meta, "controles": v.elements}) }),
                    None => Err("sessão de tela não iniciada".into()),
                };
                let _ = reply.send(r);
            }
            Cmd::Agir(lines, reply) => {
                let r = match c.as_mut() {
                    None => Err("sessão de tela não iniciada".into()),
                    Some(_) if lines.iter().any(|l| types_text(l)) && win::ax::focused_is_password() => {
                        Err("o campo selecionado é de senha: o Kukylink não digita senhas. Peça para a pessoa digitar.".into())
                    }
                    Some(ctl) => ctl.act(&lines),
                };
                if let Err(e) = &r {
                    if e.starts_with("stopped") {
                        if let Some(mut ctl) = c.take() {
                            ctl.stop();
                        }
                        user_stop.store(true, Ordering::SeqCst);
                        on_estado(None);
                    }
                }
                let _ = reply.send(r);
            }
            Cmd::Parar => {
                if let Some(mut ctl) = c.take() {
                    ctl.stop();
                    on_estado(None);
                }
            }
        }
    }
}

#[cfg(not(windows))]
fn worker(rx: Receiver<Cmd>, _user_stop: Arc<AtomicBool>, _on_estado: OnEstado) {
    while let Ok(cmd) = rx.recv() {
        match cmd {
            Cmd::Iniciar(_, r) => drop(r.send(Err("controle de tela só no Windows por enquanto".into()))),
            Cmd::Ver(r) => drop(r.send(Err("controle de tela só no Windows por enquanto".into()))),
            Cmd::Agir(_, r) => drop(r.send(Err("controle de tela só no Windows por enquanto".into()))),
            Cmd::Parar => {}
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn detects_typing_lines() {
        assert!(super::types_text("type \"oi\""));
        assert!(super::types_text("  TYPE \"x\""));
        assert!(!super::types_text("press enter"));
        assert!(!super::types_text("click 1 2"));
    }
}
