use super::*;
use serde_json::json;

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn tmp(tag: &str) -> (Tmp, Workspace) {
    let d = std::env::temp_dir().join(format!("kl-ws-{tag}-{}-{}", std::process::id(), now_ms()));
    fs::create_dir_all(d.join("sub")).unwrap();
    fs::write(d.join("nota.txt"), "olá\nmundo\n").unwrap();
    fs::write(d.join(".env"), "SENHA=1").unwrap();
    fs::write(d.join("sub/a.md"), "linha um\nProcura AQUI\n").unwrap();
    let ws = Workspace::new(&d, true, true).unwrap();
    (Tmp(d), ws)
}
fn ok(ws: &Workspace, action: &str, a: Value) -> String {
    match ws.run(action, &a) { Ok(o) => o.output, Err(e) => panic!("{action}: {e}") }
}
fn fail(ws: &Workspace, action: &str, a: Value) -> String {
    match ws.run(action, &a) { Ok(o) => panic!("{action} deveria falhar: {}", o.output), Err(e) => e }
}

#[test]
fn list_and_read() {
    let (_t, ws) = tmp("lr");
    let l = ok(&ws, "list_directory", json!({}));
    assert!(l.starts_with("./ (3 itens)\n[D] sub/"), "{l}");
    assert!(l.contains("    nota.txt\t11 B\t"), "{l}");
    assert_eq!(ok(&ws, "read_file", json!({"path": "nota.txt"})), "olá\nmundo\n");
    assert_eq!(ok(&ws, "read_file", json!({"path": "nota.txt", "offset": 1, "limit": 5})), "[linhas 2-2 de 2]\nmundo\n");
}

#[test]
fn confinement_and_secrets() {
    let (_t, ws) = tmp("cs");
    assert!(fail(&ws, "read_file", json!({"path": "../../etc/passwd"})).contains("fora da pasta"));
    assert!(fail(&ws, "read_file", json!({"path": "/etc/passwd"})).contains("caminhos absolutos só no modo admin"));
    assert!(fail(&ws, "read_file", json!({"path": ".env"})).contains("credenciais"));
    assert!(!ok(&ws, "search_files", json!({"pattern": "*"})).contains(".env"));
    assert!(fail(&ws, "read_file", json!({"path": "nao.txt"})).starts_with("não existe"));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc", ws.root.join("fuga")).unwrap();
        assert!(fail(&ws, "list_directory", json!({"path": "fuga"})).contains("fora da pasta"));
    }
    assert!(ok(&ws.as_admin(), "file_info", json!({"path": ws.root.join("nota.txt").to_string_lossy()})).contains("\"tipo\":\"arquivo\""));
}

#[test]
fn search_and_grep() {
    let (_t, ws) = tmp("sg");
    assert_eq!(ok(&ws, "search_files", json!({"pattern": "**/*.MD"})), "sub/a.md");
    assert_eq!(ok(&ws, "grep", json!({"query": "procura"})), "sub/a.md:2: Procura AQUI");
    assert_eq!(ok(&ws, "grep", json!({"query": "procura", "case_sensitive": true})), "Nenhuma ocorrência.");
    assert_eq!(ok(&ws, "grep", json!({"query": "um$", "regex": true})), "sub/a.md:1: linha um");
}

#[test]
fn write_edit_move_delete() {
    let (_t, ws) = tmp("we");
    assert_eq!(ok(&ws, "write_file", json!({"path": "novo/x.txt", "content": "a a"})), "Criado: novo/x.txt (3 B)");
    assert!(fail(&ws, "edit_file", json!({"path": "novo/x.txt", "old_text": "a", "new_text": "b"})).contains("aparece 2 vezes"));
    assert_eq!(ok(&ws, "edit_file", json!({"path": "novo/x.txt", "old_text": "a", "new_text": "b", "replace_all": true})), "Editado: novo/x.txt (2 substituição)");
    assert_eq!(fs::read_to_string(ws.root.join("novo/x.txt")).unwrap(), "b b");
    assert!(fail(&ws, "move_path", json!({"from": "novo", "to": "sub"})).contains("já existe"));
    assert!(fail(&ws, "move_path", json!({"from": "novo", "to": "novo/dentro"})).contains("dentro dela mesma"));
    ok(&ws, "move_path", json!({"from": "novo/x.txt", "to": "y.txt"}));
    // two deletions of the same name keep both copies in the trash
    ok(&ws, "delete_path", json!({"path": "y.txt"}));
    fs::write(ws.root.join("y.txt"), "segundo").unwrap();
    let second = ok(&ws, "delete_path", json!({"path": "y.txt"}));
    assert!(second.starts_with("Enviado para a lixeira: .kukylink-lixeira/"), "{second}");
    let n: usize = fs::read_dir(ws.root.join(TRASH)).unwrap().flatten().map(|d| fs::read_dir(d.path()).unwrap().count()).sum();
    assert_eq!(n, 2);
    assert!(fail(&ws, "delete_path", json!({"path": "."})).contains("não é possível apagar"));
    let ro = Workspace { write: false, ..ws.clone() };
    assert_eq!(fail(&ro, "write_file", json!({"path": "z", "content": ""})), "edição desativada neste computador");
}

#[test]
fn big_file_offset_reads_stream() {
    let (_t, ws) = tmp("big");
    let mut s = String::new();
    for i in 0..200_000 { s.push_str(&format!("linha {i}\n")); }
    fs::write(ws.root.join("big.log"), &s).unwrap();
    assert_eq!(ok(&ws, "read_file", json!({"path": "big.log", "offset": 199_998, "limit": 10})), "[linhas 199999-200000 de 200000]\nlinha 199998\nlinha 199999\n");
    let head = ok(&ws, "read_file", json!({"path": "big.log"}));
    assert!(head.contains("[arquivo grande (") && head.contains("Use offset/limit"));
    fs::write(ws.root.join("bin.dat"), [1u8, 0, 2]).unwrap();
    assert!(fail(&ws, "read_file", json!({"path": "bin.dat"})).starts_with("arquivo binário (.dat, 3 B)"));
}

#[cfg(unix)]
#[test]
fn commands() {
    let (_t, ws) = tmp("cmd");
    assert_eq!(ok(&ws, "run_command", json!({"command": "echo oi; echo erro >&2; exit 3"})), "código de saída: 3\n--- saída ---\noi\n\n--- erros ---\nerro\n");
    // stdin is closed: a command waiting for input ends right away instead of hanging until the timeout
    let t = std::time::Instant::now();
    assert!(ok(&ws, "run_command", json!({"command": "cat"})).starts_with("código de saída: 0"));
    assert!(t.elapsed().as_secs() < 3);
    let dl = now_ms() as f64 + 5000.0 + 5000.0; // smallest limit: 5 s
    let t = std::time::Instant::now();
    let out = ok(&ws, "run_command", json!({"command": "sleep 30 & sleep 30", "deadline": dl}));
    assert!(out.starts_with("código de saída: tempo esgotado"), "{out}");
    assert!(t.elapsed().as_secs() < 9);
    let off = Workspace { commands: false, ..ws.clone() };
    assert_eq!(fail(&off, "run_command", json!({"command": "true"})), "comandos desativados neste computador");
}
