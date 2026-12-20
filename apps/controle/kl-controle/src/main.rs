//! `kukylink-controle`: MCP server on stdin/stdout for screen control.
//!
//! ```text
//! kukylink-controle [--modo dry-run|guide|background|drive] [--app NOME] [--consentimento] [--fake]
//! ```
//! Dry-run is the default (plans, never touches). Background acts only inside `--app`. Drive moves the real
//! pointer and keyboard and needs `--consentimento`, which the Kukylink agent passes only after the owner approved
//! screen control. Esc twice stops everything.

use std::io::{BufRead, Write};

use openskydive_client_core::backend::Backends;
use openskydive_client_core::privacy::CaptureScope;
use openskydive_client_core::protocol::Mode;
use openskydive_client_core::session::UserMonitor;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |f: &str| args.iter().any(|a| a == f);
    let value = |f: &str| args.iter().position(|a| a == f).and_then(|i| args.get(i + 1)).cloned();
    let mode = match value("--modo").map(|m| Mode::parse(&m)) {
        None => Mode::DryRun,
        Some(Some(m)) => m,
        Some(None) => fail("modo: dry-run, guide, background ou drive"),
    };
    let (backends, scope, monitor) = if flag("--fake") {
        let (b, _) = openskydive_client_core::fakes::backends(None);
        (b, CaptureScope::FullScreen { display: 1 }, None)
    } else {
        real(mode, value("--app").as_deref()).unwrap_or_else(|e| fail(&e))
    };
    eprintln!("kukylink-controle: modo {} · Esc duas vezes para parar", mode.as_str());
    let mut c = kl_controle::Controle::start(concat!("kukylink-controle/", env!("CARGO_PKG_VERSION")), backends, mode, scope, flag("--consentimento"), monitor)
        .unwrap_or_else(|e| fail(&e));
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(req) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if let Some(resp) = kl_controle::handle(&mut c, &req) {
            if writeln!(out, "{resp}").and_then(|()| out.flush()).is_err() {
                break;
            }
        }
    }
    c.stop();
}

fn fail(msg: &str) -> ! {
    eprintln!("kukylink-controle: {msg}");
    std::process::exit(2)
}

#[cfg(windows)]
fn real(mode: Mode, app: Option<&str>) -> Result<(Backends, CaptureScope, Option<UserMonitor>), String> {
    use openskydive_windows::win;
    win::init()?;
    let target = app.map(win::find_target).transpose()?;
    let backends = win::backends(target)?;
    let monitor = win::monitor::Monitor::start()?;
    let scope = match (target, app) {
        (Some(binding), Some(name)) => CaptureScope::Private { display: 1, binding, name: name.into() },
        _ => CaptureScope::FullScreen { display: 1 },
    };
    if mode == Mode::Background && target.is_none() {
        return Err("background precisa de --app".into());
    }
    Ok((backends, scope, Some(Box::new(move || monitor.drain()))))
}

#[cfg(all(target_os = "linux", feature = "linux"))]
fn real(mode: Mode, app: Option<&str>) -> Result<(Backends, CaptureScope, Option<UserMonitor>), String> {
    let r = openskydive_linux::real_backends(mode, app)?;
    let scope = match (r.target, app) {
        (Some(binding), Some(name)) => CaptureScope::Private { display: 1, binding, name: name.into() },
        _ => CaptureScope::FullScreen { display: 1 },
    };
    let monitor = r.monitor.map(openskydive_linux::user_monitor);
    Ok((r.backends, scope, monitor))
}

#[cfg(not(any(windows, all(target_os = "linux", feature = "linux"))))]
fn real(_: Mode, _: Option<&str>) -> Result<(Backends, CaptureScope, Option<UserMonitor>), String> {
    Err("controle real só no Windows e no Linux por enquanto; use --fake".into())
}
