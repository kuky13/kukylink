use kl_core::{clean::Cleaner, fsops};
use serde_json::{json, Value};
use std::{fs, thread, time::Duration};

#[test]
fn cleanup_requires_review_and_validates_both_files() {
    let dir = std::env::temp_dir().join(format!(
        "kl-clean-{}-{}",
        std::process::id(),
        kukylink::util::now_ms()
    ));
    fs::create_dir(&dir).unwrap();
    let c = Cleaner::default();
    let act = |a: Value| c.call(&dir, &a);
    let wait = || {
        for _ in 0..300 {
            let r = act(json!({})).unwrap();
            if r["busy"] == false {
                return r;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("timeout")
    };
    for f in ["a.jpg", "b.jpg", "c.jpg", "a.mp4", ".secret.jpg"] {
        fs::write(dir.join(f), "abc").unwrap()
    }
    fs::write(dir.join("different.jpg"), "xyz").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(dir.join("a.jpg"), dir.join("link.jpg")).unwrap();
    let scan = || {
        act(json!({"action":"scan","scope":"imagens"})).unwrap();
        wait()
    };
    let r = scan();
    assert_eq!(r["rows"].as_array().unwrap().len(), 2);
    assert_eq!(r["count"], 0);
    let swapped = act(json!({"action":"swap","index":0})).unwrap();
    assert_eq!(swapped["rows"][1]["keep"], r["rows"][0]["file"]);
    act(json!({"action":"swap","index":0})).unwrap();
    assert!(act(json!({"action":"confirm","rev":r["rev"]})).is_err());
    assert!(act(json!({"action":"review"})).is_err());
    act(json!({"action":"all"})).unwrap();
    act(json!({"action":"toggle","index":1})).unwrap();
    let review = || act(json!({"action":"review"})).unwrap();
    let confirm = |r: &Value| act(json!({"action":"confirm","rev":r["rev"]}));
    let v = review();
    assert_eq!(v["rows"].as_array().unwrap().len(), 1);
    assert!(act(json!({"action":"all"})).is_err());
    act(json!({"action":"back"})).unwrap();
    let v2 = review();
    assert!(confirm(&v).is_err());
    confirm(&v2).unwrap();
    wait();
    assert!(
        dir.join("a.jpg").exists() && dir.join("c.jpg").exists() && !dir.join("b.jpg").exists()
    );
    let trash = fsops::list_trash(&[dir.join(kukylink::policy::TRASH)]);
    assert_eq!(trash.len(), 1);
    fsops::restore(&trash[0].entry.path).unwrap();
    assert!(dir.join("b.jpg").exists());
    for path in ["a.jpg", "b.jpg"] {
        scan();
        act(json!({"action":"all"})).unwrap();
        let v = review();
        fs::write(dir.join(path), "xyz").unwrap();
        confirm(&v).unwrap();
        wait();
        assert!(dir.join("b.jpg").exists());
        if path == "a.jpg" {
            assert!(dir.join("c.jpg").exists());
        }
        fs::write(dir.join(path), "abc").unwrap();
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
#[ignore = "Optional live check of the public Drippy service, with no access to real files"]
fn drippy_demo() {
    let c = Cleaner::default();
    let path = std::path::Path::new("unused");
    c.call(path,&json!({"action":"ask","question":"Como revisar as duplicatas no Kukylink antes de mover para a lixeira?"})).unwrap();
    for _ in 0..135 {
        thread::sleep(Duration::from_secs(1));
        let r = c.call(path, &json!({})).unwrap();
        if r["busy"] == false {
            println!("{}", r["reply"]);
            assert!(!r["reply"].as_str().unwrap().contains("indisponível"));
            return;
        }
    }
    panic!("timeout");
}

#[test]
fn batch_keeps_one_per_group_and_restores_same_names() {
    let home = std::env::temp_dir().join(format!(
        "kl-batch-{}-{}",
        std::process::id(),
        kukylink::util::now_ms()
    ));
    fs::create_dir(&home).unwrap();
    for folder in ["Downloads", "Pictures", "Backup"] {
        fs::create_dir(home.join(folder)).unwrap();
        for name in ["imagem.png", "relatório.pdf", "vídeo.mp4"] {
            fs::write(home.join(folder).join(name), name).unwrap();
        }
    }
    let clean = Cleaner::default();
    let run = |a: Value| {
        let mut r = clean.call(&home, &a).unwrap();
        for _ in 0..300 {
            if r["busy"] == false {
                return r;
            }
            thread::sleep(Duration::from_millis(10));
            r = clean.call(&home, &json!({})).unwrap();
        }
        panic!("timeout");
    };
    let report = run(json!({"action":"scan"}));
    assert_eq!(report["rows"].as_array().unwrap().len(), 6);
    assert!(report["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| !r["keep"].as_str().unwrap().contains("Downloads")));
    run(json!({"action":"all"}));
    let review = run(json!({"action":"review"}));
    assert_eq!(review["count"], 6);
    run(json!({"action":"confirm","rev":review["rev"]}));
    let trash = fsops::list_trash(&[home.join(kukylink::policy::TRASH)]);
    assert_eq!(trash.len(), 6);
    assert_eq!(run(json!({"action":"scan"}))["rows"], json!([]));
    for item in trash {
        let original = item.original.unwrap();
        assert_eq!(fsops::restore(&item.entry.path).unwrap(), original);
        assert_eq!(
            fs::read_to_string(&original).unwrap(),
            original.file_name().unwrap().to_str().unwrap()
        );
    }
    fs::remove_dir_all(home).unwrap();
}
