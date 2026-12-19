//! EasyDex for Windows: finds the phone on the Wi-Fi and shows its desktop in a window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod app;
#[cfg(windows)]
mod draw;
#[cfg(windows)]
mod extras;
#[cfg(windows)]
mod find;
#[cfg(windows)]
mod keys;
#[cfg(windows)]
mod probe;
#[cfg(windows)]
mod qr;
#[cfg(windows)]
mod store;
#[cfg(windows)]
mod video;
#[cfg(windows)]
mod window;

#[cfg(windows)]
fn main() {
    if let Err(e) = window::run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("EasyDex for PC runs on Windows only.");
}
