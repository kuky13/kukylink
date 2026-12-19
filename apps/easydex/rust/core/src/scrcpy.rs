//! Client side of the scrcpy 5.1 protocol, for the unmodified official server.

use std::io::{self, Read};

pub const VERSION: &str = "5.1";
pub const SERVER_SHA256: &str = "7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Codec {
    #[default]
    H264,
    H265,
}

impl Codec {
    fn name(self) -> &'static str {
        match self {
            Codec::H264 => "h264",
            Codec::H265 => "h265",
        }
    }
}

/// What the virtual display looks like.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Display {
    pub width: u32,
    pub height: u32,
    pub dpi: u32,
    pub fps: u32,
    pub bitrate: u32,
}

impl Display {
    /// Keeps odd user input from reaching the server.
    pub fn sanitized(self) -> Self {
        Self {
            width: self.width.clamp(480, 4096) & !7,
            height: self.height.clamp(480, 4096) & !7,
            dpi: self.dpi.clamp(100, 640),
            fps: self.fps.clamp(15, 120),
            bitrate: self.bitrate.clamp(1_000_000, 50_000_000),
        }
    }
}

pub fn socket_name(scid: u32) -> String {
    format!("localabstract:scrcpy_{scid:08x}")
}

pub fn jar_path(scid: u32) -> String {
    format!("/data/local/tmp/easydex-{scid:08x}.jar")
}

/// Only numbers and fixed text go in, so nothing needs shell quoting.
pub fn command(scid: u32, d: Display, codec: Codec) -> String {
    let Display {
        width,
        height,
        dpi,
        fps,
        bitrate,
    } = d;
    format!(
        "CLASSPATH={} app_process / com.genymobile.scrcpy.Server {VERSION} scid={scid:08x} log_level=info \
         tunnel_forward=true audio=false control=true video_codec={} new_display={width}x{height}/{dpi} \
         max_fps={fps} video_bit_rate={bitrate} display_ime_policy=local clipboard_autosync=false",
        jar_path(scid),
        codec.name()
    )
}

/// One item of the video stream.
#[derive(Debug, PartialEq, Eq)]
pub enum Packet {
    /// The encoder (re)started with this size. A keyframe follows.
    Session {
        width: u32,
        height: u32,
    },
    Frame {
        len: usize,
    },
}

pub const HEADER: usize = 12;
const MAX_FRAME: usize = 16 * 1024 * 1024;

pub fn parse_header(h: &[u8; HEADER]) -> io::Result<Packet> {
    let word = |i: usize| u32::from_be_bytes(h[i * 4..i * 4 + 4].try_into().unwrap());
    let bad = |m| Err(io::Error::new(io::ErrorKind::InvalidData, m));
    if word(0) >> 31 == 1 {
        let (width, height) = (word(1), word(2));
        // Touch events carry sizes as 16-bit values.
        if width == 0 || height == 0 || width > 0xffff || height > 0xffff {
            return bad("invalid video size");
        }
        return Ok(Packet::Session { width, height });
    }
    match word(2) as usize {
        len if len <= MAX_FRAME => Ok(Packet::Frame { len }),
        _ => bad("frame too large"),
    }
}

/// Reads what the server sends once, before the first header.
pub fn read_preamble(r: &mut impl Read, expected: Codec) -> io::Result<()> {
    let mut name = [0u8; 64];
    r.read_exact(&mut name)?;
    let mut codec = [0u8; 4];
    r.read_exact(&mut codec)?;
    if codec != *expected.name().as_bytes() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "server could not start the encoder",
        ));
    }
    Ok(())
}

pub const DOWN: u8 = 0;
pub const UP: u8 = 1;
pub const MOVE: u8 = 2;
pub const CANCEL: u8 = 3;
pub const HOVER: u8 = 7;
/// Pointer the server treats as a mouse when buttons are involved.
pub const MOUSE: i64 = -1;
pub const PRIMARY: u32 = 1;
pub const SECONDARY: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Control {
    Key {
        action: u8,
        code: u32,
        repeat: u32,
        meta: u32,
    },
    Touch {
        action: u8,
        id: i64,
        x: f32,
        y: f32,
        pressure: f32,
        button: u32,
        buttons: u32,
    },
    /// Wheel units: positive `v` shows what is above.
    Scroll {
        x: f32,
        y: f32,
        h: f32,
        v: f32,
        buttons: u32,
    },
    /// One character, whatever the keyboard layout. Accents work too.
    Text(char),
    Back {
        action: u8,
    },
    ResetVideo,
}

impl Control {
    pub fn touch(action: u8, id: i64, x: f32, y: f32) -> Self {
        let pressure = if matches!(action, UP | CANCEL) { 0.0 } else { 1.0 };
        Control::Touch {
            action,
            id,
            x,
            y,
            pressure,
            button: 0,
            buttons: 0,
        }
    }

    /// `size` must be the one announced by the latest session header: the
    /// server ignores positions measured against any other.
    pub fn encode(&self, size: (u32, u32), out: &mut Vec<u8>) {
        let position = |out: &mut Vec<u8>, x: f32, y: f32| {
            let clamp = |v: f32, max: u32| (v as i32).clamp(0, max.saturating_sub(1) as i32);
            out.extend_from_slice(&clamp(x, size.0).to_be_bytes());
            out.extend_from_slice(&clamp(y, size.1).to_be_bytes());
            out.extend_from_slice(&(size.0 as u16).to_be_bytes());
            out.extend_from_slice(&(size.1 as u16).to_be_bytes());
        };
        match *self {
            Control::Key {
                action,
                code,
                repeat,
                meta,
            } => {
                out.extend_from_slice(&[0, action]);
                for v in [code, repeat, meta] {
                    out.extend_from_slice(&v.to_be_bytes());
                }
            }
            Control::Touch {
                action,
                id,
                x,
                y,
                pressure,
                button,
                buttons,
            } => {
                out.extend_from_slice(&[2, action]);
                out.extend_from_slice(&id.to_be_bytes());
                position(out, x, y);
                out.extend_from_slice(&((pressure.clamp(0.0, 1.0) * 65536.0).min(65535.0) as u16).to_be_bytes());
                out.extend_from_slice(&button.to_be_bytes());
                out.extend_from_slice(&buttons.to_be_bytes());
            }
            Control::Scroll { x, y, h, v, buttons } => {
                out.push(3);
                position(out, x, y);
                for a in [h, v] {
                    let fixed = (a.clamp(-16.0, 16.0) / 16.0 * 32768.0).clamp(-32768.0, 32767.0) as i16;
                    out.extend_from_slice(&fixed.to_be_bytes());
                }
                out.extend_from_slice(&buttons.to_be_bytes());
            }
            Control::Text(c) => {
                let mut buf = [0; 4];
                let text = c.encode_utf8(&mut buf);
                out.push(1);
                out.extend_from_slice(&(text.len() as u32).to_be_bytes());
                out.extend_from_slice(text.as_bytes());
            }
            Control::Back { action } => out.extend_from_slice(&[4, action]),
            Control::ResetVideo => out.push(17),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(c: Control) -> Vec<u8> {
        let mut v = Vec::new();
        c.encode((1920, 1080), &mut v);
        v
    }

    #[test]
    fn touch_layout() {
        let b = bytes(Control::touch(DOWN, 5, 100.9, 2000.0));
        assert_eq!(b.len(), 32);
        assert_eq!(b[..10], [2, 0, 0, 0, 0, 0, 0, 0, 0, 5]);
        // Position is clamped inside the video, then the size it refers to.
        assert_eq!(b[10..22], [0, 0, 0, 100, 0, 0, 4, 55, 7, 128, 4, 56]);
        assert_eq!(b[22..], [0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn other_layouts() {
        let b = bytes(Control::Scroll {
            x: 1.0,
            y: 2.0,
            h: 0.0,
            v: -1.0,
            buttons: 0,
        });
        assert_eq!(b.len(), 21);
        assert_eq!(b[13..17], [0, 0, 0xf8, 0]);
        assert_eq!(
            bytes(Control::Key {
                action: 1,
                code: 4,
                repeat: 0,
                meta: 1
            })
            .len(),
            14
        );
        assert_eq!(bytes(Control::Back { action: 1 }), [4, 1]);
        assert_eq!(bytes(Control::ResetVideo), [17]);
    }

    #[test]
    fn headers() {
        let h = |a: u32, b: u32, c: u32| {
            let mut v = [0; 12];
            v[..4].copy_from_slice(&a.to_be_bytes());
            v[4..8].copy_from_slice(&b.to_be_bytes());
            v[8..].copy_from_slice(&c.to_be_bytes());
            v
        };
        assert_eq!(
            parse_header(&h(0x8000_0001, 8, 6)).unwrap(),
            Packet::Session { width: 8, height: 6 }
        );
        assert_eq!(parse_header(&h(0x4000_0000, 0, 30)).unwrap(), Packet::Frame { len: 30 });
        assert!(parse_header(&h(0, 0, u32::MAX)).is_err());
        assert!(parse_header(&h(0x8000_0000, 70000, 6)).is_err());
    }

    #[test]
    fn command_line() {
        let d = Display {
            width: 2345,
            height: 1081,
            dpi: 280,
            fps: 60,
            bitrate: 12_000_000,
        }
        .sanitized();
        let c = command(0xab, d, Codec::H265);
        assert!(c.starts_with("CLASSPATH=/data/local/tmp/easydex-000000ab.jar app_process / com.genymobile.scrcpy.Server 5.1 scid=000000ab "));
        assert!(c.contains(" video_codec=h265 new_display=2344x1080/280 "));
    }
}
