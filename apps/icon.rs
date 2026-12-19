fn windows_icon() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") { return; }
    println!("cargo:rerun-if-changed=../assets/kukylink.ico");
    println!("cargo:rerun-if-changed=../assets/app.rc");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("icon.o");
    let result = std::process::Command::new("x86_64-w64-mingw32-windres")
        .current_dir("../assets").args(["--preprocessor=cpp","-i","app.rc","-O","coff","-o"])
        .arg(&out).status().expect("install binutils-mingw-w64-x86-64");
    assert!(result.success());
    println!("cargo:rustc-link-arg={}",out.display());
}
