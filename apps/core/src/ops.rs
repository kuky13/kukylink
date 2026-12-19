//! Background operation queue: copy, move and delete-to-trash run one at a time on a worker thread, with byte progress
//! the UI reads whenever it repaints. Each operation can be cancelled.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use crate::fsops;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpKind {
    Copy,
    Move,
    Trash,
}

impl OpKind {
    pub fn label(self) -> &'static str {
        match self {
            OpKind::Copy => "Copiando",
            OpKind::Move => "Movendo",
            OpKind::Trash => "Enviando para a lixeira",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpState {
    Queued,
    Running,
    Done,
    Failed(String),
    Cancelled,
}

#[derive(Clone, Debug)]
pub struct OpStatus {
    pub id: u64,
    pub kind: OpKind,
    pub label: String,
    pub done: u64,
    pub total: u64,
    pub state: OpState,
    /// Paths created by the operation (copies, moved items, items in the trash).
    pub results: Vec<PathBuf>,
}

struct Op {
    status: OpStatus,
    srcs: Vec<PathBuf>,
    dest: Option<PathBuf>,
    cancel: Arc<AtomicBool>,
}

#[derive(Default)]
struct Inner {
    ops: Vec<Op>,
    worker: bool,
}

#[derive(Clone)]
pub struct Queue {
    inner: Arc<(Mutex<Inner>, Condvar)>,
    next: Arc<AtomicU64>,
    /// Where deletions go: (shared folder of the agent, home folder).
    trash_for: Arc<dyn Fn(&Path) -> PathBuf + Send + Sync>,
}

impl Queue {
    pub fn new(trash_for: Arc<dyn Fn(&Path) -> PathBuf + Send + Sync>) -> Queue {
        Queue { inner: Arc::new((Mutex::new(Inner::default()), Condvar::new())), next: Arc::new(AtomicU64::new(1)), trash_for }
    }

    pub fn submit(&self, kind: OpKind, srcs: Vec<PathBuf>, dest: Option<PathBuf>) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let label = match (srcs.len(), srcs.first().and_then(|p| p.file_name())) {
            (1, Some(n)) => format!("{} {}", kind.label(), n.to_string_lossy()),
            (n, _) => format!("{} {n} itens", kind.label()),
        };
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap();
        g.ops.push(Op { status: OpStatus { id, kind, label, done: 0, total: 0, state: OpState::Queued, results: vec![] }, srcs, dest, cancel: Arc::new(AtomicBool::new(false)) });
        // Keep the list short: forget finished operations beyond the last 30.
        let finished = g.ops.iter().filter(|o| matches!(o.status.state, OpState::Done | OpState::Failed(_) | OpState::Cancelled)).count();
        if finished > 30 {
            let mut drop_n = finished - 30;
            g.ops.retain(|o| {
                if drop_n > 0 && matches!(o.status.state, OpState::Done | OpState::Failed(_) | OpState::Cancelled) {
                    drop_n -= 1;
                    false
                } else {
                    true
                }
            });
        }
        if !g.worker {
            g.worker = true;
            let q = self.clone();
            std::thread::Builder::new().name("kl-ops".into()).spawn(move || q.work()).ok();
        }
        cv.notify_all();
        id
    }

    pub fn cancel(&self, id: u64) {
        let g = self.inner.0.lock().unwrap();
        if let Some(o) = g.ops.iter().find(|o| o.status.id == id) {
            o.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn list(&self) -> Vec<OpStatus> {
        self.inner.0.lock().unwrap().ops.iter().map(|o| o.status.clone()).collect()
    }

    pub fn busy(&self) -> bool {
        self.inner.0.lock().unwrap().ops.iter().any(|o| matches!(o.status.state, OpState::Queued | OpState::Running))
    }

    /// Blocks until the queue is empty (tests).
    pub fn wait_idle(&self) {
        let (lock, cv) = &*self.inner;
        let mut g = lock.lock().unwrap();
        while g.ops.iter().any(|o| matches!(o.status.state, OpState::Queued | OpState::Running)) {
            g = cv.wait(g).unwrap();
        }
    }

    pub fn get(&self, id: u64) -> Option<OpStatus> {
        self.inner.0.lock().unwrap().ops.iter().find(|o| o.status.id == id).map(|o| o.status.clone())
    }

    fn set(&self, id: u64, f: impl FnOnce(&mut OpStatus)) {
        let (lock, cv) = &*self.inner;
        if let Some(o) = lock.lock().unwrap().ops.iter_mut().find(|o| o.status.id == id) {
            f(&mut o.status);
        }
        cv.notify_all();
    }

    fn work(&self) {
        loop {
            let next = {
                let (lock, cv) = &*self.inner;
                let mut g = lock.lock().unwrap();
                loop {
                    if let Some(o) = g.ops.iter_mut().find(|o| o.status.state == OpState::Queued) {
                        o.status.state = OpState::Running;
                        break (o.status.id, o.status.kind, o.srcs.clone(), o.dest.clone(), o.cancel.clone());
                    }
                    g = cv.wait(g).unwrap();
                }
            };
            let (id, kind, srcs, dest, cancel) = next;
            let total: u64 = if kind == OpKind::Trash { srcs.len() as u64 } else { srcs.iter().map(|s| fsops::measure(s).0).sum() };
            self.set(id, |s| s.total = total);
            let stop = || cancel.load(Ordering::Relaxed);
            let mut results = vec![];
            let mut failure = None;
            let done = AtomicU64::new(0);
            for src in &srcs {
                let mut prog = |n: u64| {
                    let d = done.fetch_add(n, Ordering::Relaxed) + n;
                    self.set(id, |s| s.done = d);
                };
                let r = match (kind, &dest) {
                    (OpKind::Copy, Some(d)) => fsops::copy_into(src, d, &mut prog, &stop),
                    (OpKind::Move, Some(d)) => fsops::move_into(src, d, &mut prog, &stop),
                    (OpKind::Trash, _) => fsops::to_trash(src, &(self.trash_for)(src)).inspect(|_| prog(1)),
                    _ => Err("sem destino".into()),
                };
                match r {
                    Ok(p) => results.push(p),
                    Err(e) => {
                        failure = Some(format!("{}: {e}", src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
                        break;
                    }
                }
            }
            self.set(id, |s| {
                s.results = results;
                s.state = match failure {
                    _ if stop() => OpState::Cancelled,
                    Some(e) => OpState::Failed(e),
                    None => OpState::Done,
                };
            });
        }
    }
}
