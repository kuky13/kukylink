//! File manager operations on the local disk: listing, sorting, rename, new folder, copy and move with progress,
//! delete to the Kukylink trash (`.kukylink-lixeira`) with restore, and "open with the system app".
use std::fs;
use std::path::{Path, PathBuf};

use kukylink::policy::TRASH;
use kukylink::util::{compact_stamp, fold, now_ms, system_ms};

/// File recording where each trashed item came from (one per trash batch folder).
pub const ORIGIN_FILE: &str = ".kukylink-origem.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Pasta,
    Imagem,
    Video,
    Musica,
    Documento,
    Compactado,
    App,
    Outro,
}

impl Category {
    pub fn of(name: &str, is_dir: bool) -> Category {
        if is_dir {
            return Category::Pasta;
        }
        let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        match ext.as_str() {
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "heic" | "bmp" | "svg" | "tif" | "tiff" | "avif" => Category::Imagem,
            "mp4" | "mkv" | "mov" | "avi" | "webm" | "m4v" | "3gp" => Category::Video,
            "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "opus" => Category::Musica,
            "pdf" | "doc" | "docx" | "odt" | "txt" | "md" | "rtf" | "xls" | "xlsx" | "ods" | "csv" | "ppt" | "pptx" | "odp" | "epub" => Category::Documento,
            "zip" | "rar" | "7z" | "tar" | "gz" | "xz" | "bz2" | "zst" => Category::Compactado,
            "apk" | "exe" | "msi" | "appimage" | "deb" | "rpm" | "dmg" => Category::App,
            _ => Category::Outro,
        }
    }
    pub fn key(self) -> &'static str {
        match self {
            Category::Pasta => "pasta",
            Category::Imagem => "imagens",
            Category::Video => "videos",
            Category::Musica => "musicas",
            Category::Documento => "documentos",
            Category::Compactado => "compactados",
            Category::App => "apps",
            Category::Outro => "outros",
        }
    }
    pub fn from_key(k: &str) -> Option<Category> {
        [Category::Pasta, Category::Imagem, Category::Video, Category::Musica, Category::Documento, Category::Compactado, Category::App, Category::Outro]
            .into_iter()
            .find(|c| c.key() == k)
    }
}

#[derive(Clone, Debug)]
pub struct Entry {
    pub name: String,
    pub path: PathBuf,
    pub is_dir: bool,
    pub size: u64,
    /// Last modification, ms since 1970 (0 when unknown).
    pub modified: i64,
    pub category: Category,
    /// The AI created or changed this item (filled by the app from the agent's activity).
    pub ai: bool,
}

impl Entry {
    pub fn from_path(path: &Path) -> Option<Entry> {
        let name = path.file_name()?.to_string_lossy().into_owned();
        let md = fs::metadata(path).or_else(|_| fs::symlink_metadata(path)).ok()?;
        let is_dir = md.is_dir();
        Some(Entry {
            category: Category::of(&name, is_dir),
            name,
            path: path.to_path_buf(),
            is_dir,
            size: if is_dir { 0 } else { md.len() },
            modified: md.modified().map(system_ms).unwrap_or(0),
            ai: false,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    Name,
    Date,
    Size,
    Kind,
}

impl Sort {
    pub fn from_key(k: &str) -> Sort {
        match k {
            "data" | "date" => Sort::Date,
            "tamanho" | "size" => Sort::Size,
            "tipo" | "kind" => Sort::Kind,
            _ => Sort::Name,
        }
    }
}

/// Folders first, then by the chosen key. Names compare without case and accents.
pub fn sort_entries(v: &mut [Entry], by: Sort, desc: bool) {
    v.sort_by(|a, b| {
        let dirs = b.is_dir.cmp(&a.is_dir);
        if dirs != std::cmp::Ordering::Equal {
            return dirs;
        }
        let name = || fold(&a.name).cmp(&fold(&b.name));
        let o = match by {
            Sort::Name => name(),
            Sort::Date => a.modified.cmp(&b.modified).then_with(name),
            Sort::Size => a.size.cmp(&b.size).then_with(name),
            Sort::Kind => a.category.key().cmp(b.category.key()).then_with(name),
        };
        if desc { o.reverse() } else { o }
    });
}

pub fn list_dir(dir: &Path, by: Sort, desc: bool, hidden: bool) -> Result<Vec<Entry>, String> {
    let rd = fs::read_dir(dir).map_err(|e| msg(&e))?;
    let mut v: Vec<Entry> = rd
        .filter_map(Result::ok)
        .filter(|d| hidden || !d.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|d| Entry::from_path(&d.path()))
        .collect();
    sort_entries(&mut v, by, desc);
    Ok(v)
}

/// A short Portuguese sentence for a disk error, without the raw "(os error N)" tail the system adds.
pub fn msg(e: &std::io::Error) -> String {
    use std::io::ErrorKind as K;
    match e.raw_os_error() {
        Some(32) | Some(33) if cfg!(windows) => return "o arquivo está aberto em outro programa; feche e tente de novo".into(),
        Some(206) if cfg!(windows) => return "o caminho ficou longo demais para o Windows".into(),
        Some(112) if cfg!(windows) => return "o disco está cheio".into(),
        Some(17) if cfg!(windows) => return "não dá para mover entre discos assim; copie e depois apague".into(),
        _ => {}
    }
    match e.kind() {
        K::PermissionDenied => "o sistema não deixou mexer aqui (sem permissão)".into(),
        K::NotFound => "esse item não existe mais".into(),
        K::AlreadyExists => "já existe um item com esse nome".into(),
        K::StorageFull => "o disco está cheio".into(),
        K::ReadOnlyFilesystem => "esse disco é só leitura".into(),
        K::DirectoryNotEmpty => "a pasta não está vazia".into(),
        K::InvalidFilename => "nome inválido".into(),
        _ => {
            let t = e.to_string();
            let t = t.split(" (os error").next().unwrap_or(&t).trim().trim_end_matches('.').to_string();
            if t.is_empty() { "erro de disco".into() } else { t }
        }
    }
}

/// A short Portuguese sentence for a network error. The raw library text (TLS, DNS, socket) never reaches the screen.
pub fn net_msg(e: &kukylink::net::NetErr) -> String {
    use kukylink::net::NetErr;
    match e {
        NetErr::Status(429) => "muitas tentativas; espere um minuto".into(),
        NetErr::Status(401) | NetErr::Status(403) => "o site recusou este aparelho; conecte de novo".into(),
        NetErr::Status(s) if *s >= 500 => "o site está fora do ar agora; o app tenta de novo sozinho".into(),
        NetErr::Status(s) => format!("o site respondeu com erro {s}"),
        NetErr::Transport(t) => {
            let t = t.to_lowercase();
            if t.contains("dns") || t.contains("resolve") || t.contains("lookup") || t.contains("no such host") {
                "sem internet, ou o endereço do servidor está errado".into()
            } else if t.contains("timed out") || t.contains("timeout") {
                "o site demorou demais para responder".into()
            } else if t.contains("certificate") || t.contains("tls") || t.contains("ssl") {
                "a conexão segura falhou; confira se a data e a hora do computador estão certas".into()
            } else {
                "sem conexão com o site".into()
            }
        }
    }
}

fn check_name(name: &str) -> Result<&str, String> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." || n.contains(['/', '\\', '\0']) || (cfg!(windows) && n.contains([':', '*', '?', '"', '<', '>', '|'])) {
        return Err("nome inválido".into());
    }
    Ok(n)
}

pub fn new_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    let p = parent.join(check_name(name)?);
    if p.exists() {
        return Err("já existe um item com esse nome".into());
    }
    fs::create_dir(&p).map_err(|e| msg(&e))?;
    Ok(p)
}

pub fn rename(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let dst = path.parent().ok_or("não é possível renomear isso")?.join(check_name(new_name)?);
    if dst == path {
        return Ok(dst);
    }
    // Same name in another case is allowed (case-insensitive disks report it as existing).
    if dst.exists() && fold(&dst.to_string_lossy()) != fold(&path.to_string_lossy()) {
        return Err("já existe um item com esse nome".into());
    }
    fs::rename(path, &dst).map_err(|e| msg(&e))?;
    Ok(dst)
}

/// `dir/name`, or `dir/name (2)`, `dir/name (3)`... when taken. The number goes before the extension.
pub fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if fs::symlink_metadata(&first).is_err() {
        return first;
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name.to_string(), String::new()),
    };
    (2..).map(|i| dir.join(format!("{stem} ({i}){ext}"))).find(|p| fs::symlink_metadata(p).is_err()).unwrap()
}

/// Total bytes and number of files under `p` (for progress).
pub fn measure(p: &Path) -> (u64, u64) {
    let Ok(md) = fs::symlink_metadata(p) else { return (0, 0) };
    if md.is_dir() {
        fs::read_dir(p).map(|rd| rd.filter_map(Result::ok).map(|d| measure(&d.path())).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1))).unwrap_or((0, 0))
    } else {
        (md.len(), 1)
    }
}

/// Copies a file or a whole folder. `progress(bytes)` is called as data is written. `stop()` cancels.
pub fn copy_tree(src: &Path, dst: &Path, progress: &mut dyn FnMut(u64), stop: &dyn Fn() -> bool) -> Result<(), String> {
    if stop() {
        return Err("cancelado".into());
    }
    let md = fs::symlink_metadata(src).map_err(|e| msg(&e))?;
    if md.is_dir() {
        fs::create_dir_all(dst).map_err(|e| msg(&e))?;
        for d in fs::read_dir(src).map_err(|e| msg(&e))?.filter_map(Result::ok) {
            copy_tree(&d.path(), &dst.join(d.file_name()), progress, stop)?;
        }
        Ok(())
    } else if md.file_type().is_symlink() {
        #[cfg(unix)]
        {
            let t = fs::read_link(src).map_err(|e| msg(&e))?;
            std::os::unix::fs::symlink(t, dst).map_err(|e| msg(&e))
        }
        #[cfg(not(unix))]
        {
            fs::copy(src, dst).map(|n| progress(n)).map_err(|e| msg(&e))
        }
    } else {
        use std::io::{Read, Write};
        let mut i = fs::File::open(src).map_err(|e| msg(&e))?;
        let mut o = fs::File::create(dst).map_err(|e| msg(&e))?;
        let mut buf = vec![0u8; 1 << 20];
        loop {
            if stop() {
                drop(o);
                let _ = fs::remove_file(dst);
                return Err("cancelado".into());
            }
            let n = i.read(&mut buf).map_err(|e| msg(&e))?;
            if n == 0 {
                break;
            }
            o.write_all(&buf[..n]).map_err(|e| msg(&e))?;
            progress(n as u64);
        }
        let _ = o.set_permissions(md.permissions());
        if let Ok(t) = md.modified() {
            let _ = o.set_modified(t);
        }
        Ok(())
    }
}

pub fn remove_any(p: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(p)?.is_dir() { fs::remove_dir_all(p) } else { fs::remove_file(p) }
}

/// Refuses copying or moving a folder into itself.
pub fn check_target(src: &Path, dest_dir: &Path) -> Result<(), String> {
    let s = fs::canonicalize(src).unwrap_or_else(|_| src.to_path_buf());
    let d = fs::canonicalize(dest_dir).unwrap_or_else(|_| dest_dir.to_path_buf());
    if d.starts_with(&s) {
        return Err("não é possível colocar uma pasta dentro dela mesma".into());
    }
    if !d.is_dir() {
        return Err("o destino não é uma pasta".into());
    }
    Ok(())
}

/// Moves `src` into `dest_dir` (rename when possible, copy and delete across disks). Returns the new path.
pub fn move_into(src: &Path, dest_dir: &Path, progress: &mut dyn FnMut(u64), stop: &dyn Fn() -> bool) -> Result<PathBuf, String> {
    check_target(src, dest_dir)?;
    let name = src.file_name().ok_or("caminho inválido")?.to_string_lossy().into_owned();
    if src.parent() == Some(dest_dir) {
        return Ok(src.to_path_buf());
    }
    let dst = free_name(dest_dir, &name);
    if fs::rename(src, &dst).is_ok() {
        progress(measure(&dst).0);
        return Ok(dst);
    }
    if let Err(e) = copy_tree(src, &dst, progress, stop) {
        let _ = remove_any(&dst);
        return Err(e);
    }
    remove_any(src).map_err(|e| msg(&e))?;
    Ok(dst)
}

pub fn copy_into(src: &Path, dest_dir: &Path, progress: &mut dyn FnMut(u64), stop: &dyn Fn() -> bool) -> Result<PathBuf, String> {
    check_target(src, dest_dir)?;
    let name = src.file_name().ok_or("caminho inválido")?.to_string_lossy().into_owned();
    let dst = free_name(dest_dir, &name);
    if let Err(e) = copy_tree(src, &dst, progress, stop) {
        let _ = remove_any(&dst);
        return Err(e);
    }
    Ok(dst)
}

/// The trash that receives `p`: the one of the shared folder when `p` is inside it, otherwise the one in the home folder.
pub fn trash_root_for(p: &Path, workspace: Option<&Path>, home: &Path) -> PathBuf {
    match workspace {
        Some(w) if p.starts_with(w) => w.join(TRASH),
        _ => home.join(TRASH),
    }
}

/// Moves `p` to `<trash>/<stamp>/<name>` and records where it came from. Returns the path inside the trash.
pub fn to_trash(p: &Path, trash: &Path) -> Result<PathBuf, String> {
    if p.starts_with(trash) {
        return Err("o item já está na lixeira".into());
    }
    let batch = trash.join(compact_stamp(now_ms() as i64));
    fs::create_dir_all(&batch).map_err(|e| msg(&e))?;
    let name = p.file_name().ok_or("caminho inválido")?.to_string_lossy().into_owned();
    let dst = free_name(&batch, &name);
    if fs::rename(p, &dst).is_err() {
        kukylink::workspace::move_any(p, &dst)?;
    }
    record_origin(&batch, &dst, p);
    Ok(dst)
}

pub fn record_origin(batch: &Path, in_trash: &Path, original: &Path) {
    let f = batch.join(ORIGIN_FILE);
    let mut m = match kukylink::config::read_json(&f) {
        Some(serde_json::Value::Object(m)) => m,
        _ => Default::default(),
    };
    if let Some(n) = in_trash.file_name() {
        m.insert(n.to_string_lossy().into_owned(), serde_json::json!(original.to_string_lossy()));
    }
    let _ = kukylink::config::write_json(&f, &serde_json::Value::Object(m));
}

#[derive(Clone, Debug)]
pub struct TrashItem {
    pub entry: Entry,
    /// Where it came from, when known (the AI's own deletions before this app existed do not record it).
    pub original: Option<PathBuf>,
}

/// Everything in the given trash folders, newest first.
pub fn list_trash(trashes: &[PathBuf]) -> Vec<TrashItem> {
    let mut out = vec![];
    for t in trashes {
        let Ok(rd) = fs::read_dir(t) else { continue };
        for batch in rd.filter_map(Result::ok).filter(|d| d.path().is_dir()) {
            let origins = kukylink::config::read_json(&batch.path().join(ORIGIN_FILE));
            let Ok(items) = fs::read_dir(batch.path()) else { continue };
            for it in items.filter_map(Result::ok) {
                let name = it.file_name().to_string_lossy().into_owned();
                if name == ORIGIN_FILE {
                    continue;
                }
                if let Some(mut e) = Entry::from_path(&it.path()) {
                    let original = origins.as_ref().and_then(|o| o.get(&name)).and_then(|v| v.as_str()).map(PathBuf::from);
                    // The folder name is the deletion time (YYYYMMDDTHHMMSS); prefer it over the file's own date.
                    if let Some(ms) = parse_stamp(&batch.file_name().to_string_lossy()) {
                        e.modified = ms;
                    }
                    out.push(TrashItem { entry: e, original });
                }
            }
        }
    }
    out.sort_by(|a, b| b.entry.modified.cmp(&a.entry.modified));
    out
}

/// `20261219T101500` (UTC, as written by compact_stamp) to ms.
pub fn parse_stamp(s: &str) -> Option<i64> {
    let d: Vec<char> = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if d.len() < 14 {
        return None;
    }
    let n = |a: usize, b: usize| d[a..b].iter().collect::<String>().parse::<i64>().ok();
    let (y, mo, da, h, mi, se) = (n(0, 4)?, n(4, 6)?, n(6, 8)?, n(8, 10)?, n(10, 12)?, n(12, 14)?);
    // days from civil (Howard Hinnant)
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + da - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 86400) + h * 3600 + mi * 60 + se) * 1000)
}

/// Puts a trashed item back where it was (or next to the trash's folder when the origin is unknown).
pub fn restore(item: &Path) -> Result<PathBuf, String> {
    let batch = item.parent().ok_or("item inválido")?;
    let trash = batch.parent().ok_or("item inválido")?;
    let name = item.file_name().ok_or("item inválido")?.to_string_lossy().into_owned();
    let origins = kukylink::config::read_json(&batch.join(ORIGIN_FILE));
    let original = origins.as_ref().and_then(|o| o.get(&name)).and_then(|v| v.as_str()).map(PathBuf::from)
        .unwrap_or_else(|| trash.parent().unwrap_or(trash).join(&name));
    let dir = original.parent().ok_or("destino inválido")?;
    fs::create_dir_all(dir).map_err(|e| msg(&e))?;
    let fname = original.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name.clone());
    let dst = free_name(dir, &fname);
    kukylink::workspace::move_any(item, &dst)?;
    forget_origin(batch, &name);
    Ok(dst)
}

fn forget_origin(batch: &Path, name: &str) {
    let f = batch.join(ORIGIN_FILE);
    if let Some(serde_json::Value::Object(mut m)) = kukylink::config::read_json(&f) {
        m.remove(name);
        let _ = kukylink::config::write_json(&f, &serde_json::Value::Object(m));
    }
    // An empty batch folder (only the origin file left) goes away.
    let left = fs::read_dir(batch).map(|rd| rd.filter_map(Result::ok).filter(|d| d.file_name() != ORIGIN_FILE).count()).unwrap_or(1);
    if left == 0 {
        let _ = fs::remove_dir_all(batch);
    }
}

/// Deletes a trashed item for good.
pub fn purge(item: &Path) -> Result<(), String> {
    if !item.components().any(|c| c.as_os_str() == TRASH) {
        return Err("só itens da lixeira podem ser apagados de vez".into());
    }
    remove_any(item).map_err(|e| msg(&e))?;
    if let (Some(b), Some(n)) = (item.parent(), item.file_name()) {
        forget_origin(b, &n.to_string_lossy());
    }
    Ok(())
}

/// Opens a file or folder with the system's default app (desktop). Android opens files from Kotlin.
pub fn open_system(p: &Path) -> Result<(), String> {
    // Windows: ShellExecuteW, the same call a double click uses. `explorer.exe <url>` breaks on "?" and "&" and opens Documents instead.
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(hwnd: isize, op: *const u16, file: *const u16, params: *const u16, dir: *const u16, show: i32) -> isize;
        }
        if p.as_os_str().is_empty() {
            return Err("nada para abrir".into());
        }
        let wide = |s: &std::ffi::OsStr| s.encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let (op, file) = (wide("open".as_ref()), wide(p.as_os_str()));
        let r = unsafe { ShellExecuteW(0, op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
        return match r {
            r if r > 32 => Ok(()),
            31 => Err("nenhum programa abre esse tipo de arquivo".into()),
            2 | 3 => Err("esse item não existe mais".into()),
            5 => Err("o Windows não deixou abrir (sem permissão)".into()),
            _ => Err("não foi possível abrir".into()),
        };
    }
    #[cfg(not(windows))]
    {
        if p.as_os_str().is_empty() {
            return Err("nada para abrir".into());
        }
        let prog = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        std::process::Command::new(prog).arg(p).spawn().map(|_| ()).map_err(|e| format!("não foi possível abrir: {}", msg(&e)))
    }
}

/// "532 B", "1,2 MB", "3,4 GB" (comma as decimal separator, as in pt-BR).
pub fn human(n: u64) -> String {
    let f = n as f64;
    let s = if n < 1024 { return format!("{n} B") } else if f < 1048576.0 { format!("{:.1} KB", f / 1024.0) } else if f < 1073741824.0 {
        format!("{:.1} MB", f / 1048576.0) } else { format!("{:.1} GB", f / 1073741824.0) };
    s.replace('.', ",")
}
