//! Terminal commands. Same names, flags and messages as the Node agent (`kukylink status`, `pasta`, `edicao on`...).
use serde_json::{json, Value};
use std::io::{BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::config::{home, log, read_json, read_pid, Conf, Paths, NPX};
use crate::net::{Http, NetErr};
use crate::service;
use crate::workspace::Workspace;

fn tty() -> bool {
    std::io::stdout().is_terminal() && std::env::var_os("NO_COLOR").is_none()
}
fn paint(code: &str, s: &str) -> String {
    if tty() { format!("\x1b[{code}m{s}\x1b[0m") } else { s.to_string() }
}
fn orange(s: &str) -> String { paint("38;5;208", s) }
fn green(s: &str) -> String { paint("32", s) }
fn red(s: &str) -> String { paint("31", s) }
fn bold(s: &str) -> String { paint("1", s) }
fn dim(s: &str) -> String { paint("2", s) }
fn yellow(s: &str) -> String { paint("33", s) }

struct Args {
    pos: Vec<String>,
    flags: std::collections::HashMap<String, String>,
}
fn parse_args() -> Args {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let (mut pos, mut flags) = (vec![], std::collections::HashMap::new());
    let mut i = 0;
    while i < argv.len() {
        let a = &argv[i];
        if let Some(k) = a.strip_prefix("--") {
            let (k, v) = match k.split_once('=') { Some((k, v)) => (k.to_string(), Some(v.to_string())), None => (k.to_string(), None) };
            let boolean = ["somente-leitura", "sem-comandos"].contains(&k.as_str());
            let v = v.or_else(|| if !boolean && argv.get(i + 1).is_some_and(|n| !n.starts_with("--")) { i += 1; Some(argv[i].clone()) } else { None });
            flags.insert(k, v.unwrap_or_else(|| "true".into()));
        } else {
            pos.push(a.clone());
        }
        i += 1;
    }
    Args { pos, flags }
}

pub fn main() -> i32 {
    let p = Paths::get();
    let a = parse_args();
    let c = Conf::load(&p);
    let ready = c.token().is_some() && c.str("ai_token").is_some();
    let cmd = a.pos.first().cloned().unwrap_or_else(|| if ready && a.flags.is_empty() && std::io::stdin().is_terminal() { "status".into() } else { "instalar".into() }).to_lowercase();
    let r = match cmd.as_str() {
        "run" => return crate::daemon::run(&p),
        "remote" | "setup" | "instalar" | "conectar" | "parear" => setup(&p, &a),
        "status" | "painel" | "menu" | "panel" => { println!("\n{}\n", panel(&p)); Ok(()) }
        "stop" | "parar" => {
            service::stop_background(&p);
            let mut m = serde_json::Map::new();
            m.insert("connected".into(), json!(false));
            m.insert("stopped".into(), json!(true));
            crate::config::set_state(&p, m);
            println!("  Kukylink parado. Ele volta sozinho no próximo login; para não voltar use: desinstalar");
            Ok(())
        }
        "start" | "iniciar" => {
            if c.token().is_none() {
                println!("  Ainda não pareado. Rode: {NPX}");
                return 0;
            }
            install_self(&p);
            service::start_background(&p);
            println!("{}", if wait_connected(&p, Duration::from_secs(20)) { green("  ● Conectado") } else { red("  ○ Não conectou; veja: kukylink logs") });
            Ok(())
        }
        "logs" => {
            let s = std::fs::read_to_string(&p.log).unwrap_or_default();
            let lines: Vec<&str> = s.trim().lines().collect();
            println!("{}", if lines.is_empty() { "(sem registros ainda)".into() } else { lines[lines.len().saturating_sub(40)..].join("\n") });
            Ok(())
        }
        "pasta" => pasta(&p, &a),
        "edicao" | "edição" | "comandos" => toggle(&p, &cmd, a.pos.get(1)),
        "admin" => admin(&p, a.pos.get(1)),
        "aprovacao" | "aprovação" => approval(&p, a.pos.get(1)),
        "liberar-tudo" | "liberar" | "tudo" => {
            println!("  {}", set_perm(&p, "tudo", None));
            println!("  {}", yellow("Tudo liberado. Qualquer IA da sua conta poderá ler, mudar e apagar arquivos e rodar comandos no computador inteiro, sem pedir."));
            println!("{}", dim("  Para voltar: kukylink padrao"));
            Ok(())
        }
        "padrao" | "padrão" | "restringir" => {
            println!("  {}{}", set_perm(&p, "padrao", None), dim("  edição e comandos ligados, cada comando e o admin pedem aprovação"));
            Ok(())
        }
        "controle-remoto" | "site" => match a.pos.get(1).map(|s| s.to_lowercase()).as_deref() {
            Some(v @ ("on" | "off")) => { println!("  {}", set_perm(&p, "web", Some(json!(v == "on")))); Ok(()) }
            _ => { println!("  Controle pelo site: {}  (use: site on|off)", if c.web_control() { "ligado" } else { "desligado" }); Ok(()) }
        },
        "desinstalar" | "uninstall" => {
            service::stop_background(&p);
            service::disable_autostart();
            let mut c = Conf::load(&p);
            c.0.remove("token");
            let _ = c.save(&p);
            remove_launcher(&p);
            println!("{} Sua pasta e seus arquivos continuam onde estão.\n  Remova também o computador no painel: {}/painel", green("  ✓ Kukylink removido deste computador."), c.server());
            Ok(())
        }
        "versao" | "version" | "--version" | "-v" => { println!("{}", crate::VERSION); Ok(()) }
        "atualizar" | "update" => {
            match crate::update::apply(&Http::new(), &c.server(), &p) {
                Some(v) => {
                    println!("  {} Kukylink atualizado: v{} -> v{v}", green("✓"), crate::VERSION);
                    if read_pid(&p).is_some_and(service::alive) { service::start_background(&p); }
                }
                None => println!("  {} Kukylink v{}{}", green("✓"), crate::VERSION, dim(" (nenhuma versão nova assinada disponível)")),
            }
            Ok(())
        }
        "ia" | "ai" => { println!("{}", if c.str("ai_token").is_some() { ai_help("kukylink") } else { format!("  A IA deste computador ainda não foi liberada. Rode: {NPX}") }); Ok(()) }
        "computadores" | "devices" => call_tool(&p, "list_devices", json!({})),
        "ferramentas" | "tools" => tools(&p),
        "chamar" | "call" => match a.pos.get(1) {
            None => { println!("  Use: chamar FERRAMENTA '{{\"device\":\"PC\",\"path\":\".\"}}'  (veja: ferramentas)"); Ok(()) }
            Some(name) => match a.pos.get(2).map(|s| serde_json::from_str::<Value>(s)).unwrap_or(Ok(json!({}))) {
                Ok(args) => call_tool(&p, name, args),
                Err(_) => { println!("{}", red("  JSON inválido nos argumentos")); Ok(()) }
            },
        },
        "rodar" | "exec" => {
            if a.pos.len() < 3 {
                println!("  Use: rodar NOME-DO-PC \"comando\"");
                return 0;
            }
            let mut args = json!({"device": a.pos[1], "command": a.pos[2..].join(" ")});
            if let Some(d) = a.flags.get("pasta") { args["cwd"] = json!(d); }
            call_tool(&p, "run_command", args)
        }
        "mcp" => return stdio_bridge(&p),
        _ => { help(&c); Ok(()) }
    };
    match r {
        Ok(()) => 0,
        Err(e) => {
            log(&p, &format!("erro: {e}"));
            eprintln!("{}", red(&format!("\n  Erro: {e}")));
            1
        }
    }
}

fn expand(s: &str) -> PathBuf {
    let p = if s == "~" { home() } else if let Some(r) = s.strip_prefix("~/").or_else(|| s.strip_prefix("~\\")) { home().join(r) } else { PathBuf::from(s) };
    std::path::absolute(&p).unwrap_or(p)
}

fn hostname() -> String {
    #[cfg(unix)]
    unsafe {
        let mut b = [0u8; 256];
        if libc::gethostname(b.as_mut_ptr() as *mut libc::c_char, b.len()) == 0 {
            let n = b.iter().position(|&c| c == 0).unwrap_or(b.len());
            return String::from_utf8_lossy(&b[..n]).trim_end_matches(".local").to_string();
        }
    }
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Computador".into())
}

fn os_label() -> String {
    let info: Value = serde_json::from_str(&Workspace { root: PathBuf::new(), home: PathBuf::new(), write: false, commands: false, admin_mode: "off", approval: "ask", adm: false }
        .run("system_info", &json!({})).map(|o| o.output).unwrap_or_default()).unwrap_or(json!({}));
    format!("{} {}", info["os"].as_str().unwrap_or(""), info["release"].as_str().unwrap_or("")).trim().to_string()
}

fn open_browser(url: &str) {
    if crate::config::env("NO_BROWSER").is_some() {
        return;
    }
    let (cmd, args): (&str, Vec<&str>) = if cfg!(windows) { ("cmd", vec!["/c", "start", "\"\"", url]) } else if cfg!(target_os = "macos") { ("open", vec![url]) }
        else if service::is_android() { ("termux-open-url", vec![url]) } else { ("xdg-open", vec![url]) };
    let _ = std::process::Command::new(cmd).args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
}

/// Copies this binary to ~/.kukylink/bin and puts a `kukylink` command on the PATH. Returns how to call it.
fn install_self(p: &Paths) -> String {
    let dest = p.installed();
    let _ = std::fs::create_dir_all(&p.bin_dir);
    if let Ok(me) = std::env::current_exe() {
        let same = std::fs::canonicalize(&me).ok() == std::fs::canonicalize(&dest).ok();
        // never downgrade an install that already self-updated to a newer version
        let installed_ver = std::process::Command::new(&dest).arg("versao").output().ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
        if !same && !installed_ver.as_deref().is_some_and(|v| crate::update::newer(v, crate::VERSION)) {
            let tmp = dest.with_extension("tmp");
            if std::fs::copy(&me, &tmp).is_ok() {
                #[cfg(windows)]
                { let _ = std::fs::rename(&dest, dest.with_extension("old")); }
                let _ = std::fs::rename(&tmp, &dest);
            }
        }
    }
    install_launcher(p)
}

fn install_launcher(p: &Paths) -> String {
    let dest = p.installed();
    if cfg!(windows) {
        if crate::config::env("HOME").is_none() {
            let dir = p.bin_dir.to_string_lossy().replace('\'', "''");
            let ps = format!("$p=[Environment]::GetEnvironmentVariable('Path','User'); if(-not $p){{$p=''}}; if(($p -split ';') -notcontains '{dir}'){{[Environment]::SetEnvironmentVariable('Path',($p.TrimEnd(';')+';{dir}').TrimStart(';'),'User')}}");
            let _ = std::process::Command::new("powershell").args(["-NoProfile", "-Command", &ps]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
        }
        return "kukylink".into();
    }
    if crate::config::env("HOME").is_some() {
        return dest.to_string_lossy().into_owned();
    }
    let bin = match std::env::var("PREFIX") { Ok(pre) if service::is_android() => PathBuf::from(pre).join("bin"), _ => home().join(".local/bin") };
    let link = bin.join("kukylink");
    let _ = std::fs::create_dir_all(&bin);
    let _ = std::fs::remove_file(&link);
    #[cfg(unix)]
    let _ = std::os::unix::fs::symlink(&dest, &link);
    let on_path = std::env::var("PATH").unwrap_or_default().split(':').any(|d| Path::new(d) == bin);
    if on_path { "kukylink".into() } else { link.to_string_lossy().into_owned() }
}

fn remove_launcher(p: &Paths) {
    if !cfg!(windows) && crate::config::env("HOME").is_none() {
        let link = home().join(".local/bin/kukylink");
        if std::fs::read_link(&link).ok().as_deref() == Some(p.installed().as_path()) {
            let _ = std::fs::remove_file(link);
        }
    }
    let _ = std::fs::remove_file(p.installed());
}

fn net_err(e: NetErr) -> String {
    e.to_string()
}

fn pair(http: &Http, server: &str, extra: Value) -> Result<Value, String> {
    let mut body = json!({"name": hostname(), "os": os_label()});
    if let (Value::Object(b), Value::Object(x)) = (&mut body, extra) { b.extend(x); }
    let r = http.post(&format!("{server}/api/pair/start"), &body, None, Duration::from_secs(15)).map_err(|e| match e {
        NetErr::Status(401) => "401".to_string(),
        e => format!("não foi possível falar com o servidor ({e})"),
    })?;
    let code = r["user_code"].as_str().unwrap_or("");
    let url = r["verification_uri_complete"].as_str().unwrap_or("");
    println!("\n  {}", bold("Confirme este computador na sua conta Kukylink:"));
    println!("\n      {}\n", orange(&bold(code)));
    println!("  Abrindo o navegador em {}", orange(url));
    println!("{}", dim("  (se não abrir, copie o link acima; o código vale 10 minutos)\n"));
    open_browser(url);
    let end = Instant::now() + Duration::from_secs(r["expires_in"].as_u64().unwrap_or(600));
    let interval = Duration::from_secs(r["interval"].as_u64().unwrap_or(3));
    let device_code = r["device_code"].as_str().unwrap_or("").to_string();
    let mut dots = 0;
    while Instant::now() < end {
        std::thread::sleep(interval);
        if tty() {
            dots += 1;
            print!("\r  Aguardando aprovação{:<3}", ".".repeat(dots % 4));
            let _ = std::io::stdout().flush();
        }
        match http.post(&format!("{server}/api/pair/poll"), &json!({"device_code": device_code}), None, Duration::from_secs(15)) {
            Ok(s) if s["status"] == "approved" => {
                if tty() { print!("\r{}\r", " ".repeat(30)); }
                return Ok(s);
            }
            Ok(s) if s["status"] == "denied" => return Err("pareamento recusado no site".into()),
            Err(NetErr::Status(400)) => break,
            _ => {}
        }
    }
    Err("o código expirou; rode o comando de novo".into())
}

fn wait_connected(p: &Paths, max: Duration) -> bool {
    let t0 = crate::util::now_ms();
    let end = Instant::now() + max;
    while Instant::now() < end {
        if let Some(s) = read_json(&p.state) {
            if s["updated"].as_u64().unwrap_or(0) >= t0 {
                if s["connected"] == json!(true) { return true; }
                if s.get("error").is_some_and(|e| !e.is_null()) { return false; }
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

fn setup(p: &Paths, a: &Args) -> Result<(), String> {
    #[cfg(unix)]
    if unsafe { libc::getuid() } == 0 {
        println!("{}", red("Não rode o Kukylink como root/administrador."));
        return Err("rodando como root".into());
    }
    let mut c = Conf::load(p);
    println!("\n  {}{}  ·  sua IA nos arquivos deste computador", orange(&bold("kukylink")), dim(&format!(" v{} (nativo)", crate::VERSION)));
    if let Some(s) = a.flags.get("servidor") {
        let s = s.trim_end_matches('/').to_string();
        if c.server() != s { c.0.remove("token"); }
        c.set("server", json!(s));
    }
    if let Some(d) = a.flags.get("pasta") { c.set("workspace", json!(expand(d).to_string_lossy())); }
    if c.str("workspace").is_none() {
        let shared = home().join("storage/shared");
        let d = if service::is_android() && shared.exists() { shared.join("Kukylink") } else { home().join("Kukylink") };
        c.set("workspace", json!(d.to_string_lossy()));
    }
    let ws = PathBuf::from(c.str("workspace").unwrap());
    if !ws.exists() {
        std::fs::create_dir_all(&ws).map_err(|e| e.to_string())?;
        let _ = std::fs::write(ws.join("LEIA-ME.txt"), "Esta é a pasta que a sua IA (ChatGPT/Claude) consegue acessar pelo Kukylink.\nColoque aqui os arquivos com que você quer que ela trabalhe.\n");
    }
    if a.flags.contains_key("somente-leitura") { c.set("allow_write", json!(false)); }
    if a.flags.contains_key("sem-comandos") { c.set("allow_commands", json!(false)); }
    Workspace::new(&ws, true, true)?;
    install_self(p);
    let http = Http::new();
    let server = c.server();
    if c.token().is_some() && c.str("ai_token").is_none() {
        println!("\n  {}", bold("Falta liberar a IA deste computador."));
        match pair(&http, &server, json!({"device_token": c.token()})) {
            Ok(r) => c.set("ai_token", r["ai_token"].clone()),
            Err(e) if e == "401" => { c.0.remove("token"); }
            Err(e) => return Err(e),
        }
    }
    if c.token().is_none() {
        let r = pair(&http, &server, json!({}))?;
        c.set("token", r["token"].clone());
        c.set("ai_token", r["ai_token"].clone());
        c.set("name", r["name"].clone());
        println!("  {}{}", green("✓ Computador pareado como "), bold(r["name"].as_str().unwrap_or("")));
    }
    c.save(p).map_err(|e| e.to_string())?;
    let launcher = install_launcher(p);
    let mode = service::enable_autostart(p);
    service::start_background(p);
    println!("  Iniciando em segundo plano…");
    if wait_connected(p, Duration::from_secs(20)) {
        let tail = match mode { "termux" => ". Para ligar sozinho quando o celular iniciar, instale o app Termux:Boot.", "none" => ".", _ => " e liga sozinho quando o computador iniciar." };
        println!("\n  {} O Kukylink está rodando em segundo plano{tail}", green(&bold("● Conectado!")));
    } else {
        println!("\n  {} Veja o motivo com: kukylink logs", red("○ Ainda não conectou."));
    }
    println!("\n{}", panel(p));
    if c.str("ai_token").is_some() { println!("{}", ai_help(&launcher)); }
    println!("\n  Outras IAs (Claude, ChatGPT): {}", orange(&format!("{server}/painel")));
    println!("{}", dim("  Atualiza sozinho com versões assinadas.\n"));
    Ok(())
}

fn ai_help(k: &str) -> String {
    format!("\n  {} {}:\n    {k} computadores                       lista os computadores e se estão online\n    {k} rodar NOME-DO-PC \"comando\"         roda um comando no computador\n    {k} chamar list_directory '{{\"device\":\"NOME-DO-PC\",\"path\":\".\"}}'\n    {k} ferramentas                        todas as ferramentas (ler, buscar, escrever, mover...)\n    {k} mcp                                servidor MCP local (stdio) para IAs que aceitam MCP",
        bold("Para a IA deste computador"), dim("(acesso total à conta, sem aprovação)"))
}

fn panel(p: &Paths) -> String {
    let c = Conf::load(p);
    let title = format!("{}{}", orange(&bold("kukylink")), dim(&format!(" v{} (nativo)", crate::VERSION)));
    if c.token().is_none() {
        return format!("  {title}\n  {}\n  {}", red("○ Não pareado"), dim(&format!("Rode: {NPX}")));
    }
    let st = read_json(&p.state).unwrap_or(json!({}));
    let run = read_pid(p).is_some_and(service::alive);
    let status = if !run { red("○ Parado") } else if st["connected"] == json!(true) { green("● Conectado") } else {
        format!("{}{}", red("○ Sem conexão"), st["error"].as_str().map(|e| dim(&format!(" ({e})"))).unwrap_or_default())
    };
    let on = |v: bool, y: &str, n: &str| if v { green(&format!("● {y}")) } else { dim(&format!("○ {n}")) };
    let rows = [
        format!("{status}  ·  {}", bold(c.str("name").map(str::to_string).unwrap_or_else(hostname).as_str())),
        format!("{:<11} {}", "Pasta", c.str("workspace").unwrap_or("")),
        format!("{:<11} {}", "Ao ligar", on(service::autostart_on(), "inicia sozinho", "não inicia sozinho")),
        format!("{:<11} {}", "Edição", on(c.allow_write(), "ligada", "só leitura")),
        format!("{:<11} {}", "Comandos", on(c.allow_commands(), "ligados", "desligados")),
        format!("{:<11} {}", "Aprovação", if !c.allow_commands() { dim("·") } else if c.approval() == "always" { yellow("▲ sempre permitir (sem pedir)") } else { green("● pedir no painel a cada comando") }),
        format!("{:<11} {}", "Admin", match c.admin_mode() { "always" => yellow("▲ SEMPRE (computador inteiro)"), "ask" => green("● com aprovação (30 min)"), _ => dim("○ desligado") }),
        format!("{:<11} {}", "Pelo site", if c.web_control() { green("● o site pode mudar") } else { dim("○ site não pode mudar") }),
        dim(&format!("Painel web: {}/painel", c.server())),
    ];
    format!("  {title}\n{}", rows.iter().map(|r| format!("  │ {r}")).collect::<Vec<_>>().join("\n"))
}

fn saved() -> String {
    format!("{}{}", green("✓ Salvo"), dim(" (vale em até 30 segundos)"))
}

fn set_perm(p: &Paths, key: &str, value: Option<Value>) -> String {
    let mut c = Conf::load(p);
    match key {
        "tudo" => for (k, v) in [("allow_write", json!(true)), ("allow_commands", json!(true)), ("command_approval", json!("always")), ("admin", json!("always"))] { c.set(k, v) },
        "padrao" => for (k, v) in [("allow_write", json!(true)), ("allow_commands", json!(true)), ("command_approval", json!("ask")), ("admin", json!("ask"))] { c.set(k, v) },
        "web" => c.set("web_control", value.unwrap_or(json!(true))),
        k => c.set(k, value.unwrap_or(Value::Null)),
    }
    if key != "web" { c.mark_dirty(); }
    let _ = c.save(p);
    saved()
}

fn pasta(p: &Paths, a: &Args) -> Result<(), String> {
    let Some(d) = a.pos.get(1) else {
        println!("  Pasta atual: {}\n  Para trocar: kukylink pasta /caminho/da/pasta", Conf::load(p).str("workspace").unwrap_or(""));
        return Ok(());
    };
    let dir = expand(d);
    if let Err(e) = Workspace::new(&dir, true, true) {
        println!("{}", red(&format!("  {e}")));
        return Ok(());
    }
    let mut c = Conf::load(p);
    c.set("workspace", json!(dir.to_string_lossy()));
    c.save(p).map_err(|e| e.to_string())?;
    if c.token().is_some() {
        service::start_background(p);
        wait_connected(p, Duration::from_secs(20));
    }
    println!("{}", green(&format!("  ✓ Pasta agora é {}", dir.display())));
    Ok(())
}

fn toggle(p: &Paths, cmd: &str, v: Option<&String>) -> Result<(), String> {
    let key = if cmd == "comandos" { "allow_commands" } else { "allow_write" };
    let mut c = Conf::load(p);
    let cur = if key == "allow_commands" { c.allow_commands() } else { c.allow_write() };
    let v = v.map(|s| s.to_lowercase()).unwrap_or_default();
    if !["on", "off", "sim", "nao", "não"].contains(&v.as_str()) {
        println!("  {cmd}: {}  (use: {cmd} on|off)", if cur { "ligado" } else { "desligado" });
        return Ok(());
    }
    let on = v == "on" || v == "sim";
    c.set(key, json!(on));
    c.mark_dirty();
    c.save(p).map_err(|e| e.to_string())?;
    println!("{}{}", green(&format!("  ✓ {cmd} {}", if on { "ligado" } else { "desligado" })), dim(" (vale em até 30 segundos)"));
    Ok(())
}

fn admin_label(m: &str) -> &'static str {
    match m { "off" => "desligado", "always" => "SEMPRE ligado (sem pedir aprovação)", _ => "ligado (cada sessão aprovada no painel)" }
}

fn admin(p: &Paths, v: Option<&String>) -> Result<(), String> {
    let mut c = Conf::load(p);
    let mode = match v.map(|s| s.to_lowercase()).as_deref() {
        Some("on" | "sim" | "pedir") => "ask",
        Some("off" | "nao" | "não") => "off",
        Some("sempre" | "always") => "always",
        _ => {
            println!("  Modo admin: {}\n\n  kukylink admin on       a IA pode pedir o computador inteiro; você aprova cada vez no painel (30 min, padrão)\n  kukylink admin sempre   a IA usa o computador inteiro sem pedir\n  kukylink admin off      só a pasta compartilhada\n", admin_label(c.admin_mode()));
            return Ok(());
        }
    };
    c.set("admin", json!(mode));
    c.mark_dirty();
    c.save(p).map_err(|e| e.to_string())?;
    println!("{}{}{}", green(&format!("  ✓ Modo admin {}", admin_label(mode))), dim(" (vale em até 30 segundos)"),
        if mode == "always" { format!("\n  {}", red("Atenção: qualquer IA da sua conta poderá ler, mudar e apagar arquivos e rodar comandos em todo o computador, sem pedir. Volte com: admin on")) } else { String::new() });
    Ok(())
}

fn approval(p: &Paths, v: Option<&String>) -> Result<(), String> {
    let mode = match v.map(|s| s.to_lowercase()).as_deref() {
        Some("pedir" | "on") => "ask",
        Some("sempre" | "always" | "off") => "always",
        _ => {
            println!("  Aprovação de comandos: {}\n\n  kukylink aprovacao pedir    cada comando é aprovado no painel (padrão)\n  kukylink aprovacao sempre   comandos rodam sem pedir\n",
                if Conf::load(p).approval() == "always" { "sempre permitir" } else { "pedir no painel" });
            return Ok(());
        }
    };
    println!("  {}{}", set_perm(p, "command_approval", Some(json!(mode))),
        if mode == "always" { format!("\n  {}", yellow("Comandos da IA vão rodar sem pedir. Volte com: aprovacao pedir")) } else { String::new() });
    Ok(())
}

fn mcp(p: &Paths, method: &str, params: Value) -> Result<Value, String> {
    let c = Conf::load(p);
    let t = c.str("ai_token").ok_or(format!("a IA deste computador ainda não foi liberada. Rode: {NPX}"))?;
    let body = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    let (status, text) = Http::new().post_raw(&format!("{}/mcp/avancado", c.server()), &body.to_string(), t, Duration::from_secs(200)).map_err(net_err)?;
    if status == 401 {
        return Err(format!("a chave da IA foi removida. Rode de novo: {NPX}"));
    }
    let j: Value = serde_json::from_str(&text).map_err(|_| format!("resposta inválida do servidor (HTTP {status})"))?;
    if let Some(e) = j.get("error") {
        return Err(e["message"].as_str().unwrap_or("erro do servidor").to_string());
    }
    Ok(j["result"].clone())
}

fn call_tool(p: &Paths, name: &str, args: Value) -> Result<(), String> {
    let r = mcp(p, "tools/call", json!({"name": name, "arguments": args}))?;
    for it in r["content"].as_array().cloned().unwrap_or_default() {
        match it["type"].as_str() {
            Some("text") => println!("{}", it["text"].as_str().unwrap_or("")),
            Some("image") => {
                use base64::Engine;
                let ext = match it["mimeType"].as_str() { Some("image/jpeg") => ".jpg", Some("image/gif") => ".gif", Some("image/webp") => ".webp", _ => ".png" };
                let f = p.dir.join(format!("imagem{ext}"));
                let _ = std::fs::write(&f, base64::engine::general_purpose::STANDARD.decode(it["data"].as_str().unwrap_or("")).unwrap_or_default());
                println!("[imagem salva em {}]", f.display());
            }
            _ => {}
        }
    }
    if r["isError"] == json!(true) {
        std::process::exit(1);
    }
    Ok(())
}

fn tools(p: &Paths) -> Result<(), String> {
    let r = mcp(p, "tools/list", json!({}))?;
    let lines: Vec<String> = r["tools"].as_array().cloned().unwrap_or_default().iter().map(|t| {
        let args: Vec<String> = t["inputSchema"]["properties"].as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
        format!("{}: {}\n    argumentos: {}", t["name"].as_str().unwrap_or(""), t["description"].as_str().unwrap_or(""), json!(args))
    }).collect();
    println!("{}", lines.join("\n"));
    Ok(())
}

/// Local stdio MCP server that forwards each JSON-RPC line to the account (for AIs that accept local MCP servers).
fn stdio_bridge(p: &Paths) -> i32 {
    let c = Conf::load(p);
    let Some(t) = c.str("ai_token").map(str::to_string) else {
        eprintln!("kukylink: IA não liberada. Rode: {NPX}");
        return 1;
    };
    let (http, url) = (Http::new(), format!("{}/mcp/avancado", c.server()));
    let stdout = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue; }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let id = msg.get("id").cloned();
        let reply = match http.post_raw(&url, &line, &t, Duration::from_secs(200)) {
            Ok((_, text)) => text.trim().to_string(),
            Err(e) => json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": format!("Kukylink: {e}")}}).to_string(),
        };
        if id.is_some() && !reply.is_empty() {
            let mut o = stdout.lock();
            let _ = writeln!(o, "{reply}");
            let _ = o.flush();
        }
    }
    0
}

fn help(c: &Conf) {
    let row = |a: &str, b: &str| println!("  {} {b}", orange(&format!("{a:<24}")));
    println!("\n  {} {}  ·  use: kukylink <comando>\n", orange(&bold("kukylink")), dim(&format!("v{} (nativo)", crate::VERSION)));
    println!("{}", bold("  Básico"));
    for (a, b) in [("(nada)", "mostra o estado (ou instala e pareia, na primeira vez)"), ("instalar", "pareia de novo / repara a instalação"), ("status", "mostra se está conectado"),
        ("stop | start", "para / inicia"), ("logs", "últimos registros"), ("pasta DIR", "troca a pasta da IA"), ("atualizar", "instala a versão mais nova agora"), ("desinstalar", "remove deste computador")] { row(a, b); }
    println!("{}", bold("\n  Permissões"));
    for (a, b) in [("edicao on|off", "deixa a IA criar e mudar arquivos"), ("comandos on|off", "deixa a IA rodar comandos"), ("aprovacao pedir|sempre", "pedir cada comando no painel, ou sempre permitir"),
        ("admin on|sempre|off", "computador inteiro: com aprovação, sempre, ou nunca"), ("liberar-tudo", "sempre permitir tudo (sem pedir)"), ("padrao", "volta ao padrão seguro"), ("site on|off", "deixa ou não o site mudar estas permissões")] { row(a, b); }
    println!("{}", bold("\n  IA deste computador"));
    for (a, b) in [("computadores", "lista os computadores da conta"), ("rodar PC \"comando\"", "roda um comando em outro computador"), ("ferramentas | chamar", "todas as ferramentas do Kukylink"), ("mcp", "servidor MCP local (stdio)")] { row(a, b); }
    println!("{}", dim("\n  Opções da instalação: --pasta DIR  --somente-leitura  --sem-comandos  --servidor URL"));
    println!("  {} {}/guia\n", dim("Primeira vez? Guia simples:"), c.server());
}
