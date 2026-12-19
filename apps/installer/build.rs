include!("../icon.rs");
// The installer carries the app inside itself. KL_PAYLOAD = path of the built kukylink-app.exe.
fn main() {
    windows_icon();
    println!("cargo:rerun-if-env-changed=KL_PAYLOAD");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("payload.bin");
    match std::env::var("KL_PAYLOAD") {
        Ok(p) => {
            println!("cargo:rerun-if-changed={p}");
            std::fs::copy(&p, &out).expect("KL_PAYLOAD");
        }
        Err(_) => std::fs::write(&out, b"").unwrap(),
    }
}
