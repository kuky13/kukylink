include!("../icon.rs");
fn main() {
    windows_icon();
    // EasyDex for Windows travels inside the app (KL_EASYDEX = path to EasyDex.exe); empty when absent.
    println!("cargo:rerun-if-env-changed=KL_EASYDEX");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("easydex.exe");
    let windows = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows");
    match std::env::var_os("KL_EASYDEX").filter(|_| windows) {
        Some(src) => { println!("cargo:rerun-if-changed={}", std::path::Path::new(&src).display()); std::fs::copy(&src, &out).expect("KL_EASYDEX"); }
        None => std::fs::write(&out, b"").unwrap(),
    }
    slint_build::compile_with_config("ui/app.slint", slint_build::CompilerConfiguration::new().with_style("fluent-light".into())).unwrap();
    #[cfg(any())]
    println!();
}
