//! Instant name search: one background walk fills an in-memory index (folded names), then every keystroke filters it.
//! No database, no watcher yet: the index is rebuilt on demand (button "Atualizar" or when the app starts).
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};

use crate::fsops::{Category, Entry};
use kukylink::policy::skip_dir;
use kukylink::util::{fold, system_ms};

/// Walking stops at this many items (enough for a home folder; keeps RAM bounded, about 150 bytes per item).
pub const MAX_ITEMS: usize = 3_000_000;

struct Item {
    key: String,
    path: PathBuf,
    is_dir: bool,
    size: u64,
    modified: i64,
}

#[derive(Default)]
struct State {
    items: Vec<Item>,
}

#[derive(Clone, Default)]
pub struct Index {
    state: Arc<RwLock<State>>,
    building: Arc<AtomicBool>,
    seen: Arc<AtomicUsize>,
    generation: Arc<AtomicUsize>,
}

impl Index {
    pub fn new() -> Index {
        Index::default()
    }

    pub fn building(&self) -> bool {
        self.building.load(Ordering::Relaxed)
    }

    /// Items indexed so far (grows while building).
    pub fn count(&self) -> usize {
        if self.building() { self.seen.load(Ordering::Relaxed) } else { self.state.read().unwrap().items.len() }
    }

    /// Rebuilds in a background thread. A newer call makes the older walk stop.
    pub fn rebuild(&self, roots: Vec<PathBuf>) {
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let me = self.clone();
        self.building.store(true, Ordering::Relaxed);
        self.seen.store(0, Ordering::Relaxed);
        std::thread::Builder::new().name("kl-index".into()).spawn(move || {
            let mut items = Vec::with_capacity(1 << 14);
            for r in &roots {
                walk(r, &mut items, &me, gen, 0);
            }
            if me.generation.load(Ordering::SeqCst) == gen {
                items.shrink_to_fit();
                me.state.write().unwrap().items = items;
                me.building.store(false, Ordering::Relaxed);
            }
        }).ok();
    }

    /// Synchronous build (tests and small folders).
    pub fn build_now(&self, roots: &[PathBuf]) {
        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let mut items = vec![];
        for r in roots {
            walk(r, &mut items, self, gen, 0);
        }
        self.state.write().unwrap().items = items;
        self.building.store(false, Ordering::Relaxed);
    }

    /// Every word of `q` must be in the name (case and accents ignored). Names that start with the first word come first.
    /// `category` limits to one kind ("imagens", "documentos"...). An empty query with a category lists the newest of that kind.
    pub fn query(&self, q: &str, category: Option<Category>, limit: usize) -> Vec<Entry> {
        let words: Vec<String> = fold(q).split_whitespace().map(str::to_string).collect();
        if words.is_empty() && category.is_none() {
            return vec![];
        }
        let st = self.state.read().unwrap();
        let mut hits: Vec<(u8, &Item)> = st
            .items
            .iter()
            .filter(|it| words.iter().all(|w| it.key.contains(w.as_str())))
            .filter_map(|it| {
                let name = it.path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
                let cat = Category::of(&name, it.is_dir);
                if category.is_some_and(|c| c != cat) {
                    return None;
                }
                let rank = match words.first() {
                    Some(w) if it.key == *w => 0,
                    Some(w) if it.key.starts_with(w.as_str()) => 1,
                    _ => 2,
                };
                Some((rank, it))
            })
            .collect();
        if words.is_empty() {
            hits.sort_by(|a, b| b.1.modified.cmp(&a.1.modified));
        } else {
            hits.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.key.len().cmp(&b.1.key.len())).then(b.1.modified.cmp(&a.1.modified)));
        }
        hits.into_iter()
            .take(limit)
            .map(|(_, it)| {
                let name = it.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                Entry { category: Category::of(&name, it.is_dir), name, path: it.path.clone(), is_dir: it.is_dir, size: it.size, modified: it.modified, ai: false }
            })
            .collect()
    }
}

impl Index {
    /// Newest files (not folders) anywhere in the index: the "Recentes" screen.
    pub fn recent(&self, limit: usize) -> Vec<Entry> {
        let st = self.state.read().unwrap();
        let mut v: Vec<&Item> = st.items.iter().filter(|i| !i.is_dir).collect();
        v.sort_by(|a, b| b.modified.cmp(&a.modified));
        v.into_iter().take(limit).map(|it| {
            let name = it.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            Entry { category: Category::of(&name, false), name, path: it.path.clone(), is_dir: false, size: it.size, modified: it.modified, ai: false }
        }).collect()
    }
}

fn walk(dir: &Path, out: &mut Vec<Item>, idx: &Index, gen: usize, depth: usize) {
    if depth > 40 || out.len() >= MAX_ITEMS || idx.generation.load(Ordering::Relaxed) != gen {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut subdirs = vec![];
    for d in rd.filter_map(Result::ok) {
        let name = d.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = d.file_type() else { continue };
        // Symlinked folders are not followed (no loops, no double counting).
        let is_dir = ft.is_dir();
        if is_dir && (skip_dir(&name) || name == "AppData" || name == "$Recycle.Bin" || name == "Android") {
            continue;
        }
        let md = d.metadata().ok();
        out.push(Item {
            key: fold(&name),
            path: d.path(),
            is_dir,
            size: if is_dir { 0 } else { md.as_ref().map(|m| m.len()).unwrap_or(0) },
            modified: md.and_then(|m| m.modified().ok()).map(system_ms).unwrap_or(0),
        });
        if is_dir {
            subdirs.push(d.path());
        }
    }
    idx.seen.store(out.len(), Ordering::Relaxed);
    for s in subdirs {
        walk(&s, out, idx, gen, depth + 1);
    }
}
