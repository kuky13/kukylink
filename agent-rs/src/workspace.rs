//! The shared folder and every tool the AI can call on it. Messages match the Node agent word for word.
use base64::Engine;
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Component, Path, PathBuf};

use crate::config::home;
use crate::policy::{is_secret, skip_dir, TRASH};
use crate::util::{compact_stamp, cut_utf8, fold, head_chars, human, iso, now_ms, stamp, system_ms, tail_chars};

pub const TEXT_LIMIT: usize = 256 * 1024;
pub const IMAGE_LIMIT: u64 = 4 * 1024 * 1024;
const LIST_MAX: usize = 1000;
const SEARCH_MAX: usize = 500;
const GREP_MAX: usize = 300;
const GREP_FILE_MAX: u64 = 5_000_000;

/// What a tool returns: text, or an image (base64).
pub struct Out {
    pub output: String,
    pub kind: Option<&'static str>,
    pub mime: Option<&'static str>,
}
impl From<String> for Out {
    fn from(output: String) -> Out {
        Out { output, kind: None, mime: None }
    }
}
pub type R = Result<Out, String>;

fn err<T>(e: impl std::fmt::Display) -> Result<T, String> {
    Err(e.to_string())
}
fn io<T>(r: std::io::Result<T>) -> Result<T, String> {
    r.map_err(|e| io_msg(&e))
}
/// Node-like wording of an I/O error ("ENOENT: no such file or directory" style is not needed; keep it short and clear).
pub fn io_msg(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::PermissionDenied => format!("operation not permitted ({e})"),
        _ => e.to_string(),
    }
}

fn image_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        _ => return None,
    })
}

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default()
}

/// Removes "." and ".." without touching the disk (Node's path.resolve does this before any symlink is followed).
fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                if !out.pop() {
                    out.push(c);
                }
            }
            Component::CurDir => {}
            c => out.push(c),
        }
    }
    out
}

/// canonicalize without the Windows "\\?\" prefix.
pub fn real(p: &Path) -> std::io::Result<PathBuf> {
    let r = fs::canonicalize(p)?;
    #[cfg(windows)]
    {
        let s = r.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            if !rest.starts_with("UNC\\") {
                return Ok(PathBuf::from(rest));
            }
        }
    }
    Ok(r)
}

fn slashes(p: &Path) -> String {
    let s = p.to_string_lossy();
    if cfg!(windows) { s.replace('\\', "/") } else { s.into_owned() }
}

#[derive(Clone)]
pub struct Workspace {
    pub root: PathBuf,
    pub home: PathBuf,
    pub write: bool,
    pub commands: bool,
    pub admin_mode: &'static str,
    pub approval: &'static str,
    /// This job runs in admin mode: the whole computer, not only the shared folder.
    pub adm: bool,
}

impl Workspace {
    pub fn new(root: &Path, write: bool, commands: bool) -> Result<Workspace, String> {
        let root = real(root).map_err(|_| "a pasta não existe".to_string())?;
        if !root.is_dir() {
            return err("a pasta não existe");
        }
        let home = real(&home()).unwrap_or_else(|_| home());
        if root.parent().is_none() || root == home {
            return err("escolha uma pasta específica, não a pasta pessoal inteira nem a raiz do disco");
        }
        Ok(Workspace { root, home, write, commands, admin_mode: "ask", approval: "ask", adm: false })
    }

    pub fn as_admin(&self) -> Workspace {
        Workspace { adm: true, ..self.clone() }
    }

    pub fn inside(&self, real: &Path) -> bool {
        real.starts_with(&self.root)
    }

    pub fn rel(&self, real: &Path) -> String {
        match real.strip_prefix(&self.root) {
            Ok(r) if r.as_os_str().is_empty() => ".".into(),
            Ok(r) => slashes(r),
            Err(_) => slashes(real),
        }
    }

    /// Resolves a path given by the AI, following symlinks, and guarantees it stays in the shared folder
    /// (unless this is an admin job) and is never a credential file.
    pub fn resolve(&self, p: &str, must_exist: bool) -> Result<PathBuf, String> {
        if p.contains('\0') {
            return err("caminho inválido");
        }
        let norm = p.replace('\\', "/");
        let drive = p.len() >= 2 && p.as_bytes()[0].is_ascii_alphabetic() && p.as_bytes()[1] == b':';
        let abs = norm.starts_with('/') || drive;
        if abs && !self.adm {
            return err("use um caminho relativo à pasta compartilhada (caminhos absolutos só no modo admin)");
        }
        let target = if self.adm && (norm == "~" || norm.starts_with("~/")) {
            normalize(&home().join(norm.trim_start_matches('~').trim_start_matches('/')))
        } else if abs {
            normalize(Path::new(if cfg!(windows) { p } else { &norm }))
        } else {
            normalize(&self.root.join(&norm))
        };
        // Walk up to the deepest part that exists, resolve its symlinks, then add back the missing names.
        let mut existing = target.clone();
        let mut rest: Vec<std::ffi::OsString> = vec![];
        while !existing.exists() {
            match (existing.file_name(), existing.parent()) {
                (Some(n), Some(par)) => {
                    rest.push(n.to_owned());
                    existing = par.to_path_buf();
                }
                _ => break,
            }
        }
        let mut r = real(&existing).map_err(|e| io_msg(&e))?;
        for n in rest.iter().rev() {
            r.push(n);
        }
        if !self.adm && !self.inside(&r) {
            return err("caminho fora da pasta compartilhada (só no modo admin)");
        }
        if is_secret(&self.rel(&r)) {
            return err("por segurança, arquivos de senhas, chaves e credenciais não são acessados");
        }
        if must_exist && !rest.is_empty() {
            return err(format!("não existe: {p}"));
        }
        Ok(r)
    }

    fn need_write(&self) -> Result<(), String> {
        if !self.write && !self.adm { err("edição desativada neste computador") } else { Ok(()) }
    }

    /// The disk root and the home folder themselves are never moved or deleted, even in admin mode.
    fn vital(&self, r: &Path) -> bool {
        r == self.root || r.parent().is_none() || r == self.home
    }

    pub fn run(&self, action: &str, a: &Value) -> R {
        let s = |k: &str| a.get(k).and_then(Value::as_str);
        let path = |k: &str, d: Option<&'static str>| -> Result<String, String> {
            s(k).map(str::to_string).or(d.map(str::to_string)).ok_or_else(|| format!("falta o argumento {k}"))
        };
        match action {
            "system_info" => Ok(self.system_info().into()),
            "list_directory" => self.list_directory(&path("path", Some("."))?),
            "file_info" => self.file_info(&path("path", None)?),
            "read_file" => self.read_file(&path("path", None)?, a.get("offset").and_then(Value::as_f64), a.get("limit").and_then(Value::as_f64)),
            "search_files" => self.search_files(&path("pattern", None)?, &path("path", Some("."))?),
            "grep" => self.grep(&path("query", None)?, &path("path", Some("."))?, a.get("regex").and_then(Value::as_bool).unwrap_or(false),
                a.get("case_sensitive").and_then(Value::as_bool).unwrap_or(false)),
            "write_file" => self.write_file(&path("path", None)?, s("content").unwrap_or("")),
            "edit_file" => self.edit_file(&path("path", None)?, &path("old_text", None)?, s("new_text").unwrap_or(""),
                a.get("replace_all").and_then(Value::as_bool).unwrap_or(false)),
            "create_directory" => self.create_directory(&path("path", None)?),
            "move_path" => self.move_path(&path("from", None)?, &path("to", None)?),
            "delete_path" => self.delete_path(&path("path", None)?),
            "run_command" => self.run_command(&path("command", None)?, &path("cwd", Some("."))?, a.get("deadline").and_then(Value::as_f64)),
            _ => err(format!("ação desconhecida: {action}")),
        }
    }

    fn system_info(&self) -> String {
        let os = if cfg!(windows) { "Windows_NT" } else if cfg!(target_os = "macos") { "Darwin" } else { "Linux" };
        let machine = match std::env::consts::ARCH { "x86_64" => "x64", "aarch64" => "arm64", "x86" => "ia32", a => a };
        json!({"os": os, "release": os_release(), "machine": machine}).to_string()
    }

    fn list_directory(&self, p: &str) -> R {
        let dir = self.resolve(p, true)?;
        if !dir.is_dir() {
            return err("não é uma pasta");
        }
        let mut items: Vec<(String, Option<fs::Metadata>, bool)> = io(fs::read_dir(&dir))?
            .filter_map(Result::ok)
            .map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let m = fs::metadata(e.path()).ok();
                let d = m.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                (name, m, d)
            })
            .collect();
        items.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| fold(&a.0).cmp(&fold(&b.0))).then_with(|| a.0.cmp(&b.0)));
        let rd = self.rel(&dir);
        if items.is_empty() {
            return Ok(format!("{rd}/ está vazia").into());
        }
        let rows: Vec<String> = items.iter().take(LIST_MAX).map(|(name, m, d)| match m {
            Some(m) => format!("{} {}{}\t{}\t{}", if *d { "[D]" } else { "   " }, name, if *d { "/" } else { "" },
                if *d { String::new() } else { human(m.len()) }, m.modified().map(|t| stamp(system_ms(t))).unwrap_or_default()),
            None => format!("    {name}\t(sem acesso)"),
        }).collect();
        let more = if items.len() > LIST_MAX { format!("\n… e mais {} itens", items.len() - LIST_MAX) } else { String::new() };
        Ok(format!("{rd}/ ({} itens)\n{}{more}", items.len(), rows.join("\n")).into())
    }

    fn file_info(&self, p: &str) -> R {
        let r = self.resolve(p, true)?;
        let m = io(fs::metadata(&r))?;
        let modified = m.modified().map(system_ms).unwrap_or(0);
        let created = m.created().map(system_ms).unwrap_or(modified);
        Ok(format!("{{\"caminho\":{},\"tipo\":\"{}\",\"tamanho_bytes\":{},\"modificado\":\"{}\",\"criado\":\"{}\"}}",
            Value::String(self.rel(&r)), if m.is_dir() { "pasta" } else { "arquivo" }, m.len(), iso(modified), iso(created)).into())
    }

    /// Text is streamed line by line: memory stays bounded (about 256 KB) whatever the file size.
    fn read_file(&self, p: &str, offset: Option<f64>, limit: Option<f64>) -> R {
        let r = self.resolve(p, true)?;
        let m = io(fs::metadata(&r))?;
        if !m.is_file() {
            return err("não é um arquivo");
        }
        let ext = ext_of(&r);
        if let Some(mime) = image_mime(&ext) {
            if m.len() > IMAGE_LIMIT {
                return err("imagem maior que 4 MB");
            }
            let b = io(fs::read(&r))?;
            return Ok(Out { output: base64::engine::general_purpose::STANDARD.encode(b), kind: Some("image"), mime: Some(mime) });
        }
        let mut f = io(fs::File::open(&r))?;
        let mut head = vec![0u8; 8192];
        let n = read_up_to(&mut f, &mut head)?;
        if head[..n].contains(&0) {
            return err(format!("arquivo binário ({}, {}); só texto e imagens podem ser lidos", if ext.is_empty() { "sem extensão" } else { &ext }, human(m.len())));
        }
        if offset.is_none() && limit.is_none() && m.len() > TEXT_LIMIT as u64 {
            let mut buf = head[..n].to_vec();
            buf.resize(TEXT_LIMIT, 0);
            let got = n + read_up_to(&mut f, &mut buf[n..])?;
            buf.truncate(got);
            let t = String::from_utf8_lossy(&buf);
            let lines = t.split('\n').count();
            return Ok(format!("{t}\n\n[arquivo grande ({}): mostrados os primeiros 256 KB (~{lines} linhas). Use offset/limit para ler o resto.]", human(m.len())).into());
        }
        let start = offset.unwrap_or(0.0).max(0.0) as usize;
        let end = limit.map(|l| start.saturating_add(l.max(0.0) as usize));
        let mut rd = BufReader::with_capacity(64 * 1024, io(fs::File::open(&r))?);
        let (mut total, mut out, mut cut, mut line, mut any) = (0usize, Vec::<u8>::new(), false, Vec::new(), false);
        loop {
            line.clear();
            let k = io(rd.read_until(b'\n', &mut line))?;
            if k == 0 {
                break;
            }
            any = true;
            if total >= start && end.map_or(true, |e| total < e) && !cut {
                out.extend_from_slice(&line);
                if out.len() > TEXT_LIMIT + 4 {
                    cut = true;
                }
            }
            total += 1;
        }
        if !any {
            total = 1; // an empty file is one empty line, as in the Node agent
        }
        let text = String::from_utf8_lossy(&out);
        let mut s = if text.len() > TEXT_LIMIT { format!("{}\n[cortado em 256 KB; reduza limit]", cut_utf8(&text, TEXT_LIMIT)) } else { text.into_owned() };
        if offset.is_some() || limit.is_some() {
            let last = end.map_or(total, |e| e.min(total));
            s = format!("[linhas {}-{} de {}]\n{}", start + 1, last, total, s);
        }
        Ok(s.into())
    }

    /// Files under `base`, depth first, skipping secrets, generated folders and symlinked folders.
    fn walk(&self, base: &Path, mut f: impl FnMut(&Path) -> bool) {
        let mut stack = vec![base.to_path_buf()];
        while let Some(d) = stack.pop() {
            let Ok(rd) = fs::read_dir(&d) else { continue };
            for e in rd.flatten() {
                let full = e.path();
                if is_secret(&self.rel(&full)) {
                    continue;
                }
                let Ok(t) = e.file_type() else { continue };
                if t.is_dir() {
                    if !skip_dir(&e.file_name().to_string_lossy()) {
                        stack.push(full);
                    }
                } else if t.is_file() && !f(&full) {
                    return;
                }
            }
        }
    }

    fn search_files(&self, pattern: &str, p: &str) -> R {
        let base = self.resolve(p, true)?;
        let rx = glob_rx(pattern)?;
        let mut found = vec![];
        self.walk(&base, |f| {
            let r = f.strip_prefix(&base).map(slashes).unwrap_or_default();
            let name = f.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if rx.is_match(&r) || rx.is_match(&name) {
                found.push(self.rel(f));
            }
            found.len() < SEARCH_MAX
        });
        Ok(if found.is_empty() { "Nada encontrado.".to_string() } else {
            found.join("\n") + if found.len() >= SEARCH_MAX { "\n[limite de 500 resultados]" } else { "" }
        }.into())
    }

    fn grep(&self, query: &str, p: &str, is_regex: bool, case_sensitive: bool) -> R {
        let base = self.resolve(p, true)?;
        let src = if is_regex { query.to_string() } else { regex::escape(query) };
        let rx = regex::RegexBuilder::new(&src).case_insensitive(!case_sensitive).size_limit(1 << 22).build()
            .map_err(|e| format!("expressão regular inválida: {e}"))?;
        let mut hits: Vec<String> = vec![];
        let mut full = false;
        let mut scan = |f: &Path| -> bool {
            let Ok(m) = fs::metadata(f) else { return true };
            if m.len() > GREP_FILE_MAX {
                return true;
            }
            let Ok(buf) = fs::read(f) else { return true };
            if buf[..buf.len().min(4096)].contains(&0) {
                return true;
            }
            let text = String::from_utf8_lossy(&buf);
            for (i, line) in text.split('\n').enumerate() {
                if rx.is_match(line) {
                    hits.push(format!("{}:{}: {}", self.rel(f), i + 1, head_chars(line.trim(), 240)));
                    if hits.len() >= GREP_MAX {
                        full = true;
                        return false;
                    }
                }
            }
            true
        };
        if base.is_file() { scan(&base); } else { self.walk(&base, &mut scan); }
        Ok(if full { hits.join("\n") + "\n[limite de 300 resultados]" } else if hits.is_empty() { "Nenhuma ocorrência.".into() } else { hits.join("\n") }.into())
    }

    fn atomic_write(&self, r: &Path, data: &[u8]) -> Result<(), String> {
        let mut tmp = r.as_os_str().to_owned();
        tmp.push(".kukylink-tmp");
        let tmp = PathBuf::from(tmp);
        io(fs::write(&tmp, data))?;
        io(fs::rename(&tmp, r))
    }

    fn write_file(&self, p: &str, content: &str) -> R {
        self.need_write()?;
        let r = self.resolve(p, false)?;
        let existed = r.exists();
        if existed && r.is_dir() {
            return err("existe uma pasta com esse nome");
        }
        if let Some(d) = r.parent() {
            io(fs::create_dir_all(d))?;
        }
        self.atomic_write(&r, content.as_bytes())?;
        Ok(format!("{}: {} ({})", if existed { "Substituído" } else { "Criado" }, self.rel(&r), human(content.len() as u64)).into())
    }

    fn edit_file(&self, p: &str, old: &str, new: &str, all: bool) -> R {
        self.need_write()?;
        if old.is_empty() {
            return err("old_text não encontrado no arquivo");
        }
        let r = self.resolve(p, true)?;
        let data = String::from_utf8_lossy(&io(fs::read(&r))?).into_owned();
        let n = data.matches(old).count();
        if n == 0 {
            return err("old_text não encontrado no arquivo");
        }
        if n > 1 && !all {
            return err(format!("old_text aparece {n} vezes; inclua mais contexto ou use replace_all"));
        }
        let out = if all { data.replace(old, new) } else { data.replacen(old, new, 1) };
        self.atomic_write(&r, out.as_bytes())?;
        Ok(format!("Editado: {} ({} substituição)", self.rel(&r), if all { n } else { 1 }).into())
    }

    fn create_directory(&self, p: &str) -> R {
        self.need_write()?;
        let r = self.resolve(p, false)?;
        io(fs::create_dir_all(&r))?;
        Ok(format!("Pasta pronta: {}", self.rel(&r)).into())
    }

    fn move_path(&self, from: &str, to: &str) -> R {
        self.need_write()?;
        let src = self.resolve(from, true)?;
        let dst = self.resolve(to, false)?;
        if self.vital(&src) {
            return err("não é possível mover essa pasta");
        }
        if dst.exists() || fs::symlink_metadata(&dst).is_ok() {
            return err("o destino já existe");
        }
        if dst.starts_with(&src) {
            return err("não é possível mover uma pasta para dentro dela mesma");
        }
        if let Some(d) = dst.parent() {
            io(fs::create_dir_all(d))?;
        }
        move_any(&src, &dst)?;
        Ok(format!("Movido: {from} → {}", self.rel(&dst)).into())
    }

    fn delete_path(&self, p: &str) -> R {
        self.need_write()?;
        let r = self.resolve(p, true)?;
        if self.vital(&r) {
            return err("não é possível apagar essa pasta");
        }
        let bin = (if self.inside(&r) { self.root.clone() } else { home() }).join(TRASH).join(compact_stamp(now_ms() as i64));
        io(fs::create_dir_all(&bin))?;
        // Two deletions of the same name in the same second must not overwrite each other in the trash.
        let name = r.file_name().map(|n| n.to_owned()).unwrap_or_default();
        let mut dest = bin.join(&name);
        let mut i = 2;
        while fs::symlink_metadata(&dest).is_ok() {
            let mut n = name.clone();
            n.push(format!(" ({i})"));
            dest = bin.join(n);
            i += 1;
        }
        move_any(&r, &dest)?;
        Ok(format!("Enviado para a lixeira: {} (recuperável)", self.rel(&dest)).into())
    }

    /// The owner already approved this command in the web dashboard (or allowed it) before the server delivered the job.
    fn run_command(&self, command: &str, cwd: &str, deadline: Option<f64>) -> R {
        if !self.commands && !self.adm {
            return err("comandos desativados neste computador");
        }
        let wd = self.resolve(cwd, true)?;
        let now = now_ms() as f64;
        let ms = (deadline.unwrap_or(now + 125_000.0) - now - 5000.0).clamp(5000.0, 120_000.0) as u64;
        Ok(crate::workspace::exec::run(command, &wd, std::time::Duration::from_millis(ms)).into())
    }
}

fn read_up_to(f: &mut impl Read, buf: &mut [u8]) -> Result<usize, String> {
    let mut n = 0;
    while n < buf.len() {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(io_msg(&e)),
        }
    }
    Ok(n)
}

/// Rename; across disks, copy everything, then remove the original only after the whole copy succeeded.
pub fn move_any(src: &Path, dst: &Path) -> Result<(), String> {
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(e) if is_cross_device(&e) => {
            if let Err(e) = copy_tree(src, dst) {
                let _ = remove_any(dst); // never leave half a copy behind; the original is untouched
                return Err(e);
            }
            io(remove_any(src))
        }
        Err(e) => Err(io_msg(&e)),
    }
}

fn is_cross_device(e: &std::io::Error) -> bool {
    #[cfg(unix)]
    { e.raw_os_error() == Some(libc::EXDEV) }
    #[cfg(windows)]
    { e.raw_os_error() == Some(17) } // ERROR_NOT_SAME_DEVICE
    #[cfg(not(any(unix, windows)))]
    { let _ = e; false }
}

fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    let m = io(fs::symlink_metadata(src))?;
    if m.is_dir() {
        io(fs::create_dir_all(dst))?;
        for e in io(fs::read_dir(src))? {
            let e = io(e)?;
            copy_tree(&e.path(), &dst.join(e.file_name()))?;
        }
        Ok(())
    } else if m.file_type().is_symlink() {
        #[cfg(unix)]
        { io(std::os::unix::fs::symlink(io(fs::read_link(src))?, dst)) }
        #[cfg(not(unix))]
        { io(fs::copy(src, dst)).map(|_| ()) }
    } else {
        let n = io(fs::copy(src, dst))?;
        if n != m.len() {
            return err("cópia incompleta");
        }
        Ok(())
    }
}

fn remove_any(p: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(p)?.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }
}

/// Same translation as globRx in the Node agent: ** crosses folders, * and ? do not, case-insensitive.
pub fn glob_rx(pattern: &str) -> Result<regex::Regex, String> {
    let p: Vec<char> = pattern.replace('\\', "/").chars().collect();
    let mut s = String::from("^");
    let mut i = 0;
    while i < p.len() {
        let c = p[i];
        if c == '*' && p.get(i + 1) == Some(&'*') {
            let slash = p.get(i + 2) == Some(&'/');
            s.push_str(if slash { "(?:.*/)?" } else { ".*" });
            i += if slash { 3 } else { 2 };
            continue;
        }
        match c {
            '*' => s.push_str("[^/]*"),
            '?' => s.push_str("[^/]"),
            c => s.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    s.push('$');
    regex::RegexBuilder::new(&s).case_insensitive(true).build().map_err(|e| e.to_string())
}

fn os_release() -> String {
    #[cfg(unix)]
    unsafe {
        let mut u: libc::utsname = std::mem::zeroed();
        if libc::uname(&mut u) == 0 {
            return std::ffi::CStr::from_ptr(u.release.as_ptr()).to_string_lossy().into_owned();
        }
    }
    String::new()
}

/// Runs one shell command with a time limit and bounded output.
pub mod exec {
    use super::tail_chars;
    use std::io::Read;
    use std::path::Path;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    const KEEP: usize = 1 << 20; // bytes kept per stream (the reply shows the last 40000/20000 characters)

    fn drain(mut r: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut keep = Vec::new();
            let mut buf = [0u8; 16384];
            loop {
                match r.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        keep.extend_from_slice(&buf[..n]);
                        if keep.len() > 2 * KEEP {
                            keep.drain(..keep.len() - KEEP);
                        }
                    }
                }
            }
            keep
        })
    }

    pub fn run(command: &str, cwd: &Path, limit: Duration) -> String {
        let mut cmd = shell(command);
        cmd.current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0); // the timeout ends the whole tree, not only the shell
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return format!("código de saída: 1\n--- erros ---\n{e}"),
        };
        let (o, e) = (drain(child.stdout.take().unwrap()), drain(child.stderr.take().unwrap()));
        let start = Instant::now();
        let mut timed_out = false;
        let status = loop {
            match child.try_wait() {
                Ok(Some(s)) => break Some(s),
                Ok(None) if start.elapsed() >= limit => {
                    timed_out = true;
                    kill_tree(&mut child);
                    break child.wait().ok();
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(if start.elapsed() < Duration::from_secs(1) { 10 } else { 100 })),
                Err(_) => break None,
            }
        };
        let stdout = String::from_utf8_lossy(&o.join().unwrap_or_default()).into_owned();
        let stderr = String::from_utf8_lossy(&e.join().unwrap_or_default()).into_owned();
        let code = if timed_out { "tempo esgotado".to_string() } else { status.and_then(|s| s.code()).unwrap_or(1).to_string() };
        let mut out = format!("código de saída: {code}\n");
        if !stdout.is_empty() {
            out += "--- saída ---\n";
            out += tail_chars(&stdout, 40_000);
        }
        if !stderr.is_empty() {
            out += "\n--- erros ---\n";
            out += tail_chars(&stderr, 20_000);
        }
        out
    }

    fn shell(command: &str) -> Command {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut c = Command::new(std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".into()));
            c.raw_arg(format!("/d /s /c \"{command}\""));
            c
        }
        #[cfg(not(windows))]
        {
            let sh = std::env::var("PREFIX").ok().map(|p| format!("{p}/bin/sh")).filter(|p| Path::new(p).exists()).unwrap_or_else(|| "/bin/sh".into());
            let mut c = Command::new(sh);
            c.arg("-c").arg(command);
            c
        }
    }

    fn kill_tree(child: &mut std::process::Child) {
        #[cfg(unix)]
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill").args(["/PID", &child.id().to_string(), "/T", "/F"]).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
        let _ = child.kill();
    }
}

#[cfg(test)]
mod tests;
