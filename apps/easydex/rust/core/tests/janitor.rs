//! Runs the real script against recorded output of a phone. Needs `sh` and `awk`.

use std::{fs, path::PathBuf, process::Command};

const DESK: &str = "                  activeTasks=[]\n                  visibleTasks=[]\n                  freeformTasksInZOrder=[]\n                  minimizedTasks=[]\n                  deskOrder=1\n";

fn shell(desks: &str) -> String {
    format!(
        "    DesktopTasksController\n          DesktopRepository\n        userId=0\n{desks}            Preserved Displays\n            Display #25:\n              desks:\n                Desk #999:\n{DESK}"
    )
}

fn display(n: u32, desk: u32, body: &str) -> String {
    format!(
        "            Display #{n}:\n              numOfDesks=1\n              activeDesk={desk}\n              desks:\n                Desk #{desk}:\n{body}"
    )
}

fn task(id: u32, display: u32, mode: &str, kind: &str, name: &str) -> String {
    format!(
        "RootTask id={id} bounds=[0,0][1,1] displayId={display} userId=0\n configuration={{0.9 winConfig={{ mWindowingMode={mode} mActivityType={kind} mRotation=ROTATION_0}}}}\n  taskId={id}: com.sec.android.app.launcher/{name} bounds=[0,0][1,1] userId=0 visible=true\n\n"
    )
}

struct Phone {
    dir: PathBuf,
}

impl Phone {
    fn new(name: &str, shell: &str, displays: &[u32], tasks: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("janitor-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let shown: String = displays
            .iter()
            .map(|d| format!("  Display {d}:\n    mDisplayId={d}\n"))
            .collect();
        for (file, text) in [
            ("shell.txt", shell),
            ("displays.txt", &shown),
            ("tasks.txt", tasks),
            ("calls.txt", ""),
            ("events.txt", ""),
            ("easydex-0000000a.sh", easydex_core::janitor::SCRIPT),
            (
                "fakes.sh",
                r#"am() { case "$*" in "stack list") cat "$T/tasks.txt" ;; *) echo "am $*" >>"$T/calls.txt" ;; esac; }
dumpsys() { case "$*" in display) cat "$T/displays.txt" ;; *desktopmode*) echo "dumpsys $*" >>"$T/calls.txt" ;; *) cat "$T/shell.txt" ;; esac; }
pgrep() { return 1; }
sleep() { :; }
logcat() { cat "$T/events.txt"; }
pkill() { :; }
kill() { wait "$1"; }
"#,
            ),
        ] {
            fs::write(dir.join(file), text).unwrap();
        }
        Self { dir }
    }

    fn run(&self, mode: &str, display: &str) -> Vec<String> {
        // `.` keeps $0, so the script finds its folder through it as it does on the phone.
        let out = Command::new("sh")
            .current_dir(&self.dir)
            .env("T", ".")
            .args([
                "-c",
                r#". ./fakes.sh; . "$0""#,
                "./easydex-0000000a.sh",
                mode,
                "0000000a",
                display,
            ])
            .output()
            .expect("these tests need sh");
        assert!(out.stderr.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));
        fs::read_to_string(self.dir.join("calls.txt"))
            .unwrap()
            .lines()
            .map(String::from)
            .collect()
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn removes_only_the_desk_of_our_display() {
    let desks = display(24, 5400, DESK) + &display(25, 5446, DESK) + &display(2, 70, DESK);
    let p = Phone::new("ours", &shell(&desks), &[0, 2], "");
    assert_eq!(
        p.run("watch", "25"),
        ["dumpsys activity service SystemUIService WMShell desktopmode removeDesk 5446"]
    );
    assert!(!p.dir.join("easydex-0000000a.sh").exists());
    assert!(!p.dir.join("easydex-0000000a.display").exists());
}

#[test]
fn keeps_desks_with_windows_or_of_a_living_display() {
    let busy = DESK.replace("minimizedTasks=[]", "minimizedTasks=[12]");
    assert!(
        Phone::new("busy", &shell(&display(25, 1, &busy)), &[0], "")
            .run("watch", "25")
            .is_empty()
    );
    let odd = DESK.replace("activeTasks=[]\n", "somethingNew=[]\n");
    assert!(
        Phone::new("odd", &shell(&display(25, 1, &odd)), &[0], "")
            .run("watch", "25")
            .is_empty()
    );
    let p = Phone::new(
        "alive",
        &shell(&display(25, 1, DESK)),
        &[0, 25],
        &task(9, 25, "freeform", "recents", "x.RecentsActivity"),
    );
    assert!(p.run("watch", "25").is_empty());
    // Kept, so that a later session can finish the job.
    assert!(p.dir.join("easydex-0000000a.display").exists());
}

#[test]
fn unfamiliar_output_changes_nothing() {
    for (name, text, shown) in [
        ("empty", "", &[0][..]),
        ("words", "Display #25: Desk #3: all empty", &[0]),
        ("blind", &shell(&display(25, 1, DESK)), &[]),
    ] {
        assert!(
            Phone::new(name, text, shown, "error: no such command\n")
                .run("watch", "25")
                .is_empty(),
            "{name}"
        );
    }
    for bad in ["", "0", "x", "2 5"] {
        assert!(
            Phone::new("bad", &shell(&display(25, 1, DESK)), &[0], "")
                .run("watch", bad)
                .is_empty()
        );
    }
}

#[test]
fn recents() {
    let r = "com.android.quickstep.RecentsActivity";
    let tasks = task(1, 0, "fullscreen", "home", "activities.LauncherActivity")
        + &task(2, 0, "fullscreen", "recents", r)
        + &task(3, 0, "freeform", "recents", r)
        + &task(4, 25, "freeform", "recents", r)
        + &task(5, 2, "freeform", "recents", r)
        + &task(6, 25, "freeform", "standard", "Fake.RecentsActivity");
    // While the desktop is open, only its own.
    assert_eq!(
        Phone::new("close", "", &[0, 25], &tasks).run("close", "25"),
        ["am stack remove 4"]
    );
    // Afterwards also one stuck in a window on the phone, never its normal one.
    assert_eq!(
        Phone::new("after", "", &[0], &tasks).run("watch", "25"),
        ["am stack remove 3", "am stack remove 4"]
    );
}

#[test]
fn finishes_what_an_earlier_session_could_not() {
    let boot = fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap_or_default();
    let desks = display(20, 8, DESK) + &display(21, 9, DESK) + &display(25, 10, DESK);
    let p = Phone::new("earlier", &shell(&desks), &[0], "");
    fs::write(p.dir.join("easydex-0000000b.display"), format!("20 {}\n", boot.trim())).unwrap();
    fs::write(p.dir.join("easydex-0000000c.display"), "21 another-boot\n").unwrap();
    assert_eq!(
        p.run("watch", "25"),
        [
            "dumpsys activity service SystemUIService WMShell desktopmode removeDesk 8",
            "dumpsys activity service SystemUIService WMShell desktopmode removeDesk 10"
        ]
    );
    assert!(!p.dir.join("easydex-0000000c.display").exists());
}

#[test]
fn recents_in_a_window_goes_full_screen() {
    let r = "com.android.quickstep.RecentsActivity";
    let event =
        "[0,1,4,com.sec.android.app.launcher/com.android.quickstep.RecentsActivity,android.intent.action.MAIN]\n";
    let run = |name: &str, event: &str, tasks: &str| {
        // The display is still there, so nothing but the widening can happen.
        let p = Phone::new(name, "", &[0, 25], tasks);
        fs::write(p.dir.join("events.txt"), event).unwrap();
        let mut calls = p.run("watch", "25");
        calls.dedup();
        calls
    };
    let widened = ["dumpsys activity service SystemUIService WMShell desktopmode moveTaskOutOfDesk 4"];
    assert_eq!(run("window", event, &task(4, 25, "freeform", "recents", r)), widened);
    assert!(run("full", event, &task(4, 25, "fullscreen", "recents", r)).is_empty());
    assert!(run("phone", event, &task(4, 0, "freeform", "recents", r)).is_empty());
    let other = "[0,1,4,com.example/.MainActivity,android.intent.action.MAIN]\n";
    assert!(run("other", other, &task(4, 25, "freeform", "recents", r)).is_empty());
}
