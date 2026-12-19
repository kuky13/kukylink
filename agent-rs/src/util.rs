//! Small helpers: ISO times without a date library, human sizes, Unicode-safe truncation.
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO).as_millis() as u64
}

pub fn system_ms(t: SystemTime) -> i64 {
    match t.duration_since(UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => -(e.duration().as_millis() as i64),
    }
}

/// Days since 1970-01-01 to (year, month, day). Howard Hinnant's civil_from_days.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Same output as JavaScript's `new Date(ms).toISOString()`: 2026-12-19T11:00:00.000Z
pub fn iso(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    let (y, m, d) = civil(days);
    let (h, mi, s, milli) = (rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

/// "2026-12-19 11:00", used in folder listings.
pub fn stamp(ms: i64) -> String {
    iso(ms)[..16].replacen('T', " ", 1)
}

/// "20261219T110000", used for trash folder names.
pub fn compact_stamp(ms: i64) -> String {
    iso(ms).replace(['-', ':'], "")[..15].to_string()
}

pub fn human(n: u64) -> String {
    if n < 1024 {
        format!("{n} B")
    } else if n < 1_048_576 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else {
        format!("{:.1} MB", n as f64 / 1_048_576.0)
    }
}

/// Keeps at most `max` characters from the start.
pub fn head_chars(s: &str, max: usize) -> &str {
    match s.char_indices().nth(max) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

/// Keeps at most `max` characters from the end (JavaScript `s.slice(-max)`).
pub fn tail_chars(s: &str, max: usize) -> &str {
    let n = s.chars().count();
    if n <= max {
        return s;
    }
    match s.char_indices().nth(n - max) {
        Some((i, _)) => &s[i..],
        None => s,
    }
}

/// Cuts a byte buffer at `max` bytes without splitting a UTF-8 character.
pub fn cut_utf8(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut i = max;
    while !s.is_char_boundary(i) {
        i -= 1;
    }
    &s[..i]
}

/// Folds case and the common Latin accents, for a listing order close to `localeCompare('pt-BR', {sensitivity: 'base'})`.
pub fn fold(s: &str) -> String {
    s.chars()
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            c => c,
        })
        .collect()
}

/// Small xorshift for backoff jitter (no rand crate needed).
pub fn jitter(max: u64) -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static S: AtomicU64 = AtomicU64::new(0);
    let mut x = S.load(Ordering::Relaxed);
    if x == 0 {
        x = now_ms() ^ (std::process::id() as u64).rotate_left(32) | 1;
    }
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    S.store(x, Ordering::Relaxed);
    if max == 0 { 0 } else { x % max }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn iso_matches_js() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_766_142_000_123), "2025-12-19T11:00:00.123Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
        assert_eq!(stamp(1_766_142_000_123), "2025-12-19 11:00");
        assert_eq!(compact_stamp(1_766_142_000_123), "20251219T110000");
    }
    #[test]
    fn sizes() {
        assert_eq!(human(10), "10 B");
        assert_eq!(human(2048), "2.0 KB");
        assert_eq!(human(5 * 1_048_576), "5.0 MB");
    }
    #[test]
    fn utf8_cuts() {
        assert_eq!(cut_utf8("aé", 2), "a");
        assert_eq!(tail_chars("olá mundo", 5), "mundo");
        assert_eq!(head_chars("olá", 2), "ol");
    }
}
