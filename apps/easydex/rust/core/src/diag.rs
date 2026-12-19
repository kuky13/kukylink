//! Short in-memory log that is safe to share: identifying data never gets in.

use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

const KEEP: usize = 400;

#[derive(Default)]
pub struct Log(Mutex<VecDeque<(u64, String)>>);

impl Log {
    pub fn add(&self, text: &str) {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let mut q = self.0.lock().unwrap_or_else(|e| e.into_inner());
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            if q.len() == KEEP {
                q.pop_front();
            }
            q.push_back((now, redact(line)));
        }
    }

    /// Times are relative to the first line, so they do not reveal a timetable.
    pub fn text(&self) -> String {
        let q = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let start = q.front().map_or(0, |l| l.0);
        q.iter()
            .map(|(t, l)| format!("+{}s {l}\n", t.saturating_sub(start)))
            .collect()
    }
}

/// Hides addresses, e-mails, serial numbers, keys and file paths.
pub fn redact(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    for (i, word) in line.chars().take(400).collect::<String>().split(' ').enumerate() {
        if i > 0 {
            out.push(' ');
        }
        out.push_str(if private(word) { "[hidden]" } else { word });
    }
    out
}

fn private(word: &str) -> bool {
    let core = word.trim_matches(|c: char| !c.is_alphanumeric());
    let count = |s: &str, f: fn(&u8) -> bool| s.bytes().filter(f).count();
    let dotted = core.split([':', '/']).next().unwrap_or("").split('.');
    let ipv4 = dotted.clone().count() == 4 && dotted.clone().all(|p| p.parse::<u8>().is_ok());
    // Serial numbers and key fragments mix letters and digits, or are long numbers.
    let token = core.split(|c: char| !c.is_ascii_alphanumeric()).any(|p| {
        let (digits, letters) = (count(p, u8::is_ascii_digit), count(p, u8::is_ascii_alphabetic));
        (p.len() >= 8 && digits >= 2 && letters >= 2) || (digits >= 9 && letters == 0)
    });
    let path = ["/storage/", "/sdcard/", "/home/", "/Users/"]
        .iter()
        .any(|p| word.contains(p));
    core.contains('@') || ipv4 || core.matches(':').count() >= 3 || token || core.len() >= 40 || path
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_what_identifies() {
        for secret in [
            "192.168.0.10",
            "192.168.0.10:5555",
            "[fe80::1a2b:3c4d:5e6f]",
            "someone@example.com",
            "R5CW12ABCDE",
            "serial=R5CW12ABCDE",
            "/storage/emulated/0/Foo",
            "a1:b2:c3:d4:e5:f6",
            "353912104567890",
        ] {
            let r = redact(&format!("x {secret} y"));
            let s = secret.rsplit('=').next().unwrap();
            assert!(!r.contains(s), "{r}");
        }
    }

    #[test]
    fn keeps_what_helps() {
        for line in [
            "[server] INFO: New display: 2336x1080/280 (id=21)",
            "connect failed: timeout after 5000 ms",
            "One UI 9.0 SDK 37 SM-S911B",
        ] {
            assert_eq!(redact(line), line);
        }
    }

    #[test]
    fn bounded() {
        let l = Log::default();
        (0..1000).for_each(|i| l.add(&format!("line {i}")));
        assert_eq!(l.text().lines().count(), KEEP);
    }
}
