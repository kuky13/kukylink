// Exercise the real signed channel as an old Windows client. Never runs the downloaded file.
#[path = "../src/releases.rs"]
mod releases;
const VERSION: &str = "0.2.0";

fn main() {
    let dir = std::env::temp_dir().join(format!("kl-channel-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let current = kl_core::releases::check(&dir, "").unwrap();
    println!("Current client: {current}");
    let old = releases::check(&dir, "").unwrap();
    assert_eq!(old["available"], true);
    let file = releases::check(&dir, old["version"].as_str().unwrap()).unwrap();
    println!("Verified {}", file["version"]);
    std::fs::remove_file(file["path"].as_str().unwrap()).unwrap();
    std::fs::remove_dir(dir).unwrap();
}
