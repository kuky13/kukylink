//! Windows virtual keys to Android key codes. Anything that types a character goes as text instead.

pub const SHIFT: u32 = 0x41;
pub const CTRL: u32 = 0x3000;
pub const ALT: u32 = 0x12;

/// Keys that mean the same whatever else is held.
fn named(vk: u32) -> Option<u32> {
    Some(match vk {
        0x08 => 67,                     // backspace
        0x09 => 61,                     // tab
        0x0D => 66,                     // enter
        0x1B => 111,                    // escape
        0x21 => 92,                     // page up
        0x22 => 93,                     // page down
        0x23 => 123,                    // end
        0x24 => 122,                    // home
        0x25 => 21,                     // left
        0x26 => 19,                     // up
        0x27 => 22,                     // right
        0x28 => 20,                     // down
        0x2D => 124,                    // insert
        0x2E => 112,                    // delete
        0x5D => 82,                     // menu
        0x70..=0x7B => vk - 0x70 + 131, // F1 to F12
        0xA6 => 4,                      // back
        0xB0 => 87,                     // next track
        0xB1 => 88,                     // previous track
        0xB3 => 85,                     // play or pause
        _ => return None,
    })
}

/// `None` when the character that follows should be sent instead.
pub fn code(vk: u32, ctrl: bool, alt: bool) -> Option<u32> {
    named(vk).or_else(|| {
        // Both together are AltGr, which types.
        if ctrl == alt {
            return None;
        }
        Some(match vk {
            0x20 => 62,
            0x30..=0x39 => vk - 0x30 + 7,
            0x41..=0x5A => vk - 0x41 + 29,
            0xBB => 70, // plus
            0xBD => 69, // minus
            _ => return None,
        })
    })
}

pub fn meta(shift: bool, ctrl: bool, alt: bool) -> u32 {
    [(shift, SHIFT), (ctrl, CTRL), (alt, ALT)]
        .iter()
        .filter(|m| m.0)
        .map(|m| m.1)
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_type_and_shortcuts_press() {
        assert_eq!(code(0x43, false, false), None);
        assert_eq!(code(0x43, true, false), Some(31)); // Ctrl+C
        assert_eq!(code(0x51, true, true), None); // AltGr+Q is a slash on ABNT2
        assert_eq!(code(0x25, true, true), Some(21));
        assert_eq!(code(0x0D, false, false), Some(66));
        assert_eq!(code(0x7A, false, false), Some(141)); // F11
        assert_eq!(meta(true, true, false), 0x3041);
    }
}
