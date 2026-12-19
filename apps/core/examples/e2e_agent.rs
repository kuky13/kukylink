//! Helper for tests/e2e.mjs: runs the app core's embedded agent against a test server.
//! Usage: e2e_agent SERVER DATA_DIR WORKSPACE
//! Prints JSON lines: {"code":...} after pairing starts, {"connected":true} when online, {"approval":...} when it approves.
//! It also turns admin mode off right after connecting (a change made on the device) and reports allow_write changes.
//! Commands containing "aprovar-e2e" are approved on "screen", every other command is refused. Ends when stdin closes.
use kl_core::App;
use serde_json::json;
use std::io::Read;
use std::path::PathBuf;
use std::time::Duration;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (server, data, ws) = (&a[1], PathBuf::from(&a[2]), PathBuf::from(&a[3]));
    let app = App::new(data, ws.parent().unwrap().to_path_buf(), "e2e-app", "Linux (teste)");
    app.agent.set_server(server).unwrap();
    app.agent.set_workspace(&ws).unwrap();
    let p = app.agent.pair_start().expect("pair_start");
    println!("{}", json!({"code": p.code, "url": p.url}));
    let ag = app.agent.clone();
    std::thread::spawn(move || {
        let mut said = false;
        let mut write = None;
        loop {
            let s = ag.status();
            if s.connected && !said {
                println!("{}", json!({"connected": true, "name": s.name}));
                said = true;
                // A change made on the device: goes to the website on the next poll (settings_dirty).
                ag.set_permission("admin", "off").unwrap();
            }
            if write != Some(s.allow_write) {
                write = Some(s.allow_write);
                println!("{}", json!({"allow_write": s.allow_write, "dirty": ag.conf().dirty()}));
            }
            for x in ag.approvals() {
                let ok = x.command.contains("aprovar-e2e");
                ag.decide(&x.id, ok);
                println!("{}", json!({"approval": x.command, "approved": ok}));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    let _ = std::io::stdin().read_to_end(&mut vec![]);
    let s = app.agent.status();
    println!("{}", json!({"final": kl_core::status_json(&s), "activity": app.agent.activity().len()}));
}
