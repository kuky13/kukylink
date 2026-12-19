//! Cleans up after a desktop. See `janitor.sh`, which does the work on the phone.

pub const SCRIPT: &str = include_str!("janitor.sh");

pub fn path(scid: u32) -> String {
    format!("/data/local/tmp/easydex-{scid:08x}.sh")
}

/// Its own session, so that losing the connection does not end it.
pub fn watch(scid: u32, display: u32) -> String {
    format!("setsid nohup sh {} watch {scid:08x} {display} 2>&1", path(scid))
}

pub fn close(scid: u32, display: u32) -> String {
    format!("sh {} close {scid:08x} {display}", path(scid))
}

/// The display number in what the server prints: `New display: 1920x1080/240 (id=7)`.
pub fn display(log: &str) -> Option<u32> {
    let rest = &log[log.find("New display: ")?..];
    let (line, _) = rest.split_once('\n')?;
    let (id, _) = line.split_once("(id=")?.1.split_once(')')?;
    id.parse().ok().filter(|&n| n != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_display() {
        let line = "[server] INFO: New display: 1920x1080/240 (id=25)\n";
        assert_eq!(display(line), Some(25));
        for bad in [
            "",
            "New display: 1x1/1 (id=2",
            "New display: 1x1/1 (id=)\n",
            "New display: 1x1/1 (id=0)\n",
            "New display: 1x1/1\n(id=3)\n",
            "(id=3)\n",
        ] {
            assert_eq!(display(bad), None, "{bad}");
        }
    }

    #[test]
    fn commands() {
        assert_eq!(
            watch(0x1f, 7),
            "setsid nohup sh /data/local/tmp/easydex-0000001f.sh watch 0000001f 7 2>&1"
        );
        assert_eq!(
            close(0x1f, 7),
            "sh /data/local/tmp/easydex-0000001f.sh close 0000001f 7"
        );
    }
}
