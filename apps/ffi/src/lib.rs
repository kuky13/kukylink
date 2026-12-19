//! JNI bridge for the Android app. Two functions only, everything else goes through the core's JSON API
//! (`App::call`), so the Kotlin side needs no generated bindings and the APK carries no extra runtime (no JNA).
//!
//! Kotlin side: `object Core { external fun init(dataDir: String, home: String, deviceName: String): String;
//! external fun call(method: String, args: String): String }` in package `solutions.kuky.kukylink`.
use jni::objects::{JObject, JString};
use jni::sys::jstring;
use jni::JNIEnv;
use kl_core::App;
use serde_json::{json, Value};
use std::sync::OnceLock;

static APP: OnceLock<App> = OnceLock::new();

/// Plain Rust entry points (also used by tests).
pub fn init(data_dir: &str, home: &str, device: &str) -> Value {
    // The agent's helpers read $HOME (trash outside the shared folder, "~" in admin mode). Android does not set it.
    if std::env::var_os("HOME").is_none() {
        std::env::set_var("HOME", home);
    }
    let app = APP.get_or_init(|| {
        let app = App::new(data_dir.into(), home.into(), device, "Android");
        // On the phone, commands start turned off (docs/apps/windows-android-linux.md, section 0). The owner can turn them on.
        let raw = kukylink::config::read_json(&app.agent.paths.conf).unwrap_or(json!({}));
        if raw.get("allow_commands").is_none() {
            let mut c = app.agent.conf();
            c.set("allow_commands", json!(false));
            let _ = c.save(&app.agent.paths);
        }
        app.agent.start();
        app
    });
    json!({"ok": true, "version": kl_core::VERSION, "paired": app.agent.status().paired})
}

pub fn call(method: &str, args: &str) -> Value {
    let Some(app) = APP.get() else { return json!({"ok": false, "error": "núcleo não iniciado"}) };
    let a: Value = serde_json::from_str(args).unwrap_or(json!({}));
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| app.call(method, &a))) {
        Ok(v) => v,
        Err(_) => json!({"ok": false, "error": "erro interno"}),
    }
}

fn jstr(env: &mut JNIEnv, s: &JString) -> String {
    env.get_string(s).map(Into::into).unwrap_or_default()
}

fn out(env: &mut JNIEnv, v: Value) -> jstring {
    env.new_string(v.to_string()).map(|s| s.into_raw()).unwrap_or(std::ptr::null_mut())
}

#[no_mangle]
pub extern "system" fn Java_solutions_kuky_kukylink_Core_init<'l>(mut env: JNIEnv<'l>, _this: JObject<'l>, data_dir: JString<'l>, home: JString<'l>, device: JString<'l>) -> jstring {
    let (d, h, n) = (jstr(&mut env, &data_dir), jstr(&mut env, &home), jstr(&mut env, &device));
    let v = std::panic::catch_unwind(|| init(&d, &h, &n)).unwrap_or_else(|_| json!({"ok": false, "error": "erro interno"}));
    out(&mut env, v)
}

#[no_mangle]
pub extern "system" fn Java_solutions_kuky_kukylink_Core_call<'l>(mut env: JNIEnv<'l>, _this: JObject<'l>, method: JString<'l>, args: JString<'l>) -> jstring {
    let (m, a) = (jstr(&mut env, &method), jstr(&mut env, &args));
    let v = call(&m, &a);
    out(&mut env, v)
}
