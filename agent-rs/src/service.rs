//! Running in the background and starting with the computer. Same unit/plist/startup names as the Node agent, so
//! installing one replaces the other cleanly (and reinstalling the Node agent with npx is the rollback).
use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use crate::config::{env, home, log, read_pid, Paths};
#[cfg(unix)]
use crate::config::set_state;

pub fn no_service() -> bool {
    env("NO_SERVICE").is_some()
}
pub fn is_android() -> bool {
    cfg!(target_os = "android") || std::env::var_os("TERMUX_VERSION").is_some()
}

fn unit_path() -> PathBuf {
    home().join(".config/systemd/user/kukylink.service")
}
fn plist_path() -> PathBuf {
    home().join("Library/LaunchAgents/solutions.kuky.kukylink.plist")
}
fn startup_vbs() -> PathBuf {
    let appdata = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| home().join("AppData/Roaming"));
    appdata.join("Microsoft/Windows/Start Menu/Programs/Startup/Kukylink.vbs")
}
fn termux_boot() -> PathBuf {
    home().join(".termux/boot/kukylink")
}

fn quiet(cmd: &str, args: &[&str]) -> bool {
    Command::new(cmd).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
}

fn has_systemd() -> bool {
    cfg!(target_os = "linux") && !is_android() && std::path::Path::new("/run/systemd/system").exists() && quiet("systemctl", &["--user", "show-environment"])
}

pub fn alive(pid: u32) -> bool {
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as i32, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string())).unwrap_or(false)
    }
}

fn kill(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as i32, libc::SIGTERM);
    }
    #[cfg(windows)]
    {
        quiet("taskkill", &["/PID", &pid.to_string(), "/F"]);
    }
}

/// SIGTERM/SIGINT end the daemon cleanly: state says "stopped" and the pid file goes away.
/// The signals are blocked in every thread and received by one thread with sigwait (no work inside a signal handler).
pub fn on_terminate(p: &Paths) {
    #[cfg(unix)]
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGINT);
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        let (state, pid) = (p.state.clone(), p.pid.clone());
        let paths = Paths::get();
        std::thread::spawn(move || {
            let mut sig = 0;
            libc::sigwait(&set, &mut sig);
            let mut m = serde_json::Map::new();
            m.insert("connected".into(), false.into());
            m.insert("stopped".into(), true.into());
            set_state(&Paths { state, ..paths }, m);
            if fs::read_to_string(&pid).ok().and_then(|s| s.trim().parse::<u32>().ok()) == Some(std::process::id()) {
                let _ = fs::remove_file(&pid);
            }
            std::process::exit(0);
        });
    }
    #[cfg(not(unix))]
    let _ = p;
}

/// Registers autostart. Returns 'systemd' | 'launchd' | 'windows' | 'termux' | 'none'.
pub fn enable_autostart(p: &Paths) -> &'static str {
    if no_service() {
        return "none";
    }
    let exe = p.installed();
    let exe_s = exe.to_string_lossy();
    if cfg!(windows) {
        let f = startup_vbs();
        let _ = fs::create_dir_all(f.parent().unwrap());
        let _ = fs::write(&f, format!("CreateObject(\"WScript.Shell\").Run \"\"\"{exe_s}\"\" run\", 0, False\r\n"));
        return "windows";
    }
    if cfg!(target_os = "macos") {
        let f = plist_path();
        let _ = fs::create_dir_all(f.parent().unwrap());
        let log = p.log.to_string_lossy();
        let _ = fs::write(&f, format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>solutions.kuky.kukylink</string>
<key>ProgramArguments</key><array><string>{exe_s}</string><string>run</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>{log}</string><key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
"#));
        return "launchd";
    }
    if is_android() {
        let _ = Command::new("termux-wake-lock").stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        let f = termux_boot();
        let _ = fs::create_dir_all(f.parent().unwrap());
        let _ = fs::write(&f, format!("#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\nexec \"{exe_s}\" run\n"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&f, fs::Permissions::from_mode(0o755));
        }
        return "termux";
    }
    if has_systemd() {
        let f = unit_path();
        let _ = fs::create_dir_all(f.parent().unwrap());
        let envline = env("HOME").map(|_| format!("Environment=\"KUKYLINK_HOME={}\"\n", p.dir.display())).unwrap_or_default();
        // Nice/IOSchedulingClass: the agent never competes with what the person is doing on the computer.
        let _ = fs::write(&f, format!("[Unit]\nDescription=Kukylink (IA no seu computador)\nAfter=network-online.target\n\n[Service]\n{envline}ExecStart=\"{exe_s}\" run\nRestart=on-failure\nRestartSec=10\nNice=10\nIOSchedulingClass=idle\n\n[Install]\nWantedBy=default.target\n"));
        quiet("systemctl", &["--user", "daemon-reload"]);
        quiet("systemctl", &["--user", "enable", "kukylink.service"]);
        return "systemd";
    }
    "none"
}

pub fn disable_autostart() {
    if cfg!(windows) {
        let _ = fs::remove_file(startup_vbs());
    }
    if is_android() {
        let _ = fs::remove_file(termux_boot());
        quiet("termux-wake-unlock", &[]);
    }
    if cfg!(target_os = "macos") && plist_path().exists() {
        quiet("launchctl", &["unload", "-w", &plist_path().to_string_lossy()]);
        let _ = fs::remove_file(plist_path());
    }
    if cfg!(target_os = "linux") && unit_path().exists() {
        quiet("systemctl", &["--user", "disable", "--now", "kukylink.service"]);
        let _ = fs::remove_file(unit_path());
        quiet("systemctl", &["--user", "daemon-reload"]);
    }
}

pub fn autostart_on() -> bool {
    if no_service() {
        return false;
    }
    if cfg!(windows) { startup_vbs().exists() } else if is_android() { termux_boot().exists() } else if cfg!(target_os = "macos") { plist_path().exists() } else { unit_path().exists() }
}

/// systemd or launchd owns the daemon (they restart it after an update).
pub fn managed() -> bool {
    !no_service() && ((cfg!(target_os = "macos") && plist_path().exists()) || (cfg!(target_os = "linux") && !is_android() && unit_path().exists()))
}

fn spawn_detached(p: &Paths) {
    let mut c = Command::new(p.installed());
    c.arg("run").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0000_0008 | 0x0800_0000); // DETACHED_PROCESS | CREATE_NO_WINDOW
    }
    let _ = c.spawn();
}

pub fn stop_background(p: &Paths) {
    if managed() {
        if cfg!(target_os = "macos") {
            quiet("launchctl", &["unload", &plist_path().to_string_lossy()]);
        } else {
            quiet("systemctl", &["--user", "stop", "kukylink.service"]);
        }
    }
    if let Some(pid) = read_pid(p) {
        if pid != std::process::id() && alive(pid) {
            kill(pid);
            for _ in 0..30 {
                if !alive(pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    }
    let _ = fs::remove_file(&p.pid);
}

pub fn start_background(p: &Paths) {
    stop_background(p);
    if !no_service() && cfg!(target_os = "macos") && plist_path().exists() {
        quiet("launchctl", &["load", "-w", &plist_path().to_string_lossy()]);
        return;
    }
    if !no_service() && cfg!(target_os = "linux") && !is_android() && unit_path().exists() {
        quiet("systemctl", &["--user", "restart", "kukylink.service"]);
        return;
    }
    spawn_detached(p);
}

/// After a self-update: under systemd/launchd exit with 75 so they start the new binary; otherwise start it ourselves.
pub fn restart_after_update(p: &Paths) -> ! {
    if managed() {
        std::process::exit(75);
    }
    spawn_detached(p);
    log(p, "reiniciado com a nova versão");
    std::process::exit(0);
}
