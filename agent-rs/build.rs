fn main() {
    // The target triple picks this platform's binary in the update manifest.
    println!("cargo:rustc-env=KUKYLINK_TARGET={}", std::env::var("TARGET").unwrap());
    println!("cargo:rerun-if-env-changed=KUKYLINK_UPDATE_PUBKEY");
}
