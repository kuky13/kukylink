//! `EasyDex --probe`: opens the desktop of the paired phone without a window, times it and
//! closes it. Prints numbers and the log, which has no addresses.

use std::{
    sync::mpsc::channel,
    thread,
    time::{Duration, Instant},
};

use easydex_core::scrcpy::{self, Control};

use crate::{
    app::{self, Shared, lock},
    video::Frame,
    window,
};

pub fn run() -> Result<(), String> {
    let shared = Shared::new(|| {});
    let (_commands, received) = channel();
    let s = shared.clone();
    let started = Instant::now();
    let worker = thread::spawn(move || app::work(&s, &received, window::display(1920, 1080)));
    let next = |limit: Duration| {
        let end = Instant::now() + limit;
        while Instant::now() < end {
            if let Some(f) = lock(&shared.frame).take() {
                return Some((Instant::now(), f));
            }
            thread::sleep(Duration::from_micros(300));
        }
        None
    };
    let result = match next(Duration::from_secs(60)) {
        Some((at, first)) => {
            let ms = (at - started).as_millis();
            println!("first picture after {ms} ms, {}x{}", first.width, first.height);
            measure(&shared, &first, next);
            Ok(())
        }
        None => Err("no picture within 60 s".to_string()),
    };
    let closing = Instant::now();
    shared.quit();
    let _ = worker.join();
    println!("closed in {} ms", closing.elapsed().as_millis());
    println!("{}", shared.log.text());
    result
}

fn measure(shared: &Shared, first: &Frame, next: impl Fn(Duration) -> Option<(Instant, Frame)>) {
    // The desktop draws itself for a while.
    let settle = Instant::now();
    let mut work = vec![first.work];
    while settle.elapsed() < Duration::from_secs(6) {
        work.extend(next(Duration::from_millis(100)).map(|(_, f)| f.work));
    }
    work.sort();
    let ms = |d: Duration| d.as_secs_f64() * 1e3;
    println!(
        "{} pictures, decoding: median {:.1} ms, worst {:.1} ms",
        work.len(),
        ms(work[work.len() / 2]),
        ms(work[work.len() - 1])
    );
    // A right click on the empty desktop opens a menu; Escape closes it.
    let (x, y) = (first.width as f32 * 0.6, first.height as f32 * 0.4);
    for _ in 0..6 {
        while next(Duration::from_millis(400)).is_some() {}
        let sent = Instant::now();
        for (action, buttons) in [(scrcpy::DOWN, scrcpy::SECONDARY), (scrcpy::UP, 0)] {
            shared.send(Control::Touch {
                action,
                id: scrcpy::MOUSE,
                x,
                y,
                pressure: if buttons == 0 { 0.0 } else { 1.0 },
                button: scrcpy::SECONDARY,
                buttons,
            });
        }
        match next(Duration::from_secs(1)) {
            Some((at, f)) => println!(
                "click to picture: {:.0} ms, of which {:.1} ms on this PC",
                ms(at - sent),
                ms(at - f.arrived)
            ),
            None => println!("click to picture: nothing changed"),
        }
        thread::sleep(Duration::from_millis(500));
        for action in [scrcpy::DOWN, scrcpy::UP] {
            shared.send(Control::Key {
                action,
                code: 111,
                repeat: 0,
                meta: 0,
            });
        }
    }
}
