//! Kukylink desktop app (Windows and Linux): a clean file manager with the Kukylink agent inside.
//! All logic is in `kl-core`; this file only maps it to the Slint screens in ui/app.slint.
//!
//! Options:
//!   --captura ARQUIVO.png [--tela arquivos|lixeira|ia] [--tamanho 1280x800]
//!       draws one screen without a display (software renderer) and saves it as PNG. Used to check the design on a server.
//!   --pasta CAMINHO   start in this folder
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

slint::include_modules!();
mod clean;
mod platform;
mod tela;
mod cerebro_ui;

use kl_core::{fsops, App, Category, Entry, Sort};
use slint::{Model, ModelRc, SharedString, VecModel};
use std::cell::RefCell;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

#[derive(Clone, PartialEq)]
enum Mode {
    Dir,
    Search,
    Recent,
    Trash,
}

struct State {
    app: App,
    mode: Mode,
    dir: PathBuf,
    entries: Vec<Entry>,
    trash_original: Vec<Option<PathBuf>>,
    selected: BTreeSet<usize>,
    anchor: usize,
    clipboard: Vec<PathBuf>,
    cut: bool,
    sort: Sort,
    category: Option<Category>,
    query: String,
    toast_until: Option<Instant>,
    watched_ops: Vec<u64>,
    last_activity: usize,
    tz_offset_ms: i64,
}

fn data_dir() -> PathBuf {
    if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(kukylink::config::home).join("Kukylink").join("app")
    } else {
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|| kukylink::config::home().join(".config")).join("kukylink-app")
    }
}

fn hostname() -> String {
    if cfg!(windows) {
        return std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Computador".into());
    }
    std::fs::read_to_string("/etc/hostname").map(|s| s.trim().to_string()).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "Computador".into())
}

/// Local time offset from UTC in ms. Linux: `date +%z`. Windows: GetTimeZoneInformation (kernel32).
fn tz_offset_ms() -> i64 {
    #[cfg(unix)]
    {
        if let Ok(o) = std::process::Command::new("date").arg("+%z").output() {
            let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if s.len() == 5 {
                let sign = if s.starts_with('-') { -1 } else { 1 };
                let h: i64 = s[1..3].parse().unwrap_or(0);
                let m: i64 = s[3..5].parse().unwrap_or(0);
                return sign * (h * 60 + m) * 60_000;
            }
        }
        0
    }
    #[cfg(windows)]
    {
        #[repr(C)]
        struct SystemTime([u16; 8]);
        #[repr(C)]
        struct Tzi { bias: i32, standard_name: [u16; 32], standard_date: SystemTime, standard_bias: i32, daylight_name: [u16; 32], daylight_date: SystemTime, daylight_bias: i32 }
        extern "system" {
            fn GetTimeZoneInformation(tz: *mut Tzi) -> u32;
        }
        let mut tz: Tzi = unsafe { std::mem::zeroed() };
        let r = unsafe { GetTimeZoneInformation(&mut tz) };
        let bias = tz.bias + if r == 2 { tz.daylight_bias } else { 0 };
        -(bias as i64) * 60_000
    }
}

fn fmt_date(ms: i64, tz: i64) -> String {
    if ms <= 0 {
        return String::new();
    }
    let now = kukylink::util::now_ms() as i64 + tz;
    let t = ms + tz;
    let iso = kukylink::util::iso(t);
    if now.div_euclid(86_400_000) == t.div_euclid(86_400_000) {
        format!("hoje, {}", &iso[11..16])
    } else if now.div_euclid(86_400_000) - 1 == t.div_euclid(86_400_000) {
        format!("ontem, {}", &iso[11..16])
    } else {
        format!("{}/{}/{}", &iso[8..10], &iso[5..7], &iso[0..4])
    }
}

fn ext_label(e: &Entry) -> String {
    if e.is_dir {
        return String::new();
    }
    match e.name.rsplit_once('.') {
        Some((s, x)) if !s.is_empty() && x.len() <= 4 => x.to_uppercase(),
        _ => "ARQ".into(),
    }
}

/// Folders of the left column that exist on this computer.
fn places(app: &App) -> Vec<NavItem> {
    let h = &app.home;
    let mut v = vec![NavItem { label: "Recentes".into(), path: "recentes".into(), kind: "recent".into() }];
    v.push(NavItem { label: "Pasta pessoal".into(), path: h.to_string_lossy().as_ref().into(), kind: "folder".into() });
    for (label, names) in [("Área de trabalho", ["Desktop", "Área de Trabalho"]), ("Documentos", ["Documents", "Documentos"]), ("Downloads", ["Downloads", "Transferências"]), ("Imagens", ["Pictures", "Imagens"])] {
        if let Some(p) = names.iter().map(|n| h.join(n)).find(|p| p.is_dir()) {
            v.push(NavItem { label: label.into(), path: p.to_string_lossy().as_ref().into(), kind: "folder".into() });
        }
    }
    if let Some(w) = app.agent.workspace_path().filter(|w| w.is_dir()) {
        v.push(NavItem { label: "Pasta da IA".into(), path: w.to_string_lossy().as_ref().into(), kind: "ai".into() });
    }
    for d in disks() {
        v.push(NavItem { label: d.0.into(), path: d.1.to_string_lossy().as_ref().into(), kind: "disk".into() });
    }
    v.push(NavItem { label: "Lixeira".into(), path: "lixeira".into(), kind: "trash".into() });
    v
}

fn disks() -> Vec<(String, PathBuf)> {
    let mut v = vec![];
    if cfg!(windows) {
        for c in b'C'..=b'Z' {
            let p = PathBuf::from(format!("{}:\\", c as char));
            if p.exists() {
                v.push((format!("Disco {}:", c as char), p));
            }
        }
    } else {
        v.push(("Sistema (/)".to_string(), PathBuf::from("/")));
        let user = std::env::var("USER").unwrap_or_default();
        for base in [format!("/media/{user}"), "/mnt".to_string(), format!("/run/media/{user}")] {
            if let Ok(rd) = std::fs::read_dir(&base) {
                for d in rd.filter_map(Result::ok).filter(|d| d.path().is_dir()) {
                    v.push((d.file_name().to_string_lossy().into_owned(), d.path()));
                }
            }
        }
    }
    v
}

fn index_roots(app: &App) -> Vec<PathBuf> {
    let mut v = vec![app.home.clone()];
    if cfg!(windows) {
        for (_, d) in disks() {
            if !app.home.starts_with(&d) {
                v.push(d);
            }
        }
    }
    v
}

struct Ui {
    w: AppWindow,
    st: Rc<RefCell<State>>,
}

impl Ui {
    fn toast(&self, msg: &str) {
        self.w.set_toast(msg.into());
        self.st.borrow_mut().toast_until = Some(Instant::now() + Duration::from_millis(3200));
    }

    fn reload(&self) {
        let mut st = self.st.borrow_mut();
        let app = st.app.clone();
        let (title, info);
        st.trash_original.clear();
        match st.mode {
            Mode::Dir => {
                match app.list(&st.dir, st.sort, st.sort == Sort::Date || st.sort == Sort::Size, false) {
                    Ok(v) => st.entries = v,
                    Err(e) => {
                        st.entries = vec![];
                        drop(st);
                        self.toast(&format!("Não abriu: {e}"));
                        st = self.st.borrow_mut();
                    }
                }
                title = st.dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| st.dir.to_string_lossy().into_owned());
                info = format!("{}   ·   {} itens", st.dir.display(), st.entries.len());
            }
            Mode::Search | Mode::Recent => {
                st.entries = if st.mode == Mode::Recent { app.index.recent(200) } else { app.search(&st.query, st.category, 400) };
                app.mark_ai(&mut st.entries);
                let n = app.index.count();
                let idx = if app.index.building() { format!("ainda lendo os discos, {n} nomes até agora") } else { format!("{n} nomes conhecidos") };
                title = match (&st.mode, st.category) {
                    (Mode::Recent, _) => "Recentes".into(),
                    (_, Some(c)) if st.query.is_empty() => cat_label(c).into(),
                    _ => format!("Resultados para \"{}\"", st.query),
                };
                info = format!("{} resultados  ·  {idx}", st.entries.len());
            }
            Mode::Trash => {
                let items = fsops::list_trash(&app.trashes());
                st.trash_original = items.iter().map(|t| t.original.clone()).collect();
                st.entries = items.into_iter().map(|t| t.entry).collect();
                title = "Lixeira".into();
                info = format!("{} itens. Fica tudo aqui até você apagar de vez.", st.entries.len());
            }
        }
        st.selected.clear();
        drop(st);
        self.w.set_title_text(title.into());
        self.w.set_list_info(info.into());
        self.w.set_current_path(self.st.borrow().dir.to_string_lossy().as_ref().into());
        self.push_rows();
    }

    fn push_rows(&self) {
        let st = self.st.borrow();
        let show_parent = matches!(st.mode, Mode::Search | Mode::Recent);
        let rows: Vec<FileRow> = st.entries.iter().enumerate().map(|(i, e)| FileRow {
            name: e.name.as_str().into(),
            path: e.path.to_string_lossy().as_ref().into(),
            is_dir: e.is_dir,
            size: if e.is_dir { SharedString::new() } else { fsops::human(e.size).into() },
            date: fmt_date(e.modified, st.tz_offset_ms).into(),
            ext: ext_label(e).into(),
            ai: e.ai,
            selected: st.selected.contains(&i),
            sub: if st.mode == Mode::Trash {
                st.trash_original.get(i).cloned().flatten().map(|p| format!("de {}", p.parent().map(|x| x.display().to_string()).unwrap_or_default())).unwrap_or_default().into()
            } else if show_parent {
                e.path.parent().map(|p| p.display().to_string()).unwrap_or_default().into()
            } else {
                SharedString::new()
            },
        }).collect();
        self.w.set_files(ModelRc::new(VecModel::from(rows)));
        self.w.set_selected_count(st.selected.len() as i32);
        self.w.set_clipboard_count(st.clipboard.len() as i32);
    }

    fn go(&self, dir: PathBuf) {
        {
            let mut st = self.st.borrow_mut();
            st.mode = Mode::Dir;
            st.dir = dir;
            st.query.clear();
            st.category = None;
        }
        self.w.set_search_text("".into());
        self.w.set_category("".into());
        self.w.set_view("arquivos".into());
        self.reload();
    }

    fn selection(&self) -> Vec<PathBuf> {
        let st = self.st.borrow();
        st.selected.iter().filter_map(|&i| st.entries.get(i)).map(|e| e.path.clone()).collect()
    }

    fn submit(&self, id: u64) {
        self.st.borrow_mut().watched_ops.push(id);
    }

    /// Runs every 400 ms: agent status, approvals, activity, operations, toast.
    fn tick(&self) {
        if self.w.get_view() == "limpar" || self.w.get_busy() { self.clean("status",0); }
        let app = self.st.borrow().app.clone();
        let s = app.agent.status();
        self.w.set_paired(s.paired);
        self.w.set_connected(s.connected);
        self.w.set_paused(s.paused_until > 0);
        self.w.set_device_name(s.name.as_str().into());
        self.w.set_ai_status(if s.connected { "ligada" } else if s.paused_until > 0 { "pausada" } else if s.paired { "fora do ar" } else { "sem conta" }.into());
        let tz = self.st.borrow().tz_offset_ms;
        let detail = if s.paused_until > 0 {
            format!("Pausada até {}", &kukylink::util::iso(s.paused_until as i64 + tz)[11..16])
        } else if !s.paired {
            "Ligue este computador à sua conta Kukylink para o ChatGPT ou o Claude enxergarem a pasta da IA.".into()
        } else if !s.error.is_empty() && !s.connected {
            let mut e = s.error.clone();
            if let Some(c) = e.get_mut(0..1) { c.make_ascii_uppercase(); }
            format!("{e}.")
        } else if !s.connected {
            "Ligando ao site...".into()
        } else {
            format!("Mexe só em {}", s.workspace)
        };
        self.w.set_ai_detail(detail.into());
        self.w.set_workspace(s.workspace.as_str().into());
        self.w.set_allow_write(s.allow_write);
        self.w.set_allow_commands(s.allow_commands);
        self.w.set_ask_commands(s.approval != "always");
        self.w.set_admin_mode(s.admin.as_str().into());
        self.w.set_tela_mode(s.tela.as_str().into());
        self.w.set_tela_ativa(match s.tela_ativa { Some((true, _)) => "A IA está controlando a tela agora", Some((false, _)) => "A IA está vendo a tela agora", None => "" }.into());
        self.w.set_server(s.server.as_str().into());
        match &s.pairing {
            Some(p) if !s.paired || p.status != "ok" => {
                self.w.set_pair_code(p.code.as_str().into());
                self.w.set_pair_status(match p.status.as_str() {
                    "aguardando" => "Toque em Confirmar no site e aprove este código lá. Esta tela muda sozinha quando der certo.".to_string(),
                    "recusado" => "Você recusou no site. Se foi sem querer, peça outro código.".into(),
                    "expirado" => "Passaram 10 minutos e o código venceu. Peça outro.".into(),
                    o => o.to_string(),
                }.into());
            }
            _ => {
                self.w.set_pair_code("".into());
                self.w.set_pair_status("".into());
            }
        }
        let ap = app.agent.approvals();
        match ap.first() {
            Some(a) => {
                if self.w.get_approval_id() != a.id.as_str() {
                    self.w.window().request_redraw();
                }
                self.w.set_approval_id(a.id.as_str().into());
                self.w.set_approval_command(a.command.as_str().into());
                self.w.set_approval_cwd(a.cwd.as_str().into());
            }
            None => self.w.set_approval_id("".into()),
        }
        // Today's activity (the last 30).
        let act = app.agent.activity();
        let today = (kukylink::util::now_ms() as i64 + tz).div_euclid(86_400_000);
        let rows: Vec<ActRow> = act.iter().filter(|a| (a.at as i64 + tz).div_euclid(86_400_000) == today).take(30).map(|a| ActRow {
            id: a.id as i32,
            time: kukylink::util::iso(a.at as i64 + tz)[11..16].into(),
            text: a.summary.as_str().into(),
            ok: a.ok,
            can_undo: a.undo.is_some() && !a.undone,
            undone: a.undone,
        }).collect();
        let changed = act.len() != self.st.borrow().last_activity || self.w.get_activity().row_count() != rows.len()
            || rows.iter().zip(self.w.get_activity().iter()).any(|(a, b)| a.can_undo != b.can_undo || a.id != b.id);
        if changed {
            self.st.borrow_mut().last_activity = act.len();
            self.w.set_activity(ModelRc::new(VecModel::from(rows)));
        }
        // Operations: show running ones and the ones that just ended.
        let ops = app.ops.list();
        let watched = self.st.borrow().watched_ops.clone();
        let mut finished = false;
        let mut rows = vec![];
        for o in ops.iter().filter(|o| watched.contains(&o.id)) {
            use kl_core::ops::OpState::*;
            match &o.state {
                Queued | Running => rows.push(OpRow { label: o.label.as_str().into(), progress: if o.total > 0 { o.done as f32 / o.total as f32 } else { 0.0 }, state: if o.state == Queued { "na fila" } else { "em andamento" }.into() }),
                Done => finished = true,
                Failed(e) => {
                    finished = true;
                    self.toast(&format!("Parou no meio: {e}"));
                }
                Cancelled => finished = true,
            }
        }
        self.w.set_ops(ModelRc::new(VecModel::from(rows)));
        if finished {
            self.st.borrow_mut().watched_ops.retain(|id| ops.iter().any(|o| o.id == *id && matches!(o.state, kl_core::ops::OpState::Queued | kl_core::ops::OpState::Running)));
            self.reload();
        }
        let searching = matches!(self.st.borrow().mode, Mode::Search | Mode::Recent);
        if searching && app.index.building() {
            self.reload();
        }
        let expired = self.st.borrow().toast_until.is_some_and(|t| Instant::now() > t);
        if expired {
            self.st.borrow_mut().toast_until = None;
            self.w.set_toast("".into());
        }
    }
}

fn cat_label(c: Category) -> &'static str {
    match c {
        Category::Imagem => "Imagens",
        Category::Documento => "Documentos",
        Category::Video => "Vídeos",
        Category::Musica => "Músicas",
        Category::Compactado => "Compactados",
        Category::App => "Apps",
        Category::Pasta => "Pastas",
        Category::Outro => "Outros",
    }
}

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter().position(|x| x == name).and_then(|i| a.get(i + 1).cloned())
}

thread_local! {
    static AVISO: RefCell<Option<TelaAviso>> = const { RefCell::new(None) };
}

/// Windows: screen control through the Open Skydive engine, with the always-on-top notice while a session runs.
fn setup_tela(ui: &Rc<Ui>, app: &App) {
    if !cfg!(windows) {
        return;
    }
    ui.w.set_has_tela(true);
    let agent = app.agent.clone();
    let on_estado: tela::OnEstado = std::sync::Arc::new(move |estado: Option<bool>| {
        let agent = agent.clone();
        let _ = slint::invoke_from_event_loop(move || {
            AVISO.with(|cell| {
                let mut cell = cell.borrow_mut();
                match estado {
                    Some(controlar) => {
                        if cell.is_none() {
                            let Ok(a) = TelaAviso::new() else { return };
                            let ag = agent.clone();
                            a.on_parar(move || { ag.tela_parar(); });
                            *cell = Some(a);
                        }
                        if let Some(a) = cell.as_ref() {
                            a.set_controlar(controlar);
                            a.window().set_position(slint::LogicalPosition::new(24.0, 24.0));
                            let _ = a.show();
                        }
                    }
                    None => {
                        if let Some(a) = cell.as_ref() {
                            let _ = a.hide();
                        }
                    }
                }
            });
        });
    });
    app.agent.set_tela_backend(std::sync::Arc::new(tela::WinTela::new(on_estado)));
}

/// A panic in a worker thread used to close the app with no word. Now it leaves a line in falhas.log
/// (next to the settings) so the next bug report has something to read.
fn log_panics() {
    let file = data_dir().join("falhas.log");
    std::panic::set_hook(Box::new(move |info| {
        use std::io::Write;
        let _ = std::fs::create_dir_all(file.parent().unwrap_or(Path::new(".")));
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
            let _ = writeln!(f, "{} v{} {}", kukylink::util::iso(kukylink::util::now_ms() as i64), kl_core::VERSION, info);
        }
        eprintln!("{info}");
    }));
}

fn main() {
    log_panics();
    let capture = arg("--captura");
    let (cw, ch) = arg("--tamanho").and_then(|s| s.split_once('x').map(|(a, b)| (a.parse().unwrap_or(1280), b.parse().unwrap_or(800)))).unwrap_or((1280u32, 800u32));
    let window = capture.as_ref().map(|_| headless::install(cw, ch));

    let home = kukylink::config::home();
    let app = App::new(data_dir(), home.clone(), &hostname(), std::env::consts::OS);
    if app.agent.workspace_path().is_none() {
        let _ = app.agent.set_workspace(&home.join("Kukylink"));
    }
    app.agent.start();
    app.index.rebuild(index_roots(&app));

    let w = AppWindow::new().expect("janela");
    let start = arg("--pasta").map(PathBuf::from).unwrap_or_else(|| home.clone());
    let st = Rc::new(RefCell::new(State {
        app: app.clone(), mode: Mode::Dir, dir: start.clone(), entries: vec![], trash_original: vec![], selected: BTreeSet::new(), anchor: 0,
        clipboard: vec![], cut: false, sort: Sort::Name, category: None, query: String::new(), toast_until: None, watched_ops: vec![], last_activity: usize::MAX,
        tz_offset_ms: tz_offset_ms(),
    }));
    let ui = Rc::new(Ui { w: w.clone_strong(), st: st.clone() });
    w.set_nav(ModelRc::new(VecModel::from(places(&app))));
    clean::setup(&ui);
    platform::setup(&ui);
    setup_tela(&ui, &app);
    cerebro_ui::setup(&ui.w, &app, data_dir());
    ui.go(start);
    ui.tick();

    let u = ui.clone();
    w.on_navigate(move |p| {
        match p.as_str() {
            "lixeira" => {
                u.st.borrow_mut().mode = Mode::Trash;
                u.w.set_view("lixeira".into());
                u.reload();
            }
            "recentes" => {
                u.st.borrow_mut().mode = Mode::Recent;
                u.w.set_view("arquivos".into());
                u.reload();
            }
            p => u.go(PathBuf::from(p)),
        }
    });
    let u = ui.clone();
    w.on_select_row(move |i, ctrl| {
        {
            let mut st = u.st.borrow_mut();
            let i = i as usize;
            if ctrl {
                if !st.selected.remove(&i) {
                    st.selected.insert(i);
                }
            } else {
                st.selected.clear();
                st.selected.insert(i);
            }
            st.anchor = i;
        }
        u.push_rows();
    });
    let u = ui.clone();
    w.on_open_row(move |i| {
        let e = u.st.borrow().entries.get(i as usize).cloned();
        let Some(e) = e else { return };
        if u.st.borrow().mode == Mode::Trash {
            return;
        }
        if e.is_dir {
            u.go(e.path);
        } else if let Err(x) = fsops::open_system(&e.path) {
            u.toast(&x);
        }
    });
    w.set_app_version(kl_core::VERSION.into());
    let u = ui.clone();
    w.on_move_sel(move |d| {
        {
            let mut st = u.st.borrow_mut();
            let n = st.entries.len();
            if n == 0 {
                return;
            }
            let cur = if st.selected.is_empty() { if d > 0 { -1 } else { n as i64 } } else { st.anchor as i64 };
            let i = (cur + d as i64).clamp(0, n as i64 - 1) as usize;
            st.selected.clear();
            st.selected.insert(i);
            st.anchor = i;
        }
        u.push_rows();
    });
    let u = ui.clone();
    w.on_open_selected(move || {
        let i = u.st.borrow().selected.iter().next().copied();
        if let Some(i) = i {
            u.w.invoke_open_row(i as i32);
        }
    });
    let u = ui.clone();
    w.on_go_up(move || {
        let parent = u.st.borrow().dir.parent().map(Path::to_path_buf);
        if u.st.borrow().mode != Mode::Dir {
            let d = u.st.borrow().dir.clone();
            u.go(d);
        } else if let Some(p) = parent {
            u.go(p);
        }
    });
    let u = ui.clone();
    w.on_search_edited(move |t| {
        {
            let mut st = u.st.borrow_mut();
            st.query = t.to_string();
            st.mode = if t.trim().is_empty() && st.category.is_none() { Mode::Dir } else { Mode::Search };
        }
        u.w.set_view("arquivos".into());
        u.reload();
    });
    let u = ui.clone();
    w.on_set_category(move |c| {
        {
            let mut st = u.st.borrow_mut();
            st.category = Category::from_key(&c);
            st.mode = if st.category.is_none() && st.query.trim().is_empty() { Mode::Dir } else { Mode::Search };
        }
        u.w.set_category(c);
        u.reload();
    });
    let u = ui.clone();
    w.on_set_sort(move |s| {
        u.st.borrow_mut().sort = Sort::from_key(&s);
        u.w.set_sort(s);
        u.reload();
    });
    let u = ui.clone();
    w.on_do_copy(move || {
        let sel = u.selection();
        if sel.is_empty() {
            return;
        }
        let n = sel.len();
        {
            let mut st = u.st.borrow_mut();
            st.clipboard = sel;
            st.cut = false;
        }
        u.push_rows();
        u.toast(&if n == 1 { "Copiado. Abra a pasta de destino e toque em Colar.".to_string() } else { format!("{n} itens copiados. Abra a pasta de destino e toque em Colar.") });
    });
    let u = ui.clone();
    w.on_do_cut(move || {
        let sel = u.selection();
        if sel.is_empty() {
            return;
        }
        let n = sel.len();
        {
            let mut st = u.st.borrow_mut();
            st.clipboard = sel;
            st.cut = true;
        }
        u.push_rows();
        u.toast(&if n == 1 { "Recortado. Abra a pasta de destino e toque em Colar.".to_string() } else { format!("{n} itens recortados. Abra a pasta de destino e toque em Colar.") });
    });
    let u = ui.clone();
    w.on_do_paste(move || {
        let (srcs, cut, dir, mode) = {
            let st = u.st.borrow();
            (st.clipboard.clone(), st.cut, st.dir.clone(), st.mode.clone())
        };
        if srcs.is_empty() || mode != Mode::Dir {
            return;
        }
        let kind = if cut { kl_core::ops::OpKind::Move } else { kl_core::ops::OpKind::Copy };
        let id = u.st.borrow().app.ops.submit(kind, srcs, Some(dir));
        u.submit(id);
        if cut {
            u.st.borrow_mut().clipboard.clear();
        }
        u.tick();
    });
    let u = ui.clone();
    w.on_do_trash(move || {
        let sel = u.selection();
        if sel.is_empty() || u.st.borrow().mode == Mode::Trash {
            return;
        }
        let n = sel.len();
        let id = u.st.borrow().app.ops.submit(kl_core::ops::OpKind::Trash, sel, None);
        u.submit(id);
        u.toast(&if n == 1 { "Foi para a lixeira. Dá para restaurar de lá.".to_string() } else { format!("{n} itens foram para a lixeira. Dá para restaurar de lá.") });
    });
    let u = ui.clone();
    w.on_do_dialog(move |kind, text| {
        let app = u.st.borrow().app.clone();
        let r = match kind.as_str() {
            "mkdir" => fsops::new_folder(&u.st.borrow().dir.clone(), &text).map(|_| "Pasta criada".to_string()),
            "rename" => match u.selection().first() {
                Some(p) => fsops::rename(p, &text).map(|_| "Renomeado".to_string()),
                None => Err("Escolha um item primeiro".into()),
            },
            "server" => app.agent.set_server(&text).map(|_| "Servidor salvo".to_string()),
            _ => Ok(String::new()),
        };
        match r {
            Ok(m) => {
                u.w.set_dialog("".into());
                u.reload();
                u.toast(&m);
            }
            Err(e) => u.toast(&e),
        }
    });
    let u = ui.clone();
    w.on_restore(move |i| {
        let e = u.st.borrow().entries.get(i as usize).cloned();
        if let Some(e) = e {
            match fsops::restore(&e.path) {
                Ok(p) => u.toast(&format!("Restaurado em {}", p.display())),
                Err(x) => u.toast(&x),
            }
            u.reload();
        }
    });
    let u = ui.clone();
    w.on_purge(move |i| {
        let e = u.st.borrow().entries.get(i as usize).cloned();
        if let Some(e) = e {
            match fsops::purge(&e.path) {
                Ok(()) => u.toast("Apagado de vez"),
                Err(x) => u.toast(&x),
            }
            u.reload();
        }
    });
    let u = ui.clone();
    w.on_approve(move |id, ok| {
        u.st.borrow().app.agent.decide(&id, ok);
        u.toast(if ok { "Liberado. O comando vai rodar." } else { "Recusado. A IA recebe o não." });
        u.tick();
    });
    let u = ui.clone();
    w.on_undo(move |id| {
        let r = u.st.borrow().app.agent.undo(id as u64);
        match r {
            Ok(m) => u.toast(&m),
            Err(e) => u.toast(&e),
        }
        u.reload();
        u.tick();
    });
    let u = ui.clone();
    w.on_pause_toggle(move || {
        let a = u.st.borrow().app.agent.clone();
        if a.paused() {
            a.pause(0);
            u.toast("A IA voltou.");
        } else {
            a.pause(60);
            u.toast("A IA fica parada por 1 hora.");
        }
        u.tick();
    });
    let u = ui.clone();
    w.on_pair(move || {
        let a = u.st.borrow().app.agent.clone();
        match a.pair_start() {
            Ok(p) => {
                if let Err(e) = fsops::open_system(Path::new(&p.url)) {
                    u.toast(&format!("O navegador não abriu ({e}). Entre em {} e digite o código.", p.url.split('?').next().unwrap_or("")));
                }
            }
            Err(e) => u.toast(&format!("Não deu para pedir o código: {e}")),
        }
        u.tick();
    });
    w.on_credits(|| {
        let _ = fsops::open_system(Path::new("https://mcp.kuky.solutions/apps#creditos"));
    });
    let u = ui.clone();
    w.on_open_pair_url(move || {
        let pairing = u.st.borrow().app.agent.status().pairing;
        if let Some(p) = pairing {
            if let Err(e) = fsops::open_system(Path::new(&p.url)) {
                u.toast(&format!("O navegador não abriu ({e}). Entre em {} e digite o código.", p.url.split('?').next().unwrap_or("")));
            }
        }
    });
    let u = ui.clone();
    w.on_set_perm(move |k, v| {
        let r = u.st.borrow().app.agent.set_permission(&k, &v);
        match r {
            Ok(()) => u.toast("Salvo. Leva até 30 segundos para valer."),
            Err(e) => u.toast(&e),
        }
        u.tick();
    });
    let u = ui.clone();
    w.on_use_current_as_workspace(move || {
        let (app, dir) = (u.st.borrow().app.clone(), u.st.borrow().dir.clone());
        match app.agent.set_workspace(&dir) {
            Ok(()) => {
                u.w.set_nav(ModelRc::new(VecModel::from(places(&app))));
                u.toast("Agora a IA mexe nesta pasta.");
            }
            Err(e) => u.toast(&e),
        }
        u.tick();
    });
    let u = ui.clone();
    w.on_unpair(move || {
        u.st.borrow().app.agent.unpair();
        u.toast("Este computador saiu da conta. No site ele some quando você remover lá.");
        u.tick();
    });
    let u = ui.clone();
    w.on_refresh(move || u.reload());

    if let (Some(out), Some(win)) = (capture, window) {
        w.show().expect("janela");
        demo_for_capture(&ui, &arg("--tela").unwrap_or_default());
        headless::save(&win, &out, cw, ch);
        return;
    }

    let u = ui.clone();
    let timer = slint::Timer::default();
    timer.start(slint::TimerMode::Repeated, Duration::from_millis(400), move || u.tick());
    w.run().expect("janela");
    app.agent.stop();
}

/// Fills the screens with a sample state for the PNG capture (no network needed).
fn demo_for_capture(ui: &Ui, tela: &str) {
    match tela {
        "limpar" | "ajustes" => { ui.w.set_view(tela.into()); if tela=="limpar" { ui.clean("scan",0); while ui.w.get_busy() { std::thread::sleep(Duration::from_millis(10)); ui.clean("status",0); } } },
        "ia" => ui.w.set_view("ia".into()),
        "lixeira" => {
            ui.st.borrow_mut().mode = Mode::Trash;
            ui.w.set_view("lixeira".into());
            ui.reload();
        }
        "busca" => {
            let (app, dir) = (ui.st.borrow().app.clone(), ui.st.borrow().dir.clone());
            app.index.build_now(&[dir]);
            ui.w.set_search_text("re".into());
            ui.w.invoke_search_edited("re".into());
        }
        _ => {}
    }
    if std::env::var("KL_DEMO_APPROVAL").is_ok() {
        ui.w.set_approval_id("demo".into());
        ui.w.set_approval_command("npm run build".into());
        ui.w.set_approval_cwd(".".into());
    }
    let sel = ui.st.borrow().entries.len().min(2);
    if sel > 1 {
        ui.st.borrow_mut().selected.insert(1);
        ui.push_rows();
    }
}

mod headless {
    use slint::platform::software_renderer::{MinimalSoftwareWindow, RepaintBufferType};
    use slint::Rgb8Pixel;
    use slint::platform::{Platform, WindowAdapter};
    use slint::PhysicalSize;
    use std::rc::Rc;

    struct Headless(Rc<MinimalSoftwareWindow>);
    impl Platform for Headless {
        fn create_window_adapter(&self) -> Result<Rc<dyn WindowAdapter>, slint::PlatformError> {
            Ok(self.0.clone())
        }
    }

    pub fn install(w: u32, h: u32) -> Rc<MinimalSoftwareWindow> {
        let win = MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer);
        win.set_size(PhysicalSize::new(w, h));
        slint::platform::set_platform(Box::new(Headless(win.clone()))).expect("plataforma");
        win
    }

    pub fn save(win: &Rc<MinimalSoftwareWindow>, out: &str, w: u32, h: u32) {
        slint::platform::update_timers_and_animations();
        win.request_redraw();
        let mut buf = vec![Rgb8Pixel { r: 255, g: 255, b: 255 }; (w * h) as usize];
        win.draw_if_needed(|r| {
            r.render(&mut buf, w as usize);
        });
        let f = std::fs::File::create(out).expect("arquivo");
        let mut e = png::Encoder::new(std::io::BufWriter::new(f), w, h);
        e.set_color(png::ColorType::Rgb);
        e.set_depth(png::BitDepth::Eight);
        let mut wr = e.write_header().expect("png");
        let bytes: Vec<u8> = buf.iter().flat_map(|p| [p.r, p.g, p.b]).collect();
        wr.write_image_data(&bytes).expect("png");
        println!("captura salva: {out} ({w}x{h})");
    }
}
