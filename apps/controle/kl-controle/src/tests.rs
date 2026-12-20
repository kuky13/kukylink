//! The bridge against the fake OS backends: nothing on this machine is captured or touched.

use super::*;
use openskydive_client_core::fakes;
use openskydive_client_core::privacy::{AxNode, TargetBinding};

const APP: TargetBinding = TargetBinding { pid: 4242, start_time: 1 };

fn full(mode: Mode) -> (Controle, fakes::FakeHandles) {
    let (b, h) = fakes::backends(None);
    (Controle::start("kukylink-test/0.1", b, mode, CaptureScope::FullScreen { display: 1 }, false, None).unwrap(), h)
}

fn call_tool(c: &mut Controle, name: &str, args: Value) -> Value {
    handle(c, &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})).unwrap()["result"].clone()
}

#[test]
fn drive_needs_consent() {
    let (b, _) = fakes::backends(None);
    let e = Controle::start("t", b, Mode::Drive, CaptureScope::FullScreen { display: 1 }, false, None).err();
    assert_eq!(e.as_deref(), Some("drive_needs_consent"));
}

#[test]
fn view_then_dry_run_plans_without_touching() {
    let (mut c, h) = full(Mode::DryRun);
    assert!(c.act(&["click 10 10".into()]).is_err(), "needs a frame first");
    let v = c.view().unwrap();
    assert_eq!(v.seq, 1);
    assert_eq!(&v.jpeg[..2], &[0xff, 0xd8], "a JPEG");
    let r = c.act(&["click 100 120".into(), "type \"oi\"".into()]).unwrap();
    assert_eq!(r.as_array().unwrap().len(), 2);
    assert_eq!(r[0]["observed"]["via"], json!("dry-run"));
    assert!(h.posted.borrow().is_empty(), "dry run posts nothing");
}

#[test]
fn guide_refuses_input() {
    let (mut c, h) = full(Mode::Guide);
    c.view().unwrap();
    let r = c.act(&["click 100 120".into()]).unwrap();
    assert!(r[0]["error"].is_string(), "{r}");
    assert!(h.posted.borrow().is_empty());
}

#[test]
fn background_acts_only_on_the_bound_app() {
    let (b, h) = fakes::backends(Some(APP));
    h.tree.borrow_mut().push(AxNode { role: "button".into(), title: Some("Buscar".into()), enabled: true, owner: Some(APP), rect: [600, 300, 80, 30], ..Default::default() });
    let scope = CaptureScope::Private { display: 1, binding: APP, name: "FixtureApp".into() };
    let mut c = Controle::start("t", b, Mode::Background, scope, false, None).unwrap();
    let v = c.view().unwrap();
    assert_eq!(v.elements.as_ref().unwrap()["elements"][0]["title"], json!("Buscar"));
    let r = c.act(&["open \"Notepad\"".into()]).unwrap();
    assert_eq!(r[0]["error"], json!("off_target_app"), "{r}");
}

#[test]
fn mcp_lists_and_calls_tools() {
    let (mut c, _) = full(Mode::DryRun);
    let init = handle(&mut c, &json!({"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}})).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], json!("kukylink-controle"));
    assert!(handle(&mut c, &json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).is_none());
    let list = handle(&mut c, &json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})).unwrap();
    assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 3);
    let seen = call_tool(&mut c, "tela_ver", json!({}));
    assert_eq!(seen["content"][0]["type"], json!("image"));
    let done = call_tool(&mut c, "tela_agir", json!({"linhas": ["move 5 5"]}));
    assert_eq!(done["isError"], json!(false), "{done}");
    let too_many: Vec<String> = (0..21).map(|_| "wait 0".into()).collect();
    assert_eq!(call_tool(&mut c, "tela_agir", json!({"linhas": too_many}))["isError"], json!(true));
    assert_eq!(call_tool(&mut c, "nada", json!({}))["isError"], json!(true));
}
