//! Puts text screens and video pictures on the window, with Direct2D.

use windows::{
    Win32::{
        Foundation::*,
        Graphics::{
            Direct2D::{Common::*, *},
            DirectWrite::*,
            Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
        },
        UI::WindowsAndMessaging::GetClientRect,
    },
    core::{Result, w},
};
use windows_numerics::Vector2;

use crate::{app::Screen, qr, video::Frame};

const BACKGROUND: u32 = 0x121015;
const SURFACE: u32 = 0x1B1820;
const LINE: u32 = 0x36303D;
const ORANGE: u32 = 0xFF6A00;
const TEXT: u32 = 0xF5EAD8;
const MUTED: u32 = 0xA79FAE;
const RED: u32 = 0xFF5B52;

/// Largest place for a picture of size `inner` in the middle of `outer`.
pub fn fit(inner: (u32, u32), outer: (u32, u32)) -> D2D_RECT_F {
    let side = |v: u32| v.max(1) as f32;
    let (iw, ih, ow, oh) = (side(inner.0), side(inner.1), side(outer.0), side(outer.1));
    let scale = (ow / iw).min(oh / ih);
    // Whole pixels, so that a picture of the right size is not blurred.
    let (w, h) = ((iw * scale).round(), (ih * scale).round());
    let (left, top) = (((ow - w) / 2.0).floor(), ((oh - h) / 2.0).floor());
    D2D_RECT_F {
        left,
        top,
        right: left + w,
        bottom: top + h,
    }
}

fn colour(rgb: u32) -> D2D1_COLOR_F {
    let part = |shift: u32| (rgb >> shift & 0xff) as f32 / 255.0;
    D2D1_COLOR_F {
        r: part(16),
        g: part(8),
        b: part(0),
        a: 1.0,
    }
}

/// Title, explanation and whether it is bad news.
fn words(screen: &Screen) -> (&'static str, &'static str, bool) {
    match screen {
        Screen::Pair { seen, error, .. } => {
            let title = match error {
                Some("wrong_code") => "Código errado. O celular mostra outro a cada tentativa",
                Some("no_pairing") => "Não vi o código na rede. Deixe a tela do código aberta no celular",
                Some("not_authorized") => "O celular não reconhece mais este PC. Pareie de novo",
                Some(_) => "Não deu certo. Abra um código novo no celular",
                None if *seen => "Celular encontrado. Digite o código que ele mostra",
                None => "Conecte seu celular uma vez",
            };
            let body = "No celular, abra Configurações > Opções do desenvolvedor > Depuração sem fio. \
                        Os dois precisam estar no mesmo Wi-Fi.";
            (title, body, error.is_some())
        }
        Screen::Pairing => ("Pareando", "Só um instante.", false),
        Screen::Searching { late: false } => (
            "Procurando seu celular",
            "Ele conecta sozinho quando aparecer no Wi-Fi.",
            false,
        ),
        Screen::Searching { late: true } => (
            "Ainda não achei seu celular",
            "Confira se ele está no mesmo Wi-Fi e com a Depuração sem fio ligada. \
             Ela desliga quando o celular reinicia.\nContinuo procurando. F2 pareia outro celular.",
            false,
        ),
        Screen::Opening => ("Abrindo a área de trabalho", "Leva alguns segundos.", false),
        Screen::Desktop => ("", "", false),
        Screen::Failed(code) => {
            let title = match *code {
                "key" => "Não consegui criar a chave deste PC",
                "network" => "O Windows não deixou procurar na rede",
                _ => "O celular não abriu a área de trabalho",
            };
            (title, "Enter tenta de novo. F2 pareia outra vez.", true)
        }
    }
}

/// A column of text.
#[derive(Clone, Copy)]
struct Area {
    middle: f32,
    width: f32,
}

/// Room for one line, with some air.
fn small_height(f: &IDWriteTextFormat) -> f32 {
    unsafe { f.GetFontSize() * 1.35 }
}

pub struct Gfx {
    target: ID2D1HwndRenderTarget,
    write: IDWriteFactory,
    picture: Option<(ID2D1Bitmap, u32, u32)>,
}

impl Gfx {
    pub fn new(hwnd: HWND) -> Result<Self> {
        unsafe {
            let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let mut r = RECT::default();
            GetClientRect(hwnd, &mut r)?;
            let target = factory.CreateHwndRenderTarget(
                &D2D1_RENDER_TARGET_PROPERTIES {
                    // One unit is one pixel.
                    dpiX: 96.0,
                    dpiY: 96.0,
                    ..Default::default()
                },
                &D2D1_HWND_RENDER_TARGET_PROPERTIES {
                    hwnd,
                    pixelSize: D2D_SIZE_U {
                        width: r.right as u32,
                        height: r.bottom as u32,
                    },
                    // Waiting for the monitor would add up to a whole frame of delay.
                    presentOptions: D2D1_PRESENT_OPTIONS_IMMEDIATELY,
                },
            )?;
            Ok(Self {
                target,
                write: DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?,
                picture: None,
            })
        }
    }

    pub fn resize(&self, width: u32, height: u32) {
        unsafe {
            let _ = self.target.Resize(&D2D_SIZE_U { width, height });
        }
    }

    /// Window position to video position.
    pub fn place(&self, x: i32, y: i32) -> Option<(f32, f32)> {
        let (_, w, h) = self.picture.as_ref()?;
        let size = unsafe { self.target.GetPixelSize() };
        let r = fit((*w, *h), (size.width, size.height));
        let scale = *w as f32 / (r.right - r.left);
        Some(((x as f32 - r.left) * scale, (y as f32 - r.top) * scale))
    }

    /// Without a new frame it draws the last one again.
    pub fn video(&mut self, frame: Option<Frame>) -> Result<()> {
        unsafe {
            if let Some(f) = frame {
                let pitch = f.width * 4;
                match &self.picture {
                    Some((b, w, h)) if (*w, *h) == (f.width, f.height) => {
                        b.CopyFromMemory(None, f.data.as_ptr().cast(), pitch)?
                    }
                    _ => {
                        let size = D2D_SIZE_U {
                            width: f.width,
                            height: f.height,
                        };
                        let kind = D2D1_BITMAP_PROPERTIES {
                            pixelFormat: D2D1_PIXEL_FORMAT {
                                format: DXGI_FORMAT_B8G8R8A8_UNORM,
                                alphaMode: D2D1_ALPHA_MODE_IGNORE,
                            },
                            dpiX: 96.0,
                            dpiY: 96.0,
                        };
                        let data = f.data.as_ptr().cast();
                        let b = self.target.CreateBitmap(size, Some(data), pitch, &kind)?;
                        self.picture = Some((b, f.width, f.height));
                    }
                }
            }
            let t = &self.target;
            t.BeginDraw();
            t.Clear(Some(&colour(0)));
            if let Some((b, w, h)) = &self.picture {
                let size = t.GetPixelSize();
                let place = fit((*w, *h), (size.width, size.height));
                t.DrawBitmap(b, Some(&place), 1.0, D2D1_BITMAP_INTERPOLATION_MODE_LINEAR, None);
            }
            t.EndDraw(None, None)
        }
    }

    fn brush(&self, rgb: u32) -> Result<ID2D1SolidColorBrush> {
        unsafe { self.target.CreateSolidColorBrush(&colour(rgb), None) }
    }

    fn format(&self, size: f32, weight: DWRITE_FONT_WEIGHT) -> Result<IDWriteTextFormat> {
        unsafe {
            let f = self.write.CreateTextFormat(
                w!("Segoe UI"),
                None,
                weight,
                DWRITE_FONT_STYLE_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                size,
                w!("pt-BR"),
            )?;
            f.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
            Ok(f)
        }
    }

    /// Text centred in `area`, with everything from `accent` on in orange. Returns where it ends.
    fn line(
        &self,
        text: &str,
        format: &IDWriteTextFormat,
        rgb: u32,
        area: Area,
        y: f32,
        accent: Option<u32>,
    ) -> Result<f32> {
        unsafe {
            let Area { middle, width } = area;
            let text: Vec<u16> = text.encode_utf16().collect();
            let layout = self.write.CreateTextLayout(&text, format, width, 4000.0)?;
            if let Some(from) = accent {
                let range = DWRITE_TEXT_RANGE {
                    startPosition: from,
                    length: text.len() as u32 - from,
                };
                layout.SetDrawingEffect(&self.brush(ORANGE)?, range)?;
            }
            let mut metrics = DWRITE_TEXT_METRICS::default();
            layout.GetMetrics(&mut metrics)?;
            let origin = Vector2 {
                x: middle - width / 2.0,
                y,
            };
            let brush = self.brush(rgb)?;
            self.target
                .DrawTextLayout(origin, &layout, &brush, D2D1_DRAW_TEXT_OPTIONS_NONE);
            Ok(y + metrics.height)
        }
    }

    /// `scale` is 1 on a monitor without magnification.
    pub fn text(&mut self, screen: &Screen, code: &str, scale: f32) -> Result<()> {
        unsafe {
            // Whatever comes next starts with a new picture.
            self.picture = None;
            self.target.BeginDraw();
            self.target.Clear(Some(&colour(BACKGROUND)));
            let drawn = self.words_and_boxes(screen, code, scale);
            self.target.EndDraw(None, None).and(drawn)
        }
    }

    fn words_and_boxes(&self, screen: &Screen, code: &str, scale: f32) -> Result<()> {
        let (title, body, bad) = words(screen);
        let small = self.format(15.0 * scale, DWRITE_FONT_WEIGHT_NORMAL)?;
        let head = self.format(22.0 * scale, DWRITE_FONT_WEIGHT_SEMI_BOLD)?;
        let size = unsafe { self.target.GetSize() };
        // Long lines are hard to read.
        let area = Area {
            middle: size.width / 2.0,
            width: (size.width * 0.9).min(760.0 * scale),
        };
        let pairing = matches!(screen, Screen::Pair { .. });
        let mut y = size.height * if pairing { 0.07 } else { 0.2 };
        let mark = self.format(40.0 * scale, DWRITE_FONT_WEIGHT_BOLD)?;
        y = self.line("easydex", &mark, TEXT, area, y, Some(4))? + 20.0 * scale;
        y = self.line(title, &head, if bad { RED } else { TEXT }, area, y, None)? + 10.0 * scale;
        y = self.line(body, &small, MUTED, area, y, None)? + 28.0 * scale;
        if let Screen::Pair { qr, .. } = screen {
            let half = |side: f32| Area {
                middle: area.middle + side * 190.0 * scale,
                width: 330.0 * scale,
            };
            let name = self.format(16.0 * scale, DWRITE_FONT_WEIGHT_SEMI_BOLD)?;
            let (left, right) = (half(-1.0), half(1.0));
            self.line("Com a câmera", &name, TEXT, left, y, None)?;
            y = self.line("Com os números", &name, TEXT, right, y, None)? + 4.0 * scale;
            self.line(
                "Toque em Parear dispositivo com código QR",
                &small,
                MUTED,
                left,
                y,
                None,
            )?;
            let from = "Toque em Parear dispositivo com código de pareamento e digite aqui";
            y += 2.0 * small_height(&small) + 14.0 * scale;
            self.line(
                from,
                &small,
                MUTED,
                right,
                y - 2.0 * small_height(&small) - 14.0 * scale,
                None,
            )?;
            self.boxes(code, right.middle, y, scale)?;
            y = self.code(qr, left.middle, y, scale)? + 20.0 * scale;
        }
        let hint = self.format(13.0 * scale, DWRITE_FONT_WEIGHT_NORMAL)?;
        self.line("F11 tela cheia", &hint, MUTED, area, y, None)?;
        Ok(())
    }

    /// The QR code on a light card, which cameras need. Returns where it ends.
    fn code(&self, text: &str, middle: f32, top: f32, scale: f32) -> Result<f32> {
        let squares = qr::squares(text);
        // Whole pixels per square, and the empty border of four squares the standard asks for.
        let side = (squares.len() + 8) as f32;
        let dot = (230.0 * scale / side).floor().max(2.0);
        let (left, top) = ((middle - side * dot / 2.0).floor(), top.floor());
        let rect = |x: f32, y: f32, w: f32, h: f32| D2D_RECT_F {
            left: left + x * dot,
            top: top + y * dot,
            right: left + (x + w) * dot,
            bottom: top + (y + h) * dot,
        };
        unsafe {
            let card = D2D1_ROUNDED_RECT {
                rect: rect(0.0, 0.0, side, side),
                radiusX: 12.0 * scale,
                radiusY: 12.0 * scale,
            };
            self.target.FillRoundedRectangle(&card, &self.brush(0xFFFFFF)?);
            let dark = self.brush(0x000000)?;
            for (y, row) in squares.iter().enumerate() {
                for (x, _) in row.iter().enumerate().filter(|s| *s.1) {
                    self.target
                        .FillRectangle(&rect(x as f32 + 4.0, y as f32 + 4.0, 1.0, 1.0), &dark);
                }
            }
        }
        Ok(top + side * dot)
    }

    /// The six digits typed so far.
    fn boxes(&self, code: &str, middle: f32, top: f32, scale: f32) -> Result<()> {
        unsafe {
            let (w, h, gap) = (46.0 * scale, 58.0 * scale, 10.0 * scale);
            let format = self.format(26.0 * scale, DWRITE_FONT_WEIGHT_SEMI_BOLD)?;
            format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
            let start = middle - (6.0 * w + 5.0 * gap) / 2.0;
            for i in 0..6 {
                let left = start + i as f32 * (w + gap);
                let rect = D2D_RECT_F {
                    left,
                    top,
                    right: left + w,
                    bottom: top + h,
                };
                let rounded = D2D1_ROUNDED_RECT {
                    rect,
                    radiusX: 12.0 * scale,
                    radiusY: 12.0 * scale,
                };
                self.target.FillRoundedRectangle(&rounded, &self.brush(SURFACE)?);
                let edge = self.brush(if i == code.len() { ORANGE } else { LINE })?;
                self.target.DrawRoundedRectangle(&rounded, &edge, 1.5 * scale, None);
                if let Some(digit) = code.as_bytes().get(i) {
                    self.target.DrawText(
                        &[*digit as u16],
                        &format,
                        &rect,
                        &self.brush(TEXT)?,
                        D2D1_DRAW_TEXT_OPTIONS_NONE,
                        DWRITE_MEASURING_MODE_NATURAL,
                    );
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picture_fits_the_window() {
        let r = fit((1920, 1080), (1920, 1080));
        assert_eq!((r.left, r.top, r.right, r.bottom), (0.0, 0.0, 1920.0, 1080.0));
        let r = fit((1920, 1080), (1000, 1000));
        assert_eq!((r.left, r.top, r.right, r.bottom), (0.0, 218.0, 1000.0, 781.0));
        let r = fit((1920, 1080), (0, 0));
        assert!(r.right > r.left);
    }
}
