//! Kukylink installer for Windows, per user (no administrator, no UAC prompt):
//! - copies the app to %LOCALAPPDATA%\Kukylink\kukylink.exe and itself as uninstall.exe
//! - Start Menu shortcut, start with Windows (HKCU Run), entry in "Apps instalados" (HKCU Uninstall)
//! - `kukylink-setup.exe /desinstalar` (or "Desinstalar" in Windows Settings) removes all of it; the user's data and the
//!   AI trash stay.
//! Unsigned for now: Windows SmartScreen shows "O Windows protegeu o computador" until the file gains reputation or is
//! signed (see docs/apps/BUILD.md).
#![cfg_attr(windows, windows_subsystem = "windows")]

const PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.bin"));
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(not(windows))]
fn main() {
    eprintln!("Este instalador é para Windows. Conteúdo: kukylink.exe ({} bytes), versão {VERSION}.", PAYLOAD.len());
}

#[cfg(windows)]
fn main() {
    let uninstall = std::env::args().any(|a| a.eq_ignore_ascii_case("/desinstalar") || a == "--desinstalar");
    let r = if uninstall { win::uninstall() } else { win::install() };
    if let Err(e) = r {
        win::message(&format!("Não foi possível concluir.\n\n{e}"), win::MB_ICONERROR);
    }
}

#[cfg(windows)]
mod win {
    use super::{PAYLOAD, VERSION};
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::Command;

    pub const MB_ICONERROR: u32 = 0x10;
    const MB_ICONINFO: u32 = 0x40;
    const MB_YESNO: u32 = 0x04;
    const IDYES: i32 = 6;
    const NO_WINDOW: u32 = 0x0800_0000;
    const RUN: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    const UNINST: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Kukylink";

    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(hwnd: *mut core::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn message(text: &str, kind: u32) -> i32 {
        unsafe { MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide("Kukylink").as_ptr(), kind) }
    }

    fn dir() -> PathBuf {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").expect("LOCALAPPDATA")).join("Kukylink")
    }

    fn shortcut() -> PathBuf {
        PathBuf::from(std::env::var_os("APPDATA").expect("APPDATA")).join(r"Microsoft\Windows\Start Menu\Programs\Kukylink.lnk")
    }

    fn run(cmd: &str, args: &[&str]) -> Result<(), String> {
        let st = Command::new(cmd).args(args).creation_flags(NO_WINDOW).status().map_err(|e| format!("{cmd}: {e}"))?;
        if st.success() { Ok(()) } else { Err(format!("{cmd} falhou ({st})")) }
    }

    fn reg_set(key: &str, name: &str, kind: &str, value: &str) -> Result<(), String> {
        run("reg", &["add", key, "/v", name, "/t", kind, "/d", value, "/f"])
    }

    pub fn install() -> Result<(), String> {
        if PAYLOAD.is_empty() {
            return Err("instalador sem o aplicativo (build sem KL_PAYLOAD)".into());
        }
        if message(&format!("Instalar o Kukylink {VERSION} neste computador?\n\nFica só na sua conta do Windows (não precisa de administrador), \
            aparece no menu Iniciar e abre quando o Windows iniciar."), MB_YESNO | MB_ICONINFO) != IDYES {
            return Ok(());
        }
        let d = dir();
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        let exe = d.join("kukylink.exe");
        // A running copy keeps the file locked: ask the owner to close it (taskkill would lose an approval in progress).
        std::fs::write(&exe, PAYLOAD).map_err(|e| format!("feche o Kukylink e tente de novo ({e})"))?;
        let me = std::env::current_exe().map_err(|e| e.to_string())?;
        let un = d.join("uninstall.exe");
        if me != un {
            std::fs::copy(&me, &un).map_err(|e| e.to_string())?;
        }
        let exe_s = exe.to_string_lossy().to_string();
        let lnk = shortcut();
        let ps = format!("$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{}');$s.TargetPath='{}';$s.WorkingDirectory='{}';$s.Description='Kukylink';$s.Save()",
            lnk.to_string_lossy().replace('\'', "''"), exe_s.replace('\'', "''"), d.to_string_lossy().replace('\'', "''"));
        run("powershell", &["-NoProfile", "-NonInteractive", "-Command", &ps])?;
        reg_set(RUN, "Kukylink", "REG_SZ", &format!("\"{exe_s}\""))?;
        reg_set(UNINST, "DisplayName", "REG_SZ", "Kukylink")?;
        reg_set(UNINST, "DisplayVersion", "REG_SZ", VERSION)?;
        reg_set(UNINST, "Publisher", "REG_SZ", "Kuky Solutions")?;
        reg_set(UNINST, "DisplayIcon", "REG_SZ", &exe_s)?;
        reg_set(UNINST, "InstallLocation", "REG_SZ", &d.to_string_lossy())?;
        reg_set(UNINST, "UninstallString", "REG_SZ", &format!("\"{}\" /desinstalar", un.to_string_lossy()))?;
        reg_set(UNINST, "NoModify", "REG_DWORD", "1")?;
        reg_set(UNINST, "NoRepair", "REG_DWORD", "1")?;
        reg_set(UNINST, "EstimatedSize", "REG_DWORD", &(PAYLOAD.len() / 1024).to_string())?;
        let _ = Command::new(&exe).spawn();
        message("Kukylink instalado. Ele já abriu e está no menu Iniciar.", MB_ICONINFO);
        Ok(())
    }

    pub fn uninstall() -> Result<(), String> {
        if message("Desinstalar o Kukylink?\n\nSeus arquivos e a lixeira da IA continuam onde estão.", MB_YESNO | MB_ICONINFO) != IDYES {
            return Ok(());
        }
        let _ = run("taskkill", &["/IM", "kukylink.exe", "/F"]);
        let _ = run("reg", &["delete", RUN, "/v", "Kukylink", "/f"]);
        let _ = run("reg", &["delete", UNINST, "/f"]);
        let _ = std::fs::remove_file(shortcut());
        let d = dir();
        let _ = std::fs::remove_file(d.join("kukylink.exe"));
        // This program is d\uninstall.exe: a detached shell removes the folder once it exits.
        let _ = Command::new("cmd").args(["/C", &format!("ping -n 3 127.0.0.1 >nul & rmdir /s /q \"{}\"", d.to_string_lossy())])
            .creation_flags(NO_WINDOW).spawn();
        message("Kukylink desinstalado.", MB_ICONINFO);
        Ok(())
    }
}
