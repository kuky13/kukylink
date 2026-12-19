//! Clipboard both ways, files dropped on the window, and the phone's sound on the PC speakers.

use std::{
    io::{self, Write},
    sync::mpsc::{Receiver, Sender, SyncSender, TrySendError, sync_channel},
    thread,
    time::Duration,
};

use windows::Win32::{
    Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND},
    Media::Audio::{
        CALLBACK_NULL, HWAVEOUT, WAVEFORMATEX, WAVEHDR, WHDR_DONE, waveOutClose, waveOutOpen, waveOutPrepareHeader,
        waveOutUnprepareHeader, waveOutWrite,
    },
    System::{
        DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData},
        Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
        Ole::CF_UNICODETEXT,
    },
    UI::Shell::{DragFinish, DragQueryFileW, HDROP},
};

const WAVE_MAPPER: u32 = u32::MAX;
const WAVE_FORMAT_PCM: u16 = 1;

/// Text on the PC clipboard, if any.
pub fn clipboard_text(hwnd: HWND) -> Option<String> {
    unsafe {
        OpenClipboard(Some(hwnd)).ok()?;
        let text = (|| {
            let h = GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?;
            let g = HGLOBAL(h.0);
            let p = GlobalLock(g) as *const u16;
            if p.is_null() {
                return None;
            }
            let mut n = 0;
            while *p.add(n) != 0 && n < 4 << 20 {
                n += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, n));
            let _ = GlobalUnlock(g);
            Some(s)
        })();
        let _ = CloseClipboard();
        text
    }
}

/// Puts `text` on the PC clipboard.
pub fn set_clipboard_text(hwnd: HWND, text: &str) -> bool {
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        if OpenClipboard(Some(hwnd)).is_err() {
            return false;
        }
        let ok = (|| {
            EmptyClipboard().ok()?;
            let g = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2).ok()?;
            let p = GlobalLock(g) as *mut u16;
            if p.is_null() {
                let _ = GlobalFree(Some(g));
                return None;
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), p, wide.len());
            let _ = GlobalUnlock(g);
            if SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(g.0))).is_err() {
                let _ = GlobalFree(Some(g));
                return None;
            }
            Some(())
        })()
        .is_some();
        let _ = CloseClipboard();
        ok
    }
}

/// Paths of the files dropped on the window (folders are left out).
pub fn dropped(drop: HDROP) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    unsafe {
        let count = DragQueryFileW(drop, u32::MAX, None);
        for i in 0..count.min(50) {
            let len = DragQueryFileW(drop, i, None) as usize;
            let mut buf = vec![0u16; len + 1];
            DragQueryFileW(drop, i, Some(&mut buf));
            let path = std::path::PathBuf::from(String::from_utf16_lossy(&buf[..len]));
            if path.is_file() {
                out.push(path);
            }
        }
        DragFinish(drop);
    }
    out
}

/// Plays PCM s16le, 48 kHz, stereo. Writes never block: when the speakers fall behind, sound is dropped.
pub struct Player {
    tx: SyncSender<Vec<u8>>,
}

impl Player {
    pub fn start() -> io::Result<Self> {
        let (tx, rx) = sync_channel::<Vec<u8>>(16);
        let (ready, started) = std::sync::mpsc::channel::<bool>();
        thread::Builder::new().name("audio".into()).spawn(move || play(rx, ready))?;
        match started.recv_timeout(Duration::from_secs(3)) {
            Ok(true) => Ok(Self { tx }),
            _ => Err(io::Error::other("no audio device")),
        }
    }
}

impl Write for Player {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self.tx.try_send(buf.to_vec()) {
            Ok(()) | Err(TrySendError::Full(_)) => Ok(buf.len()),
            Err(TrySendError::Disconnected(_)) => Err(io::ErrorKind::BrokenPipe.into()),
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// About 40 ms of sound per buffer, eight buffers in flight at most.
const SLOTS: usize = 8;
const SLOT_BYTES: usize = 48_000 * 4 / 25;

fn play(rx: Receiver<Vec<u8>>, ready: Sender<bool>) {
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_PCM,
        nChannels: 2,
        nSamplesPerSec: 48_000,
        nAvgBytesPerSec: 48_000 * 4,
        nBlockAlign: 4,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    let mut out = HWAVEOUT::default();
    let opened = unsafe { waveOutOpen(Some(&mut out), WAVE_MAPPER, &format, None, None, CALLBACK_NULL) };
    if opened != 0 {
        let _ = ready.send(false);
        return;
    }
    let _ = ready.send(true);
    let mut data: Vec<Vec<u8>> = (0..SLOTS).map(|_| vec![0u8; SLOT_BYTES]).collect();
    let mut heads: Vec<WAVEHDR> = (0..SLOTS).map(|_| WAVEHDR { dwFlags: WHDR_DONE, ..Default::default() }).collect();
    let mut pending: Vec<u8> = Vec::new();
    let hsize = size_of::<WAVEHDR>() as u32;
    'outer: loop {
        match rx.recv_timeout(Duration::from_millis(20)) {
            Ok(chunk) => pending.extend_from_slice(&chunk),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => break,
        }
        // Too far behind: keep only the newest quarter second.
        if pending.len() > 48_000 {
            let cut = (pending.len() - 48_000) & !3;
            pending.drain(..cut);
        }
        while pending.len() >= SLOT_BYTES {
            let Some(i) = heads.iter().position(|h| h.dwFlags & WHDR_DONE != 0) else { continue 'outer };
            unsafe {
                if heads[i].lpData.0 != std::ptr::null_mut() {
                    waveOutUnprepareHeader(out, &mut heads[i], hsize);
                }
                data[i].copy_from_slice(&pending[..SLOT_BYTES]);
                pending.drain(..SLOT_BYTES);
                heads[i] = WAVEHDR { lpData: windows::core::PSTR(data[i].as_mut_ptr()), dwBufferLength: SLOT_BYTES as u32, ..Default::default() };
                waveOutPrepareHeader(out, &mut heads[i], hsize);
                waveOutWrite(out, &mut heads[i], hsize);
            }
        }
    }
    unsafe {
        windows::Win32::Media::Audio::waveOutReset(out);
        for h in heads.iter_mut() {
            if !h.lpData.0.is_null() {
                waveOutUnprepareHeader(out, h, hsize);
            }
        }
        waveOutClose(out);
    }
}
