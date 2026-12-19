//! Turns the H.264 stream from the phone into pictures, with the decoder Windows ships.

use std::{
    io::{self, Write},
    mem::ManuallyDrop,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

use easydex_core::scrcpy::{self, Packet};
use windows::{
    Win32::{Media::MediaFoundation::*, System::Com::*},
    core::Result,
};

/// Opaque BGRA, `width * 4` bytes per row.
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
    /// When the last byte of it came in from the network.
    pub arrived: Instant,
    /// Time spent decoding and converting.
    pub work: Duration,
}

struct Incoming {
    bytes: Vec<u8>,
    at: Instant,
}

/// Where the session writes. Gets one whole packet per call and never blocks.
pub struct Feed {
    tx: Sender<Incoming>,
    waiting: Arc<AtomicUsize>,
}

impl Write for Feed {
    fn write(&mut self, packet: &[u8]) -> io::Result<usize> {
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let sent = self.tx.send(Incoming {
            bytes: packet.to_vec(),
            at: Instant::now(),
        });
        sent.map_err(|_| io::ErrorKind::BrokenPipe)?;
        Ok(packet.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Decodes on a thread of its own until the returned feed is dropped. `restart` must ask
/// the phone for a fresh keyframe.
pub fn start(show: impl Fn(Frame) + Send + 'static, restart: impl Fn(&str) + Send + 'static) -> io::Result<Feed> {
    let (tx, rx) = channel();
    let waiting = Arc::new(AtomicUsize::new(0));
    let left = waiting.clone();
    thread::Builder::new().name("video".into()).spawn(move || unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        match MFStartup(MF_VERSION, MFSTARTUP_LITE) {
            Ok(()) => {
                run(&rx, &left, &show, &restart);
                let _ = MFShutdown();
            }
            Err(e) => restart(&format!("no Media Foundation: {e}")),
        }
        CoUninitialize();
    })?;
    Ok(Feed { tx, waiting })
}

fn run(rx: &Receiver<Incoming>, left: &AtomicUsize, show: &impl Fn(Frame), restart: &impl Fn(&str)) {
    let mut decoder: Option<Decoder> = None;
    // Parameter sets come apart from the keyframe they belong to.
    let mut config = Vec::new();
    for packet in rx {
        let newer = left.fetch_sub(1, Ordering::SeqCst) > 1;
        let Some((head, body)) = packet.bytes.split_first_chunk::<{ scrcpy::HEADER }>() else {
            continue;
        };
        if let Ok(Packet::Session { width, height }) = scrcpy::parse_header(head) {
            config.clear();
            decoder = match Decoder::new(width, height) {
                Ok(d) => Some(d),
                Err(e) => {
                    restart(&format!("no decoder: {e}"));
                    None
                }
            };
            continue;
        }
        if head[0] & 0x40 != 0 {
            config = body.to_vec();
            continue;
        }
        let Some(d) = &mut decoder else { continue };
        let started = Instant::now();
        let joined;
        let unit = if config.is_empty() {
            body
        } else {
            config.extend_from_slice(body);
            joined = std::mem::take(&mut config);
            &joined
        };
        // With another frame already here, this one is only needed to decode the next.
        match d.decode(unit, !newer) {
            Ok(Some(data)) => show(Frame {
                width: d.width,
                height: d.height,
                data,
                arrived: packet.at,
                work: started.elapsed(),
            }),
            Ok(None) => {}
            Err(e) => {
                decoder = None;
                restart(&format!("decoder failed: {e}"));
            }
        }
    }
}

struct Decoder {
    mft: IMFTransform,
    /// Size of the picture. The decoder pads it to whole blocks.
    width: u32,
    height: u32,
    layout: Layout,
    time: i64,
}

#[derive(Clone, Copy)]
struct Layout {
    stride: usize,
    rows: usize,
    matrix: Matrix,
    size: u32,
}

impl Decoder {
    fn new(width: u32, height: u32) -> Result<Self> {
        unsafe {
            let mft: IMFTransform = CoCreateInstance(&CMSH264DecoderMFT, None, CLSCTX_INPROC_SERVER)?;
            // Otherwise it holds several pictures back before giving out the first.
            mft.GetAttributes()?.SetUINT32(&CODECAPI_AVLowLatencyMode, 1)?;
            let input = MFCreateMediaType()?;
            input.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            input.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
            input.SetUINT64(&MF_MT_FRAME_SIZE, (width as u64) << 32 | height as u64)?;
            mft.SetInputType(0, &input, 0)?;
            let layout = negotiate(&mft, width, height)?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            Ok(Self {
                mft,
                width,
                height,
                layout,
                time: 0,
            })
        }
    }

    /// Feeds one access unit. Returns the newest picture that came out, if `wanted`.
    fn decode(&mut self, unit: &[u8], wanted: bool) -> Result<Option<Vec<u8>>> {
        unsafe {
            let sample = MFCreateSample()?;
            let buffer = MFCreateMemoryBuffer(unit.len() as u32)?;
            let mut data = std::ptr::null_mut();
            buffer.Lock(&mut data, None, None)?;
            std::ptr::copy_nonoverlapping(unit.as_ptr(), data, unit.len());
            buffer.Unlock()?;
            buffer.SetCurrentLength(unit.len() as u32)?;
            sample.AddBuffer(&buffer)?;
            // It insists on times that grow, without caring about the values.
            self.time += 166_667;
            sample.SetSampleTime(self.time)?;
            sample.SetSampleDuration(166_667)?;
            self.mft.ProcessInput(0, &sample, 0)?;
            let mut last = None;
            while let Some(s) = self.output()? {
                last = Some(s);
            }
            match last {
                Some(s) if wanted => self.convert(&s).map(Some),
                _ => Ok(None),
            }
        }
    }

    unsafe fn output(&mut self) -> Result<Option<IMFSample>> {
        unsafe {
            loop {
                let sample = MFCreateSample()?;
                sample.AddBuffer(&MFCreateMemoryBuffer(self.layout.size)?)?;
                let mut out = [MFT_OUTPUT_DATA_BUFFER {
                    pSample: ManuallyDrop::new(Some(sample)),
                    ..Default::default()
                }];
                let mut status = 0;
                let result = self.mft.ProcessOutput(0, &mut out, &mut status);
                let [out] = out;
                drop(ManuallyDrop::into_inner(out.pEvents));
                let sample = ManuallyDrop::into_inner(out.pSample);
                match result {
                    Ok(()) => return Ok(sample),
                    Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                    // The real size is only known once the first keyframe was read.
                    Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                        self.layout = negotiate(&self.mft, self.width, self.height)?;
                    }
                    Err(e) => return Err(e),
                }
            }
        }
    }

    unsafe fn convert(&self, sample: &IMFSample) -> Result<Vec<u8>> {
        unsafe {
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut data, mut len) = (std::ptr::null_mut(), 0);
            buffer.Lock(&mut data, None, Some(&mut len))?;
            let nv12 = std::slice::from_raw_parts(data, len as usize);
            let Layout {
                stride, rows, matrix, ..
            } = self.layout;
            let picture = to_bgra(nv12, stride, rows, self.width as usize, self.height as usize, matrix);
            buffer.Unlock()?;
            picture.ok_or_else(|| MF_E_BUFFERTOOSMALL.into())
        }
    }
}

unsafe fn negotiate(mft: &IMFTransform, width: u32, height: u32) -> Result<Layout> {
    unsafe {
        let mut i = 0;
        let kind = loop {
            let t = mft.GetOutputAvailableType(0, i)?;
            if t.GetGUID(&MF_MT_SUBTYPE)? == MFVideoFormat_NV12 {
                break t;
            }
            i += 1;
        };
        mft.SetOutputType(0, &kind, 0)?;
        let size = kind.GetUINT64(&MF_MT_FRAME_SIZE)?;
        let (coded_width, rows) = ((size >> 32) as u32, size as u32);
        let stride = kind.GetUINT32(&MF_MT_DEFAULT_STRIDE).unwrap_or(coded_width);
        let info = mft.GetOutputStreamInfo(0)?;
        let matrix = Matrix::new(
            match kind.GetUINT32(&MF_MT_YUV_MATRIX) {
                Ok(m) if m != 0 => m == MFVideoTransferMatrix_BT601.0 as u32,
                // Nothing said: what Android picks by size.
                _ => width * height < 1280 * 720,
            },
            kind.GetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE) == Ok(MFNominalRange_0_255.0 as u32),
        );
        Ok(Layout {
            stride: stride as usize,
            rows: rows as usize,
            matrix,
            size: info.cbSize.max(stride * rows * 3 / 2),
        })
    }
}

/// Factors times 1024.
#[derive(Debug, Clone, Copy)]
struct Matrix {
    black: i32,
    y: i32,
    rv: i32,
    gu: i32,
    gv: i32,
    bu: i32,
}

impl Matrix {
    fn new(bt601: bool, full: bool) -> Self {
        let (kr, kb) = if bt601 { (0.299, 0.114) } else { (0.2126, 0.0722) };
        let kg = 1.0 - kr - kb;
        let (ys, cs) = if full {
            (1.0, 1.0)
        } else {
            (255.0 / 219.0, 255.0 / 224.0)
        };
        let f = |v: f64| (v * 1024.0).round() as i32;
        Self {
            black: if full { 0 } else { 16 },
            y: f(ys),
            rv: f(2.0 * (1.0 - kr) * cs),
            gu: f(-2.0 * kb * (1.0 - kb) / kg * cs),
            gv: f(-2.0 * kr * (1.0 - kr) / kg * cs),
            bu: f(2.0 * (1.0 - kb) * cs),
        }
    }
}

fn to_bgra(nv12: &[u8], stride: usize, rows: usize, width: usize, height: usize, m: Matrix) -> Option<Vec<u8>> {
    if stride < width.next_multiple_of(2) || rows < height || nv12.len() < stride * rows + stride * rows.div_ceil(2) {
        return None;
    }
    let mut out = vec![0u8; width * height * 4];
    let (luma, chroma) = nv12.split_at(stride * rows);
    for (n, row) in out.chunks_exact_mut(width * 4).enumerate() {
        let ys = &luma[n * stride..][..width];
        let uvs = &chroma[n / 2 * stride..][..width.next_multiple_of(2)];
        for ((px, y), uv) in row.chunks_mut(8).zip(ys.chunks(2)).zip(uvs.chunks_exact(2)) {
            let (u, v) = (uv[0] as i32 - 128, uv[1] as i32 - 128);
            let (b, g, r) = (m.bu * u, m.gu * u + m.gv * v, m.rv * v);
            for (px, y) in px.chunks_exact_mut(4).zip(y) {
                let y = (*y as i32 - m.black) * m.y + 512;
                let c = |v: i32| (v >> 10).clamp(0, 255) as u8;
                px.copy_from_slice(&[c(y + b), c(y + g), c(y + r), 255]);
            }
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours() {
        let one = |y, u, v, m| to_bgra(&[y, y, y, y, u, v], 2, 2, 2, 2, m).unwrap()[..4].to_vec();
        let hd = Matrix::new(false, false);
        assert_eq!(one(16, 128, 128, hd), [0, 0, 0, 255]);
        assert_eq!(one(235, 128, 128, hd), [255, 255, 255, 255]);
        // Pure red in BT.709, limited range.
        let red = one(63, 102, 240, hd);
        assert!(red[0] < 4 && red[1] < 4 && red[2] > 251, "{red:?}");
        assert_eq!(one(255, 128, 128, Matrix::new(true, true)), [255, 255, 255, 255]);
    }

    #[test]
    fn short_buffers_are_refused() {
        let m = Matrix::new(false, false);
        assert!(to_bgra(&[0; 5], 2, 2, 2, 2, m).is_none());
        assert!(to_bgra(&[0; 6], 2, 2, 4, 2, m).is_none());
        assert!(to_bgra(&[0; 6], 2, 2, 2, 4, m).is_none());
    }

    /// `testdata/bars.h264`: red above blue, 320x200, 12 frames, one access unit per
    /// `00 00 00 01 09` delimiter. Made with ffmpeg.
    #[test]
    fn every_frame_comes_out_at_once() {
        let file = include_bytes!("../testdata/bars.h264");
        let mut starts: Vec<usize> = (0..file.len())
            .filter(|i| file[*i..].starts_with(&[0, 0, 0, 1, 9]))
            .collect();
        starts.push(file.len());
        let (tx, rx) = channel();
        let mut feed = start(move |f| tx.send(f).unwrap(), |e| panic!("{e}")).unwrap();
        let word = |v: u32| v.to_be_bytes();
        feed.write_all(&[word(1 << 31), word(320), word(200)].concat()).unwrap();
        assert_eq!(starts.len(), 13);
        for unit in starts.windows(2) {
            let body = &file[unit[0]..unit[1]];
            feed.write_all(&[&word(0), &word(0), &word(body.len() as u32), body].concat())
                .unwrap();
            // Nothing else is sent until it shows up, so the decoder may not hold it back.
            let f = rx.recv_timeout(Duration::from_secs(5)).expect("held back");
            assert_eq!((f.width, f.height, f.data.len()), (320, 200, 320 * 200 * 4));
            let at = |y: usize| &f.data[(y * 320 + 160) * 4..][..3];
            assert!(at(40)[2] > 200 && at(40)[0] < 60, "{:?}", at(40));
            assert!(at(160)[0] > 200 && at(160)[2] < 60, "{:?}", at(160));
        }
    }
}
