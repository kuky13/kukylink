include!("../icon.rs");
fn main() {
    windows_icon();
    slint_build::compile_with_config("ui/app.slint", slint_build::CompilerConfiguration::new().with_style("fluent-light".into())).unwrap();
    #[cfg(any())]
    println!();
}
