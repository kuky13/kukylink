//! Ready-made display settings, derived from the phone's own screen.

use crate::scrcpy::Display;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Preset {
    /// Large targets for fingers.
    Phone,
    Balanced,
    /// 16:9 with room for more windows.
    Monitor,
    /// Less heat and battery use.
    Performance,
}

impl Preset {
    pub const ALL: [Preset; 4] = [Preset::Phone, Preset::Balanced, Preset::Monitor, Preset::Performance];

    /// `a` and `b` are the physical screen's sides, in any order.
    pub fn display(self, a: u32, b: u32) -> Display {
        let (long, short) = (a.max(b).max(1), a.min(b).max(1));
        // Everything below was tuned on a 1080 px tall desktop, in landscape.
        let native = |height: u32| ((height as u64 * long as u64 / short as u64) as u32, height);
        let short = short.min(1080);
        let ((width, height), dpi, fps, bitrate) = match self {
            Preset::Phone => (native(short), 320, 60, 12_000_000),
            Preset::Balanced => (native(short), 280, 60, 12_000_000),
            Preset::Monitor => ((1920, 1080), 240, 60, 12_000_000),
            Preset::Performance => (native(720.min(short)), 280, 30, 6_000_000),
        };
        let dpi = if self == Preset::Monitor {
            dpi
        } else {
            dpi * height / 1080
        };
        Display {
            width,
            height,
            dpi,
            fps,
            bitrate,
        }
        .sanitized()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_match_the_measured_phone() {
        let d = |p: Preset| p.display(1080, 2340);
        let sizes = Preset::ALL.map(|p| (d(p).width, d(p).height, d(p).dpi));
        assert_eq!(
            sizes,
            [
                (2336, 1080, 320),
                (2336, 1080, 280),
                (1920, 1080, 240),
                (1560, 720, 186)
            ]
        );
        assert_eq!(d(Preset::Performance).fps, 30);
        assert_eq!(Preset::Phone.display(2340, 1080), d(Preset::Phone));
    }

    #[test]
    fn higher_resolution_screens_are_capped() {
        let d = Preset::Balanced.display(1440, 3120);
        assert_eq!((d.width, d.height, d.dpi), (2336, 1080, 280));
    }
}
