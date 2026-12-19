//! The one window, its mouse and its keyboard.

use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc,
        mpsc::{Sender, channel},
    },
    thread,
};

use easydex_core::scrcpy::{self, Control, Display};
use windows::{
    Win32::{
        Foundation::*,
        Graphics::{Dwm::*, Gdi::*},
        System::{
            LibraryLoader::GetModuleHandleW,
            Threading::{CreateMutexW, WaitForSingleObject},
        },
        UI::{HiDpi::*, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
    core::{BOOL, PCWSTR, Result, w},
};

use crate::{
    app::{self, Command, Screen, Shared, lock},
    draw::Gfx,
    keys, probe,
};

const CLASS: PCWSTR = w!("EasyDexWindow");
const CHANGED: u32 = WM_APP;

struct Ui {
    hwnd: HWND,
    shared: Arc<Shared>,
    commands: Sender<Command>,
    gfx: RefCell<Option<Gfx>>,
    code: RefCell<String>,
    /// Where the window was before it went full screen.
    windowed: Cell<Option<WINDOWPLACEMENT>>,
    buttons: Cell<u32>,
    /// Keys the phone believes are down: virtual key and Android code.
    pressed: RefCell<Vec<(u32, u32)>>,
}

pub fn run() -> std::result::Result<(), String> {
    if std::env::args().nth(1).as_deref() == Some("--probe") {
        return probe::run();
    }
    unsafe { open() }.map_err(|e| e.to_string())
}

/// What the phone is asked for: this monitor's size, up to Full HD.
pub fn display(width: i32, height: i32) -> Display {
    let (w, h) = (width.max(1) as f64, height.max(1) as f64);
    let scale = (1920.0 / w).min(1200.0 / h).min(1.0);
    Display {
        width: (w * scale).round() as u32,
        height: (h * scale).round() as u32,
        dpi: 160,
        fps: 60,
        bitrate: 16_000_000,
    }
    .sanitized()
}

unsafe fn open() -> Result<()> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        // A second copy would open a second desktop. The first may still be closing one.
        let only = CreateMutexW(None, false, w!("Local\\EasyDexOnlyOne"))?;
        if WaitForSingleObject(only, 0) == WAIT_TIMEOUT {
            if let Ok(other) = FindWindowW(CLASS, PCWSTR::null())
                && IsWindowVisible(other).as_bool()
            {
                let _ = ShowWindow(other, if IsIconic(other).as_bool() { SW_RESTORE } else { SW_SHOW });
                let _ = SetForegroundWindow(other);
                return Ok(());
            }
            if WaitForSingleObject(only, 30_000) == WAIT_TIMEOUT {
                return Ok(());
            }
        }

        let module = GetModuleHandleW(None)?;
        let class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(message),
            hInstance: module.into(),
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            lpszClassName: CLASS,
            ..Default::default()
        };
        if RegisterClassExW(&class) == 0 {
            return Err(windows::core::Error::from_thread());
        }
        let (sw, sh) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let (ww, wh) = (sw * 3 / 4, sh * 3 / 4);
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS,
            w!("EasyDex"),
            WS_OVERLAPPEDWINDOW,
            (sw - ww) / 2,
            (sh - wh) / 2,
            ww,
            wh,
            None,
            None,
            Some(module.into()),
            None,
        )?;
        let dark = BOOL(1);
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&raw const dark).cast(),
            size_of::<BOOL>() as u32,
        );

        let raw = hwnd.0 as isize;
        let shared = Shared::new(move || {
            let _ = PostMessageW(Some(HWND(raw as _)), CHANGED, WPARAM(0), LPARAM(0));
        });
        let (commands, received) = channel();
        // Lives as long as the window, which is as long as the program.
        let ui: &'static Ui = Box::leak(Box::new(Ui {
            hwnd,
            shared: shared.clone(),
            commands,
            gfx: RefCell::default(),
            code: RefCell::default(),
            windowed: Cell::new(None),
            buttons: Cell::new(0),
            pressed: RefCell::default(),
        }));
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, ui as *const Ui as isize);
        // Copy on one side, paste on the other; files dropped here go to the phone.
        let _ = windows::Win32::System::DataExchange::AddClipboardFormatListener(hwnd);
        windows::Win32::UI::Shell::DragAcceptFiles(hwnd, true);
        let _ = ShowWindow(hwnd, SW_SHOW);
        let size = display(sw, sh);
        let worker = thread::spawn(move || app::work(&shared, &received, size));

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        // The window is gone, and the desktop on the phone is being put away.
        let _ = worker.join();
        Ok(())
    }
}

unsafe extern "system" fn message(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        let ui = (GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Ui).as_ref();
        if let Some(ui) = ui
            && ui.handle(msg, wp, lp)
        {
            return LRESULT(0);
        }
        DefWindowProcW(hwnd, msg, wp, lp)
    }
}

fn held(key: VIRTUAL_KEY) -> bool {
    unsafe { GetKeyState(key.0 as i32) < 0 }
}

fn low(v: isize) -> i32 {
    v as u16 as i16 as i32
}

fn high(v: isize) -> i32 {
    (v >> 16) as u16 as i16 as i32
}

impl Ui {
    fn desktop(&self) -> bool {
        *lock(&self.shared.screen) == Screen::Desktop
    }

    /// True when the message needs nothing else.
    unsafe fn handle(&self, msg: u32, wp: WPARAM, lp: LPARAM) -> bool {
        unsafe {
            match msg {
                CHANGED => {
                    if let Some(text) = lock(&self.shared.clip_in).take() {
                        crate::extras::set_clipboard_text(self.hwnd, &text);
                    }
                    if let Some(note) = lock(&self.shared.notice).take() {
                        let title: Vec<u16> = format!("EasyDex · {note}").encode_utf16().chain(Some(0)).collect();
                        let _ = SetWindowTextW(self.hwnd, PCWSTR(title.as_ptr()));
                    }
                    self.draw();
                }
                0x031D /* WM_CLIPBOARDUPDATE */ => {
                    if self.desktop()
                        && let Some(text) = crate::extras::clipboard_text(self.hwnd)
                    {
                        self.shared.clipboard(text);
                    }
                }
                0x0233 /* WM_DROPFILES */ => {
                    let files = crate::extras::dropped(windows::Win32::UI::Shell::HDROP(wp.0 as _));
                    if self.desktop() && !files.is_empty() {
                        self.shared.send_files(files);
                    } else if !files.is_empty() {
                        self.shared.say("Abra a área de trabalho antes de enviar arquivos".into());
                    }
                }
                WM_PAINT => {
                    let mut paint = PAINTSTRUCT::default();
                    BeginPaint(self.hwnd, &mut paint);
                    self.draw();
                    let _ = EndPaint(self.hwnd, &paint);
                }
                WM_ERASEBKGND => {}
                WM_SIZE => {
                    if let Some(g) = &*self.gfx.borrow() {
                        g.resize(low(lp.0) as u32, high(lp.0) as u32);
                    }
                    self.redraw();
                }
                WM_GETMINMAXINFO => {
                    // Below this the pairing screen would not fit.
                    let scale = GetDpiForWindow(self.hwnd) as f32 / 96.0;
                    let info = &mut *(lp.0 as *mut MINMAXINFO);
                    info.ptMinTrackSize = POINT {
                        x: (820.0 * scale) as i32,
                        y: (600.0 * scale) as i32,
                    };
                }
                WM_CLOSE => {
                    self.shared.quit();
                    let _ = ShowWindow(self.hwnd, SW_HIDE);
                    PostQuitMessage(0);
                }
                WM_KILLFOCUS => self.release(),
                WM_MOUSEMOVE => {
                    let held = self.buttons.get();
                    self.mouse(if held == 0 { scrcpy::HOVER } else { scrcpy::MOVE }, lp, 0);
                }
                WM_LBUTTONDOWN => self.button(1, true, lp),
                WM_LBUTTONUP => self.button(1, false, lp),
                WM_RBUTTONDOWN => self.button(2, true, lp),
                WM_RBUTTONUP => self.button(2, false, lp),
                WM_MBUTTONDOWN => self.button(4, true, lp),
                WM_MBUTTONUP => self.button(4, false, lp),
                WM_XBUTTONUP => {
                    for action in [scrcpy::DOWN, scrcpy::UP] {
                        self.shared.send(Control::Back { action });
                    }
                }
                WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                    let mut p = POINT {
                        x: low(lp.0),
                        y: high(lp.0),
                    };
                    let _ = ScreenToClient(self.hwnd, &mut p);
                    let turn = high(wp.0 as isize) as f32 / WHEEL_DELTA as f32;
                    let (h, v) = if msg == WM_MOUSEWHEEL { (0.0, turn) } else { (turn, 0.0) };
                    if let Some((x, y)) = self.place(p.x, p.y) {
                        self.shared.send(Control::Scroll { x, y, h, v, buttons: 0 });
                    }
                }
                // Alt and F10 arrive as system keys, so Alt+F4 must still get through.
                WM_KEYDOWN | WM_SYSKEYDOWN => return self.key(wp.0 as u32, lp.0),
                WM_KEYUP | WM_SYSKEYUP => {
                    let mut pressed = self.pressed.borrow_mut();
                    let Some(i) = pressed.iter().position(|k| k.0 == wp.0 as u32) else {
                        return false;
                    };
                    let (_, code) = pressed.swap_remove(i);
                    self.press(scrcpy::UP, code, 0);
                }
                WM_CHAR => {
                    if let Some(c) = char::from_u32(wp.0 as u32).filter(|c| !c.is_control()) {
                        if self.desktop() {
                            self.shared.send(Control::Text(c));
                        } else {
                            self.typed(c);
                        }
                    }
                }
                _ => return false,
            }
            true
        }
    }

    fn key(&self, vk: u32, flags: isize) -> bool {
        let (ctrl, alt) = (held(VK_CONTROL), held(VK_MENU));
        let again = flags >> 30 & 1 == 1;
        let key = VIRTUAL_KEY(vk as u16);
        if key == VK_F11 || (key == VK_RETURN && alt) {
            if !again {
                unsafe { self.full_screen() };
            }
            return true;
        }
        if alt && key == VK_F4 {
            return false;
        }
        if !self.desktop() {
            match key {
                VK_BACK => {
                    self.code.borrow_mut().pop();
                    self.redraw();
                }
                VK_RETURN => {
                    let _ = self.commands.send(Command::Retry);
                }
                VK_F2 => {
                    let _ = self.commands.send(Command::PairAgain);
                }
                _ => return false,
            }
            return true;
        }
        let Some(code) = keys::code(vk, ctrl, alt) else {
            return false;
        };
        let mut pressed = self.pressed.borrow_mut();
        if !pressed.iter().any(|k| k.0 == vk) {
            pressed.push((vk, code));
        }
        self.press(scrcpy::DOWN, code, again as u32);
        true
    }

    fn press(&self, action: u8, code: u32, repeat: u32) {
        self.shared.send(Control::Key {
            action,
            code,
            repeat,
            meta: keys::meta(held(VK_SHIFT), held(VK_CONTROL), held(VK_MENU)),
        });
    }

    /// Lets go of everything, for when Windows will not say it was released.
    fn release(&self) {
        for (_, code) in self.pressed.take() {
            self.press(scrcpy::UP, code, 0);
        }
        if self.buttons.replace(0) != 0 {
            unsafe {
                let _ = ReleaseCapture();
            }
            self.shared.send(Control::Touch {
                action: scrcpy::CANCEL,
                id: scrcpy::MOUSE,
                x: 0.0,
                y: 0.0,
                pressure: 0.0,
                button: 0,
                buttons: 0,
            });
        }
    }

    /// A digit of the pairing code.
    fn typed(&self, c: char) {
        if !c.is_ascii_digit() || !matches!(*lock(&self.shared.screen), Screen::Pair { .. }) {
            return;
        }
        let mut code = self.code.borrow_mut();
        code.push(c);
        if code.len() == 6 {
            let _ = self.commands.send(Command::Code(std::mem::take(&mut code)));
        }
        self.redraw();
    }

    fn redraw(&self) {
        unsafe {
            let _ = InvalidateRect(Some(self.hwnd), None, false);
        }
    }

    fn button(&self, bit: u32, down: bool, lp: LPARAM) {
        let before = self.buttons.get();
        let after = if down { before | bit } else { before & !bit };
        if after == before || (down && !self.desktop()) {
            return;
        }
        self.buttons.set(after);
        unsafe {
            // So that a drag goes on outside the window.
            if before == 0 {
                SetCapture(self.hwnd);
            } else if after == 0 {
                let _ = ReleaseCapture();
            }
        }
        self.mouse(if down { scrcpy::DOWN } else { scrcpy::UP }, lp, bit);
    }

    fn mouse(&self, action: u8, lp: LPARAM, button: u32) {
        if let Some((x, y)) = self.place(low(lp.0), high(lp.0)) {
            let buttons = self.buttons.get();
            self.shared.send(Control::Touch {
                action,
                id: scrcpy::MOUSE,
                x,
                y,
                pressure: if buttons == 0 { 0.0 } else { 1.0 },
                button,
                buttons,
            });
        }
    }

    /// Window position to video position. `None` without a picture.
    fn place(&self, x: i32, y: i32) -> Option<(f32, f32)> {
        self.gfx.borrow().as_ref()?.place(x, y)
    }

    unsafe fn full_screen(&self) {
        unsafe {
            let style = GetWindowLongPtrW(self.hwnd, GWL_STYLE);
            let frame = WS_OVERLAPPEDWINDOW.0 as isize;
            if let Some(before) = self.windowed.take() {
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, style | frame);
                let _ = SetWindowPlacement(self.hwnd, &before);
                let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED;
                let _ = SetWindowPos(self.hwnd, None, 0, 0, 0, 0, flags);
                return;
            }
            let mut before = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            let mut monitor = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            let on = MonitorFromWindow(self.hwnd, MONITOR_DEFAULTTONEAREST);
            if GetWindowPlacement(self.hwnd, &mut before).is_ok() && GetMonitorInfoW(on, &mut monitor).as_bool() {
                self.windowed.set(Some(before));
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, style & !frame);
                let r = monitor.rcMonitor;
                let (w, h) = (r.right - r.left, r.bottom - r.top);
                let _ = SetWindowPos(self.hwnd, Some(HWND_TOP), r.left, r.top, w, h, SWP_FRAMECHANGED);
            }
        }
    }

    fn draw(&self) {
        let mut gfx = self.gfx.borrow_mut();
        if gfx.is_none() {
            *gfx = Gfx::new(self.hwnd).ok();
        }
        let Some(g) = &mut *gfx else { return };
        let screen = lock(&self.shared.screen).clone();
        let result = if screen == Screen::Desktop {
            let frame = lock(&self.shared.frame).take();
            g.video(frame)
        } else {
            let scale = unsafe { GetDpiForWindow(self.hwnd) } as f32 / 96.0;
            g.text(&screen, &self.code.borrow(), scale)
        };
        if result.is_err() {
            // The graphics card was reset. The picture comes back with the next frame.
            *gfx = None;
            self.shared.send(Control::ResetVideo);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_the_monitor_up_to_full_hd() {
        let size = |w, h| (display(w, h).width, display(w, h).height);
        assert_eq!(size(1920, 1080), (1920, 1080));
        assert_eq!(size(1366, 768), (1360, 768));
        assert_eq!(size(3840, 2160), (1920, 1080));
        assert_eq!(size(2560, 1600), (1920, 1200));
    }
}
