//! Turns raw fingers into taps, drags, scrolling and right clicks.
//!
//! The first finger is held back for a moment: if a second one follows, the
//! gesture is a scroll, a pinch or a right click, and no stray click happens.
//! Times are milliseconds on one monotonic clock, positions are video pixels.

use crate::scrcpy::{CANCEL, Control, DOWN, MOUSE, MOVE, SECONDARY, UP};

const PRESS_DELAY: i64 = 90;
pub(crate) const TWO_FINGER_TAP: i64 = 350;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Finger {
    pub id: i64,
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// A finger landed, including the first one.
    Down,
    Move,
    /// A finger lifted, including the last one.
    Up,
    /// Android took the gesture away.
    Cancel,
}

/// Distances in video pixels, which the viewer derives from the screen density.
#[derive(Debug, Clone, Copy)]
pub struct Scale {
    pub slop: f32,
    /// Finger travel that equals one wheel notch. Negative scrolls the other way.
    pub notch: f32,
}

enum State {
    Idle,
    Pending {
        start: Finger,
        deadline: i64,
    },
    /// Fingers are forwarded as they are.
    Direct {
        down: Vec<Finger>,
    },
    Pair {
        start: [Finger; 2],
        since: i64,
        lifted: bool,
    },
    Scroll {
        last: (f32, f32),
    },
    /// Gesture over: ignore everything until all fingers are up.
    Spent,
}

pub struct Gestures {
    state: State,
    scale: Scale,
}

pub(crate) fn near(a: Finger, b: Finger, slop: f32) -> bool {
    (a.x - b.x).hypot(a.y - b.y) <= slop
}

pub(crate) fn middle(f: &[Finger]) -> (f32, f32) {
    ((f[0].x + f[1].x) / 2.0, (f[0].y + f[1].y) / 2.0)
}

fn press(f: Finger) -> Control {
    Control::touch(DOWN, f.id, f.x, f.y)
}

pub(crate) fn right_click(x: f32, y: f32) -> [Control; 2] {
    [(DOWN, SECONDARY), (UP, 0)].map(|(action, buttons)| Control::Touch {
        action,
        id: MOUSE,
        x,
        y,
        pressure: if buttons == 0 { 0.0 } else { 1.0 },
        button: SECONDARY,
        buttons,
    })
}

/// Wheel movement at `at` for fingers that went from `from` to `to`, or nothing
/// yet if it is so small that the 16-bit wire format would round it away.
pub(crate) fn wheel(from: (f32, f32), to: (f32, f32), notch: f32, at: (f32, f32)) -> Option<Control> {
    let (h, v) = ((to.0 - from.0) / notch, (to.1 - from.1) / notch);
    // Content follows the fingers. Android's horizontal axis grows to the right.
    (h.abs() >= 0.01 || v.abs() >= 0.01).then_some(Control::Scroll {
        x: at.0,
        y: at.1,
        h: -h,
        v,
        buttons: 0,
    })
}

impl Gestures {
    pub fn new(scale: Scale) -> Self {
        Self {
            state: State::Idle,
            scale,
        }
    }

    pub fn set_scale(&mut self, scale: Scale) {
        self.scale = scale;
    }

    /// When [`tick`](Self::tick) must run if nothing else happens first.
    pub fn deadline(&self) -> Option<i64> {
        match self.state {
            State::Pending { deadline, .. } => Some(deadline),
            _ => None,
        }
    }

    pub fn tick(&mut self, now: i64, out: &mut Vec<Control>) {
        if let State::Pending { start, deadline } = self.state
            && now >= deadline
        {
            out.push(press(start));
            self.state = State::Direct { down: vec![start] };
        }
    }

    /// `fingers` lists every finger on the glass. For `Up` it still contains the
    /// ones being lifted, named in `changed`; for `Down`, `changed` is the new one.
    pub fn touch(&mut self, action: Action, fingers: &[Finger], changed: i64, now: i64, out: &mut Vec<Control>) {
        if fingers.is_empty() {
            return;
        }
        if action == Action::Cancel {
            return self.cancel(out);
        }
        let last = action == Action::Up && fingers.len() == 1;
        let find = |id| fingers.iter().copied().find(|f| f.id == id);

        // A first finger always starts over, whatever state a lost event left.
        if action == Action::Down && fingers.len() == 1 {
            self.cancel(out);
            self.state = State::Pending {
                start: fingers[0],
                deadline: now + PRESS_DELAY,
            };
            return;
        }

        match &mut self.state {
            State::Idle => {}
            State::Pending { start, .. } => {
                let start = *start;
                match action {
                    Action::Down if fingers.len() == 2 => {
                        let second = find(changed).unwrap_or(fingers[1]);
                        self.state = State::Pair {
                            start: [start, second],
                            since: now,
                            lifted: false,
                        };
                    }
                    Action::Move => {
                        if let Some(f) = find(start.id)
                            && !near(f, start, self.scale.slop)
                        {
                            out.push(press(start));
                            out.push(Control::touch(MOVE, f.id, f.x, f.y));
                            self.state = State::Direct { down: vec![f] };
                        }
                    }
                    Action::Up => {
                        out.push(press(start));
                        out.push(Control::touch(UP, start.id, start.x, start.y));
                        self.state = State::Idle;
                    }
                    _ => self.state = State::Spent,
                }
            }
            State::Direct { down } => match action {
                Action::Down => {
                    if let Some(f) = find(changed) {
                        down.push(f);
                        out.push(press(f));
                    }
                }
                Action::Move => {
                    for d in down {
                        if let Some(f) = find(d.id)
                            && f != *d
                        {
                            *d = f;
                            out.push(Control::touch(MOVE, f.id, f.x, f.y));
                        }
                    }
                }
                Action::Up => {
                    if let Some(i) = down.iter().position(|d| d.id == changed) {
                        let d = down.remove(i);
                        let f = find(changed).unwrap_or(d);
                        out.push(Control::touch(UP, f.id, f.x, f.y));
                    }
                    if last {
                        self.state = State::Idle;
                    }
                }
                Action::Cancel => unreachable!(),
            },
            State::Pair { start, since, lifted } => match action {
                Action::Up if last => {
                    if *lifted && now - *since <= TWO_FINGER_TAP {
                        let (x, y) = middle(start);
                        out.extend(right_click(x, y));
                    }
                    self.state = State::Idle;
                }
                Action::Up => *lifted = true,
                Action::Move if !*lifted => {
                    let (Some(a), Some(b)) = (find(start[0].id), find(start[1].id)) else {
                        return;
                    };
                    let gap = |p: &[Finger]| (p[0].x - p[1].x).hypot(p[0].y - p[1].y);
                    let (from, to) = (middle(start), middle(&[a, b]));
                    let travel = (to.0 - from.0).hypot(to.1 - from.1);
                    let stretch = (gap(&[a, b]) - gap(start)).abs();
                    if stretch > self.scale.slop * 2.0 && stretch > travel * 1.5 {
                        // A pinch: apps handle it themselves.
                        out.extend(start.map(press));
                        out.extend([a, b].map(|f| Control::touch(MOVE, f.id, f.x, f.y)));
                        self.state = State::Direct { down: vec![a, b] };
                    } else if travel > self.scale.slop {
                        self.state = State::Scroll { last: from };
                        self.scroll(a, b, out);
                    }
                }
                Action::Move => {}
                _ => self.state = State::Spent,
            },
            State::Scroll { .. } => match action {
                Action::Move if fingers.len() == 2 => self.scroll(fingers[0], fingers[1], out),
                Action::Move => {}
                _ => self.state = if last { State::Idle } else { State::Spent },
            },
            State::Spent => {
                if last {
                    self.state = State::Idle;
                }
            }
        }
    }

    fn scroll(&mut self, a: Finger, b: Finger, out: &mut Vec<Control>) {
        let State::Scroll { last } = &mut self.state else {
            return;
        };
        let to = middle(&[a, b]);
        if let Some(c) = wheel(*last, to, self.scale.notch, to) {
            *last = to;
            out.push(c);
        }
    }

    /// Releases whatever is pressed without it counting as a click.
    pub fn cancel(&mut self, out: &mut Vec<Control>) {
        if let State::Direct { down } = &self.state {
            if let Some(f) = down.first() {
                out.push(Control::touch(CANCEL, f.id, f.x, f.y));
            }
            // The server only forgets a finger on UP. Android ignores it after CANCEL.
            out.extend(down.iter().map(|f| Control::touch(UP, f.id, f.x, f.y)));
        }
        self.state = State::Idle;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;

    struct Run {
        g: Gestures,
        out: Vec<Control>,
    }

    fn run() -> Run {
        Run {
            g: Gestures::new(Scale {
                slop: 10.0,
                notch: 50.0,
            }),
            out: vec![],
        }
    }

    fn f(id: i64, x: f32, y: f32) -> Finger {
        Finger { id, x, y }
    }

    impl Run {
        fn t(&mut self, a: Action, fingers: &[Finger], changed: i64, now: i64) -> &mut Self {
            self.g.touch(a, fingers, changed, now, &mut self.out);
            self
        }
        fn actions(&self) -> Vec<(u8, i64)> {
            self.out
                .iter()
                .map(|c| match c {
                    Control::Touch { action, id, .. } => (*action, *id),
                    Control::Scroll { .. } => (99, 0),
                    _ => unreachable!(),
                })
                .collect()
        }
    }

    #[test]
    fn tap() {
        let mut r = run();
        r.t(Down, &[f(0, 5., 5.)], 0, 0);
        assert!(r.out.is_empty());
        r.t(Up, &[f(0, 6., 5.)], 0, 40);
        assert_eq!(r.actions(), [(DOWN, 0), (UP, 0)]);
        assert_eq!(r.g.deadline(), None);
    }

    #[test]
    fn long_press_starts_after_the_delay() {
        let mut r = run();
        r.t(Down, &[f(0, 5., 5.)], 0, 1000);
        assert_eq!(r.g.deadline(), Some(1090));
        r.g.tick(1089, &mut r.out);
        assert!(r.out.is_empty());
        r.g.tick(1090, &mut r.out);
        r.g.tick(1200, &mut r.out);
        assert_eq!(r.actions(), [(DOWN, 0)]);
    }

    #[test]
    fn drag_starts_where_the_finger_landed() {
        let mut r = run();
        r.t(Down, &[f(0, 5., 5.)], 0, 0)
            .t(Move, &[f(0, 9., 5.)], 0, 10)
            .t(Move, &[f(0, 40., 5.)], 0, 20);
        assert_eq!(r.out[0], Control::touch(DOWN, 0, 5., 5.));
        assert_eq!(r.out[1], Control::touch(MOVE, 0, 40., 5.));
        r.t(Up, &[f(0, 41., 5.)], 0, 30);
        assert_eq!(r.actions().len(), 3);
    }

    #[test]
    fn two_finger_scroll_never_clicks() {
        let mut r = run();
        let y = |d: f32| [f(0, 100., 100. + d), f(1, 200., 100. + d)];
        r.t(Down, &y(0.)[..1], 0, 0).t(Down, &y(0.), 1, 30);
        for i in 1..=10 {
            r.t(Move, &y(i as f32 * 10.), 0, 30 + i * 8);
        }
        r.t(Up, &y(100.), 1, 200)
            .t(Move, &[f(0, 150., 300.)], 0, 210)
            .t(Up, &y(100.)[..1], 0, 220);
        r.g.tick(9999, &mut r.out);
        assert!(r.actions().iter().all(|a| a.0 == 99));
        // 100 px down at 50 px per notch, nothing lost to the slop.
        let total: f32 = r
            .out
            .iter()
            .map(|c| if let Control::Scroll { v, .. } = c { *v } else { 0. })
            .sum();
        assert!((total - 2.0).abs() < 0.001, "{total}");
    }

    #[test]
    fn negative_notch_inverts_scrolling() {
        let mut r = run();
        r.g.set_scale(Scale {
            slop: 10.0,
            notch: -50.0,
        });
        let y = |d: f32| [f(0, 100., 100. + d), f(1, 200., 100. + d)];
        r.t(Down, &y(0.)[..1], 0, 0)
            .t(Down, &y(0.), 1, 30)
            .t(Move, &y(50.), 0, 60);
        assert!(matches!(r.out[..], [Control::Scroll { v: -1., .. }]));
    }

    #[test]
    fn two_finger_tap_is_one_right_click() {
        let mut r = run();
        let p = [f(0, 100., 100.), f(1, 200., 100.)];
        r.t(Down, &p[..1], 0, 0)
            .t(Down, &p, 1, 40)
            .t(Up, &p, 0, 120)
            .t(Up, &p[1..], 1, 130);
        assert_eq!(r.actions(), [(DOWN, MOUSE), (UP, MOUSE)]);
        assert!(matches!(
            r.out[0],
            Control::Touch {
                x: 150.,
                button: SECONDARY,
                buttons: SECONDARY,
                ..
            }
        ));
        assert!(matches!(
            r.out[1],
            Control::Touch {
                button: SECONDARY,
                buttons: 0,
                ..
            }
        ));
        // Held too long: not a click of any kind.
        let mut r = run();
        r.t(Down, &p[..1], 0, 0)
            .t(Down, &p, 1, 40)
            .t(Up, &p, 0, 800)
            .t(Up, &p[1..], 1, 810);
        assert!(r.out.is_empty());
    }

    #[test]
    fn pinch_passes_through_balanced() {
        let mut r = run();
        r.t(Down, &[f(0, 100., 100.)], 0, 0)
            .t(Down, &[f(0, 100., 100.), f(1, 200., 100.)], 1, 30)
            .t(Move, &[f(0, 80., 100.), f(1, 220., 100.)], 0, 60)
            .t(Up, &[f(0, 60., 100.), f(1, 240., 100.)], 1, 90)
            .t(Up, &[f(0, 60., 100.)], 0, 99);
        assert_eq!(
            r.actions(),
            [(DOWN, 0), (DOWN, 1), (MOVE, 0), (MOVE, 1), (UP, 1), (UP, 0)]
        );
    }

    #[test]
    fn cancel_releases_without_click_and_lost_up_recovers() {
        let mut r = run();
        r.t(Down, &[f(0, 5., 5.)], 0, 0);
        r.g.tick(90, &mut r.out);
        r.t(Cancel, &[f(0, 5., 5.)], 0, 100);
        assert_eq!(r.actions(), [(DOWN, 0), (CANCEL, 0), (UP, 0)]);
        r.out.clear();
        // Cancelled before the press was sent: nothing at all.
        r.t(Down, &[f(0, 5., 5.)], 0, 200).t(Cancel, &[f(0, 5., 5.)], 0, 210);
        assert!(r.out.is_empty());
        // UP never arrived, then a new gesture starts.
        r.t(Down, &[f(0, 5., 5.)], 0, 300);
        r.g.tick(400, &mut r.out);
        r.t(Down, &[f(0, 9., 9.)], 0, 500).t(Up, &[f(0, 9., 9.)], 0, 520);
        assert_eq!(r.actions(), [(DOWN, 0), (CANCEL, 0), (UP, 0), (DOWN, 0), (UP, 0)]);
    }

    #[test]
    fn any_sequence_leaves_nothing_pressed() {
        // Cheap pseudo-random walk over every transition.
        let mut seed = 12345u64;
        let mut rnd = |n: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        for _ in 0..3000 {
            let mut r = run();
            let (mut on, mut now): (Vec<Finger>, i64) = (vec![], 0);
            for _ in 0..rnd(25) {
                now += rnd(120) as i64;
                match rnd(5) {
                    0 | 1 if on.len() < 4 => {
                        let id = (0..4).find(|i| !on.iter().any(|f| f.id == *i)).unwrap();
                        on.push(f(id, rnd(500) as f32, rnd(500) as f32));
                        r.t(Down, &on, id, now);
                    }
                    2 if !on.is_empty() => {
                        let i = rnd(on.len() as u64) as usize;
                        r.t(Up, &on, on[i].id, now);
                        on.remove(i);
                    }
                    3 => r.g.tick(now, &mut r.out),
                    _ if !on.is_empty() => {
                        for x in &mut on {
                            x.x += rnd(40) as f32;
                        }
                        r.t(Move, &on, 0, now);
                    }
                    _ => {}
                }
            }
            while let Some(x) = on.last().copied() {
                r.t(Up, &on, x.id, now);
                on.pop();
            }
            let mut pressed = std::collections::BTreeSet::new();
            for (a, id) in r.actions() {
                match a {
                    DOWN => assert!(pressed.insert(id)),
                    UP => assert!(pressed.remove(&id)),
                    MOVE => assert!(pressed.contains(&id)),
                    _ => {}
                }
            }
            assert!(pressed.is_empty());
        }
    }
}
