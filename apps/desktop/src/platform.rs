use super::*;

static EASYDEX: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/easydex.exe"));

pub(super) fn setup(ui: &Rc<Ui>) {
    ui.w.set_windows(cfg!(windows));
    if !cfg!(windows) {
        return;
    }
    let dir = data_dir().join("updates");
    // A prior installer can still be running during its first launch.
    let previous = dir.join(format!("kukylink-setup-{}.exe", kl_core::VERSION));
    std::thread::spawn(move || {
        for _ in 0..30 {
            if !previous.exists() || std::fs::remove_file(&previous).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
    ui.w.set_admin(is_admin());
    ui.w.set_has_easydex(!EASYDEX.is_empty());
    let u = ui.clone();
    ui.w.on_easydex(move || {
        // Written next to the app's data once per version, then started as its own program.
        let dir = data_dir().join("easydex");
        let exe = dir.join(format!("EasyDex-{}.exe", kl_core::VERSION));
        let fresh = std::fs::metadata(&exe).is_ok_and(|m| m.len() == EASYDEX.len() as u64);
        if !fresh {
            let tmp = dir.join("EasyDex.tmp");
            if std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&tmp, EASYDEX)).and_then(|()| std::fs::rename(&tmp, &exe)).is_err() {
                return u.toast("Não foi possível preparar o EasyDex");
            }
        }
        if std::process::Command::new(&exe).current_dir(&dir).spawn().is_err() {
            u.toast("Não foi possível abrir o EasyDex");
        }
    });
    let u = ui.clone();
    ui.w.on_restart_admin(move || {
        // PowerShell's RunAs shows the Windows confirmation (UAC); this copy closes once the elevated one starts.
        let Ok(exe) = std::env::current_exe() else { return u.toast("Não foi possível achar o app") };
        let Some(root) = std::env::var_os("SystemRoot") else { return u.toast("Não foi possível pedir permissão") };
        let ps = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let quoted = exe.display().to_string().replace('\'', "''");
        let mut process = std::process::Command::new(ps);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            process.creation_flags(0x0800_0000);
        }
        match process.args(["-NoProfile", "-Command", &format!("try {{ Start-Process -FilePath '{quoted}' -Verb RunAs -ErrorAction Stop; exit 0 }} catch {{ exit 1 }}")]).status() {
            Ok(s) if s.success() => { let _ = slint::quit_event_loop(); }
            _ => u.toast("Permissão de administrador não concedida"),
        }
    });
    let u = ui.clone();
    ui.w.on_terminal(move || {
        let folder = u.st.borrow().dir.clone();
        if let Some(root) = std::env::var_os("SystemRoot") {
            let cmd = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
            let mut process = std::process::Command::new(cmd);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                process.creation_flags(0x10);
            }
            if process
                .arg("-NoProfile")
                .current_dir(folder)
                .spawn()
                .is_ok()
            {
                return;
            }
        }
        u.toast("Não foi possível abrir o PowerShell");
    });
    let weak = ui.w.as_weak();
    ui.w.on_update_app(move||{
        let Some(w)=weak.upgrade() else {return};
        if w.get_checking(){return}
        w.set_checking(true);
        let expected=w.get_available().to_string();
        w.set_notice(if expected.is_empty() {"Consultando versões…"}else{"Baixando e verificando assinatura…"}.into());
        let weak=weak.clone();
        let dir=dir.clone();
        std::thread::spawn(move||{
            let result=kl_core::releases::check(&dir,&expected);
            let _=weak.upgrade_in_event_loop(move|w|{
                w.set_checking(false);
                w.set_available("".into());
                match result {
                    Err(e)=>w.set_notice(e.into()),
                    Ok(v) if v["available"]==true=>{
                        let version=v["version"].as_str().unwrap_or_default();
                        w.set_available(version.into());
                        w.set_notice(format!("Versão {version}. Ao instalar, o app fecha e abre o instalador por usuário.").into());
                    }
                    Ok(v) if v["path"].is_string()=>{
                        let file=dir.join(format!("kukylink-setup-{expected}.exe"));
                        if std::process::Command::new(file).spawn().is_ok(){
                            let _=slint::quit_event_loop();
                        }else{w.set_notice("Não foi possível iniciar o instalador.".into())}
                    }
                    _=>w.set_notice("Você usa a versão mais recente.".into())
                }
            });
        });
    });
}

/// True when the process runs elevated (High integrity level, SID S-1-16-12288).
fn is_admin() -> bool {
    let mut process = std::process::Command::new("whoami");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x0800_0000);
    }
    process.arg("/groups").output().map(|o| String::from_utf8_lossy(&o.stdout).contains("S-1-16-12288")).unwrap_or(false)
}
