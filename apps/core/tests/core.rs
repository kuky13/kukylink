//! Core tests on a temporary folder: listing and sort, search, copy/move/trash with the queue, restore,
//! the AI's path confinement and secret-file rules (agent-rs policy), approvals and undo.
use kl_core::{fsops, ops::OpKind, App, Category, Sort};
use serde_json::json;
use std::fs;
use std::path::PathBuf;

fn tmp(tag: &str) -> PathBuf {
    let base = std::env::var("KL_TEST_TMP").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir());
    let d = base.join(format!("kl-core-{tag}-{}-{}", std::process::id(), kukylink::util::now_ms()));
    fs::create_dir_all(&d).unwrap();
    d
}

/// home/ (browsing root), home/Pasta IA (the agent's shared folder), data/ (agent files).
fn app(tag: &str) -> (App, PathBuf, PathBuf) {
    let root = tmp(tag);
    let home = root.join("home");
    let ws = home.join("Pasta IA");
    fs::create_dir_all(&ws).unwrap();
    // Workspace::new refuses the real home folder; HOME points elsewhere so "home" here is just a folder.
    let app = App::new(root.join("data"), home.clone(), "teste", "linux");
    app.agent.set_workspace(&ws).unwrap();
    (app, home, ws)
}

fn write(p: &PathBuf, s: &str) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, s).unwrap();
}

#[test]
fn listing_sorts_folders_first_and_by_key() {
    let (app, home, _) = app("list");
    write(&home.join("b.txt"), "12345");
    write(&home.join("Ação.pdf"), "1");
    write(&home.join("c.mp3"), "123");
    write(&home.join(".oculto"), "x");
    fs::create_dir(home.join("zeta")).unwrap();
    let names = |s, d| app.list(&home, s, d, false).unwrap().into_iter().map(|e| e.name).collect::<Vec<_>>();
    assert_eq!(names(Sort::Name, false), ["Pasta IA", "zeta", "Ação.pdf", "b.txt", "c.mp3"]);
    assert_eq!(names(Sort::Size, true), ["zeta", "Pasta IA", "b.txt", "c.mp3", "Ação.pdf"]);
    assert!(app.list(&home, Sort::Name, false, true).unwrap().iter().any(|e| e.name == ".oculto"));
    let pdf = app.list(&home, Sort::Name, false, false).unwrap().into_iter().find(|e| e.name == "Ação.pdf").unwrap();
    assert_eq!(pdf.category, Category::Documento);
}

#[test]
fn search_is_instant_accent_insensitive_and_skips_trash() {
    let (app, home, ws) = app("search");
    write(&home.join("Documentos/Relatório Anual 2026.pdf"), "x");
    write(&home.join("Fotos/praia.jpg"), "x");
    write(&home.join("node_modules/relatorio.js"), "x");
    write(&ws.join(".kukylink-lixeira/20260101T000000/relatorio velho.pdf"), "x");
    app.index.build_now(&[home.clone()]);
    let hits = app.search("relatorio", None, 50);
    assert_eq!(hits.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["Relatório Anual 2026.pdf"]);
    assert_eq!(app.search("anual rel", None, 50).len(), 1, "every word must match, in any order");
    assert_eq!(app.search("", Some(Category::Imagem), 50)[0].name, "praia.jpg");
    assert!(app.search("praia", Some(Category::Documento), 50).is_empty());
    let t = std::time::Instant::now();
    for _ in 0..100 {
        app.search("a", None, 300);
    }
    assert!(t.elapsed().as_millis() < 2000);
}

#[test]
fn copy_move_trash_restore_through_the_queue() {
    let (app, home, _) = app("ops");
    let a = home.join("A");
    let b = home.join("B");
    write(&a.join("sub/um.txt"), &"1".repeat(3000));
    write(&a.join("dois.txt"), "2");
    fs::create_dir_all(&b).unwrap();
    // copy a folder: progress counts every byte
    let id = app.ops.submit(OpKind::Copy, vec![a.clone()], Some(b.clone()));
    app.ops.wait_idle();
    let st = app.ops.get(id).unwrap();
    assert_eq!(st.state, kl_core::ops::OpState::Done, "{st:?}");
    assert_eq!((st.done, st.total), (3001, 3001));
    assert_eq!(fs::read_to_string(b.join("A/sub/um.txt")).unwrap().len(), 3000);
    // copy again: the name is kept free
    app.ops.submit(OpKind::Copy, vec![a.join("dois.txt")], Some(b.join("A")));
    app.ops.wait_idle();
    assert!(b.join("A/dois (2).txt").exists());
    // a folder never goes into itself
    let id = app.ops.submit(OpKind::Move, vec![a.clone()], Some(a.join("sub")));
    app.ops.wait_idle();
    assert!(matches!(app.ops.get(id).unwrap().state, kl_core::ops::OpState::Failed(_)));
    // move
    app.ops.submit(OpKind::Move, vec![a.join("dois.txt")], Some(b.clone()));
    app.ops.wait_idle();
    assert!(!a.join("dois.txt").exists() && b.join("dois.txt").exists());
    // rename and new folder
    let r = fsops::rename(&b.join("dois.txt"), "três.txt").unwrap();
    assert!(r.ends_with("três.txt"));
    assert!(fsops::rename(&r, "a/b").is_err());
    fsops::new_folder(&b, "Nova").unwrap();
    assert!(fsops::new_folder(&b, "Nova").is_err());
    // trash (outside the shared folder: home trash) and restore to the same place
    app.ops.submit(OpKind::Trash, vec![r.clone()], None);
    app.ops.wait_idle();
    assert!(!r.exists());
    let items = fsops::list_trash(&app.trashes());
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].original.as_deref(), Some(r.as_path()));
    assert!(items[0].entry.path.starts_with(home.join(".kukylink-lixeira")));
    let back = fsops::restore(&items[0].entry.path).unwrap();
    assert_eq!(back, r);
    assert!(fsops::list_trash(&app.trashes()).is_empty());
    // purge only works inside a trash
    assert!(fsops::purge(&b.join("A")).is_err());
}

#[test]
fn ai_stays_in_its_folder_and_never_reads_secrets() {
    let (app, home, ws) = app("policy");
    write(&ws.join("nota.txt"), "olá");
    write(&ws.join(".env"), "SENHA=1");
    write(&ws.join("chaves/id_ed25519"), "k");
    write(&home.join("fora.txt"), "segredo");
    let tool = |action: &str, args: serde_json::Value| app.call("tool", &json!({"action": action, "args": args}));
    let r = tool("read_file", json!({"path": "nota.txt"}));
    assert_eq!(r["ok"], json!(true));
    assert!(r["output"].as_str().unwrap().contains("olá"), "{r}");
    let r = tool("read_file", json!({"path": ".env"}));
    assert_eq!(r["ok"], json!(false), "{r}");
    // the payload's own ok is what the AI sees
    for p in [".env", "chaves/id_ed25519", "../fora.txt", "/etc/passwd"] {
        let ws_ = app.agent.workspace().unwrap();
        let out = app.agent.execute(&ws_, "read_file", &json!({"path": p}), "");
        assert_eq!(out["ok"], json!(false), "{p} should be refused: {out}");
    }
    let listing = app.agent.execute(&app.agent.workspace().unwrap(), "list_directory", &json!({"path": "."}), "");
    assert!(listing["output"].as_str().unwrap().contains("nota.txt"));
    // write permission off: the AI cannot write, the change syncs as "dirty"
    app.agent.set_permission("allow_write", "false").unwrap();
    let out = app.agent.execute(&app.agent.workspace().unwrap(), "write_file", &json!({"path": "x.txt", "content": "y"}), "");
    assert_eq!(out["ok"], json!(false));
    assert!(app.agent.conf().dirty());
}

#[test]
fn activity_undo_for_write_edit_move_delete() {
    let (app, _home, ws) = app("undo");
    write(&ws.join("doc.txt"), "versão 1");
    let run = |action: &str, args: serde_json::Value| app.agent.execute(&app.agent.workspace().unwrap(), action, &args, "");
    assert_eq!(run("write_file", json!({"path": "doc.txt", "content": "versão 2"}))["ok"], json!(true));
    assert_eq!(run("write_file", json!({"path": "novo.txt", "content": "n"}))["ok"], json!(true));
    assert_eq!(run("move_path", json!({"from": "novo.txt", "to": "pasta/novo.txt"}))["ok"], json!(true));
    write(&ws.join("apagar.txt"), "a");
    assert_eq!(run("delete_path", json!({"path": "apagar.txt"}))["ok"], json!(true));
    let act = app.agent.activity();
    assert_eq!(act.len(), 4);
    assert!(act.iter().all(|a| a.undo.is_some()), "{act:?}");
    // badge: the AI touched these
    let mut list = app.list(&ws, Sort::Name, false, false).unwrap();
    app.mark_ai(&mut list);
    assert!(list.iter().find(|e| e.name == "doc.txt").unwrap().ai);
    // undo in reverse order
    for a in &act {
        app.agent.undo(a.id).unwrap();
    }
    assert_eq!(fs::read_to_string(ws.join("doc.txt")).unwrap(), "versão 1");
    assert!(ws.join("apagar.txt").exists());
    assert!(!ws.join("pasta/novo.txt").exists() && !ws.join("novo.txt").exists());
    assert!(app.agent.undo(act[0].id).is_err(), "twice is refused");
    // the deleted file's origin was recorded, so the Lixeira can restore AI deletions too
    run("delete_path", json!({"path": "apagar.txt"}));
    let t = fsops::list_trash(&app.trashes());
    let it = t.iter().find(|i| i.entry.name == "apagar.txt").unwrap();
    assert_eq!(it.original.as_deref(), Some(ws.join("apagar.txt").as_path()));
    // history survives a restart
    let again = kl_core::Agent::new(app.agent.paths.dir.clone(), "teste", "linux");
    assert_eq!(again.activity().len(), 5);
}

#[test]
fn commands_wait_for_local_approval() {
    let (app, _home, ws) = app("approve");
    let ws_ = app.agent.workspace().unwrap();
    assert_eq!(ws_.approval, "ask");
    let (a2, w2) = (app.agent.clone(), ws_.clone());
    let t = std::thread::spawn(move || a2.execute(&w2, "run_command", &json!({"command": "echo aprovado"}), "job-1"));
    let mut waited = 0;
    while app.agent.approvals().is_empty() && waited < 100 {
        std::thread::sleep(std::time::Duration::from_millis(20));
        waited += 1;
    }
    assert_eq!(app.agent.approvals()[0].command, "echo aprovado");
    assert!(app.agent.decide("job-1", true));
    let out = t.join().unwrap();
    assert!(out["output"].as_str().unwrap().contains("aprovado"), "{out}");
    let (a3, w3) = (app.agent.clone(), ws_);
    let t = std::thread::spawn(move || a3.execute(&w3, "run_command", &json!({"command": "echo nao"}), "job-2"));
    while app.agent.approvals().is_empty() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    app.agent.decide("job-2", false);
    assert_eq!(t.join().unwrap()["ok"], json!(false));
    let _ = ws;
    // pause: nothing runs
    app.agent.pause(60);
    assert!(app.agent.status().paused_until > 0);
    let out = app.agent.execute(&app.agent.workspace().unwrap(), "list_directory", &json!({}), "");
    assert_eq!(out["ok"], json!(false));
    app.agent.pause(0);
}

#[test]
fn json_api_round_trip() {
    let (app, home, _) = app("json");
    write(&home.join("x.txt"), "x");
    let r = app.call("list", &json!({"path": home, "sort": "nome"}));
    assert_eq!(r["ok"], json!(true));
    assert!(r["entries"].as_array().unwrap().iter().any(|e| e["name"] == "x.txt" && e["size_text"] == "1 B"));
    assert_eq!(app.call("nada", &json!({}))["ok"], json!(false));
    assert_eq!(app.call("status", &json!({}))["paired"], json!(false));
    assert_eq!(app.call("set_permission", &json!({"key": "admin", "value": "x"}))["ok"], json!(false));
    assert_eq!(fsops::human(1536), "1,5 KB");
    assert_eq!(fsops::parse_stamp("20261219T101500"), Some(1_797_675_300_000));
}
