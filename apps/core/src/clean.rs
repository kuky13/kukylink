//! Local duplicate review. Only opaque row indices from the current report are actionable.
use crate::fsops::{human, to_trash, Category};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Clone, Default)]
pub struct Cleaner(Arc<Mutex<State>>);
#[derive(Default)]
struct State {
    report: Report,
    selected: HashSet<usize>,
    review: bool,
    busy: bool,
    asking: bool,
    cancel: Option<Arc<AtomicBool>>,
    reply: String,
    status: String,
    rev: u64,
}
#[derive(Default)]
struct Report {
    rows: Vec<Row>,
    stats: BTreeMap<String, (usize, u64)>,
    skipped: usize,
    scanned: usize,
}
struct Row {
    file: PathBuf,
    keep: PathBuf,
    hash: [u8; 32],
    size: u64,
}

fn regular(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & (0x400 | 0x1000 | 0x4) != 0 {
            return false;
        }
    }
    !m.is_symlink()
}
fn digest(p: &Path, size: u64) -> Option<[u8; 32]> {
    let m = p.symlink_metadata().ok()?;
    if !regular(&m) || !m.is_file() || m.len() != size {
        return None;
    }
    let mut f = fs::File::open(p).ok()?;
    let mut hash = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Some(hash.finalize().into())
}
fn scan(home: &Path, scope: &str, cancel: &AtomicBool, progress: impl Fn(String)) -> Report {
    let mut r = Report::default();
    let mut dirs = vec![home.to_owned()];
    let mut sizes: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            r.skipped += 1;
            continue;
        };
        for ent in entries {
            if cancel.load(Ordering::Relaxed) {
                return Report::default();
            }
            let Ok(ent) = ent else {
                r.skipped += 1;
                continue;
            };
            let p = ent.path();
            let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.')
                || matches!(
                    name.to_ascii_lowercase().as_str(),
                    "appdata"
                        | "node_modules"
                        | "windows"
                        | "program files"
                        | "programdata"
                        | "android"
                        | "system volume information"
                        | "target"
                        | "library"
                        | "desktop.ini"
                        | "thumbs.db"
                )
            {
                continue;
            }
            let Ok(m) = p.symlink_metadata() else {
                r.skipped += 1;
                continue;
            };
            if !regular(&m) {
                continue;
            }
            if m.is_dir() {
                dirs.push(p);
                continue;
            }
            if !m.is_file() || m.len() == 0 {
                continue;
            }
            let k = Category::of(name, false).key();
            if scope != "todos" && scope != k {
                continue;
            }
            let stat = r.stats.entry(k.into()).or_default();
            stat.0 += 1;
            stat.1 += m.len();
            r.scanned += 1;
            if r.scanned % 500 == 0 {
                progress(format!("{} arquivos encontrados", r.scanned))
            }
            sizes.entry(m.len()).or_default().push(p);
        }
    }
    progress(format!("Comparando conteúdo de {} arquivos", r.scanned));
    for (size, mut paths) in sizes {
        if paths.len() < 2 {
            continue;
        }
        // Prefer a personal library over a downloaded copy.
        paths.sort_by_key(|p| {
            (
                p.components().any(|x| {
                    matches!(
                        x.as_os_str()
                            .to_string_lossy()
                            .to_ascii_lowercase()
                            .as_str(),
                        "download" | "downloads" | "transferências"
                    )
                }),
                p.clone(),
            )
        });
        let mut originals = HashMap::new();
        for p in paths {
            if cancel.load(Ordering::Relaxed) {
                return Report::default();
            }
            let Some(hash) = digest(&p, size) else {
                r.skipped += 1;
                continue;
            };
            let keep = originals.entry(hash).or_insert_with(|| p.clone());
            if *keep != p {
                r.rows.push(Row {
                    file: p,
                    keep: keep.clone(),
                    hash,
                    size,
                });
            }
        }
    }
    r.rows.sort_by_key(|x| std::cmp::Reverse(x.size));
    r
}
fn safe(home: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(home) else {
        return false;
    };
    let mut p = home.to_owned();
    rel.iter().all(|part| {
        p.push(part);
        p.symlink_metadata().is_ok_and(|m| regular(&m))
    })
}
fn apply(home: &Path, r: &Report, selected: HashSet<usize>) -> usize {
    let trash = home.join(kukylink::policy::TRASH);
    let mut moved = 0;
    for i in selected {
        let x = &r.rows[i];
        if safe(home, &x.keep)
            && safe(home, &x.file)
            && digest(&x.keep, x.size) == Some(x.hash)
            && digest(&x.file, x.size) == Some(x.hash)
            && (!trash.exists() || safe(home, &trash))
            && to_trash(&x.file, &trash).is_ok()
        {
            moved += 1
        }
    }
    moved
}
impl Report {
    fn summary(&self) -> String {
        let stats = self
            .stats
            .iter()
            .map(|(k, (n, b))| format!("{k} {n} ({})", human(*b)))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "{} arquivos. {} cópias idênticas ({}). {} ignorados por erro. {}",
            self.scanned,
            self.rows.len(),
            human(self.rows.iter().map(|x| x.size).sum()),
            self.skipped,
            stats
        )
    }
}
fn ask(text: String) -> Result<String, String> {
    let base = "https://mcp.kuky.solutions";
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(125))
        .build();
    let res = agent
        .post(&format!("{base}/drippy/chat"))
        .set("Origin", base)
        .set("Content-Type", "application/json")
        .send_string(&json!({"text":text}).to_string())
        .map_err(|_| "Drippy indisponível. Confira a conexão.")?;
    let v: Value =
        serde_json::from_reader(res.into_reader().take(65536)).map_err(|_| "Resposta inválida")?;
    v["reply"]
        .as_str()
        .map(str::to_owned)
        .ok_or("Sem resposta da Drippy".into())
}
impl Cleaner {
    pub fn call(&self, home: &Path, a: &Value) -> Result<Value, String> {
        let mut s = self.0.lock().unwrap();
        let action = a["action"].as_str().unwrap_or("status");
        if action != "status" && action != "cancel" && (s.busy || s.asking) {
            return Err("Aguarde a conclusão".into());
        }
        let this = self.clone();
        let home = home.to_owned();
        match action {
            "cancel" if s.cancel.is_some() => {
                s.cancel.as_ref().unwrap().store(true, Ordering::Relaxed);
                s.status = "Cancelando…".into();
            }
            "scan" if !s.review => {
                let cancel = Arc::new(AtomicBool::new(false));
                s.cancel = Some(cancel.clone());
                let scope = a["scope"].as_str().unwrap_or("todos").to_owned();
                s.busy = true;
                s.status = "Analisando neste aparelho…".into();
                s.selected.clear();
                s.report = Report::default();
                s.reply.clear();
                std::thread::spawn(move || {
                    let report = scan(&home, &scope, &cancel, |msg| {
                        let mut s = this.0.lock().unwrap();
                        s.status = msg;
                        s.rev += 1;
                    });
                    let mut s = this.0.lock().unwrap();
                    s.cancel = None;
                    if cancel.load(Ordering::Relaxed) {
                        s.status = "Análise cancelada".into()
                    } else {
                        s.status = report.summary();
                        s.report = report;
                    }
                    s.busy = false;
                    s.rev += 1;
                });
            }
            "ask" if !s.review => {
                let q = a["question"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(160)
                    .collect::<String>();
                let mut duplicates = BTreeMap::new();
                for x in &s.report.rows {
                    let key = Category::of(x.file.to_str().unwrap_or_default(), false).key();
                    *duplicates.entry(key).or_insert(0u64) += x.size;
                }
                let totals = duplicates
                    .iter()
                    .map(|(k, b)| format!("{k} {}", human(*b)))
                    .collect::<Vec<_>>()
                    .join(", ");
                let msg=format!("Kukylink, limpeza local. {q} Recomende prioridades em português. Só o usuário confirma a ida à lixeira. Cópias por tipo: {totals}. {}",s.report.summary());
                s.asking = true;
                s.reply = "Drippy está pensando…".into();
                std::thread::spawn(move || {
                    let answer = ask(msg).unwrap_or_else(|e| e);
                    let mut s = this.0.lock().unwrap();
                    s.reply = answer;
                    s.asking = false;
                    s.rev += 1;
                });
            }
            "swap" if !s.review => {
                let i = a["index"].as_u64().ok_or("Índice inválido")? as usize;
                let x = s.report.rows.get(i).ok_or("Item inválido")?;
                let (old, new) = (x.keep.clone(), x.file.clone());
                for row in &mut s.report.rows {
                    if row.keep == old {
                        row.keep = new.clone()
                    }
                }
                s.report.rows[i].file = old;
                s.selected.remove(&i);
            }
            "toggle" if !s.review => {
                let i = a["index"].as_u64().ok_or("Índice inválido")? as usize;
                if i >= s.report.rows.len() {
                    return Err("Item inválido".into());
                }
                if !s.selected.remove(&i) {
                    s.selected.insert(i);
                }
            }
            "all" if !s.review => s.selected = (0..s.report.rows.len()).collect(),
            "none" if !s.review => s.selected.clear(),
            "review" if !s.selected.is_empty() => s.review = true,
            "back" => s.review = false,
            "confirm" if s.review && a["rev"].as_u64() == Some(s.rev) => {
                s.review = false;
                s.busy = true;
                s.status = "Verificando cópias…".into();
                s.reply.clear();
                let report = std::mem::take(&mut s.report);
                let selected = std::mem::take(&mut s.selected);
                std::thread::spawn(move || {
                    let n = selected.len();
                    let m = apply(&home, &report, selected);
                    let mut s = this.0.lock().unwrap();
                    s.busy = false;
                    s.rev += 1;
                    s.status=format!("Na lixeira: {m} de {n}. {} ignorados por alteração ou erro. Restaure pela aba Lixeira.",n-m);
                });
            }
            "status" => (),
            _ => return Err("Ação inválida ou revisão vencida".into()),
        }
        if action != "status" {
            s.rev += 1
        }
        if action == "status" && a["rev"].as_u64() == Some(s.rev) {
            return Ok(json!({"same":true}));
        }
        let rows=s.report.rows.iter().enumerate().filter(|(i,_)|!s.review||s.selected.contains(i)).map(|(i,x)|json!({"index":i,"file":x.file,"keep":x.keep,"size":human(x.size),"checked":s.selected.contains(&i)})).collect::<Vec<_>>();
        Ok(
            json!({"rev":s.rev,"scanning":s.cancel.is_some(),"busy":s.busy||s.asking,"status":s.status,"review":s.review,"reply":s.reply,"rows":rows,"count":s.selected.len(),"size":human(s.selected.iter().map(|i|s.report.rows[*i].size).sum())}),
        )
    }
}
