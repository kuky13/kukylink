//! Uses the glass like a laptop's trackpad: the finger pushes a pointer around.
//!
//! The desktop does not draw a pointer for injected events, so the viewer draws
//! one at [`Trackpad::cursor`].

use crate::{
    input::{Action, Finger, Scale, TWO_FINGER_TAP, middle, near, right_click, wheel},
    scrcpy::{CANCEL, Control, DOWN, HOVER, MOUSE, MOVE, PRIMARY, UP},
};

const TAP: i64 = 300;
const HOLD: i64 = 400;

enum State {
    Idle,
    One {
        start: Finger,
        last: Finger,
        since: i64,
        moved: bool,
    },
    /// The left button is down.
    Drag {
        last: Finger,
    },
    Two {
        start: [Finger; 2],
        since: i64,
        lifted: bool,
    },
    Scroll {
        last: (f32, f32),
    },
    Spent,
}

pub struct Trackpad {
    state: State,
    scale: Scale,
    speed: f32,
    size: (f32, f32),
    cursor: Option<(f32, f32)>,
}

impl Default for Trackpad {
    fn default() -> Self {
        Self {
            state: State::Idle,
            scale: Scale {
                slop: 16.0,
                notch: 64.0,
            },
            speed: 1.0,
            size: (1.0, 1.0),
            cursor: None,
        }
    }
}

impl Trackpad {
    pub fn configure(&mut self, scale: Scale, speed: f32, size: (u32, u32)) {
        self.scale = scale;
        self.speed = speed;
        self.resize(size);
    }

    pub fn resize(&mut self, size: (u32, u32)) {
        self.size = (size.0.max(1) as f32, size.1.max(1) as f32);
    }

    /// Where the pointer is, in video pixels.
    pub fn cursor(&self) -> (f32, f32) {
        let (x, y) = self.cursor.unwrap_or((self.size.0 / 2.0, self.size.1 / 2.0));
        (x.clamp(0.0, self.size.0 - 1.0), y.clamp(0.0, self.size.1 - 1.0))
    }

    fn mouse(&self, action: u8, button: u32, buttons: u32) -> Control {
        let (x, y) = self.cursor();
        Control::Touch {
            action,
            id: MOUSE,
            x,
            y,
            pressure: if buttons == 0 { 0.0 } else { 1.0 },
            button,
            buttons,
        }
    }

    fn push(&mut self, from: Finger, to: Finger) {
        let (x, y) = self.cursor();
        self.cursor = Some((x + (to.x - from.x) * self.speed, y + (to.y - from.y) * self.speed));
        self.cursor = Some(self.cursor());
    }

    pub fn deadline(&self) -> Option<i64> {
        match self.state {
            State::One {
                since, moved: false, ..
            } => Some(since + HOLD),
            _ => None,
        }
    }

    /// Holding still grabs whatever is under the pointer.
    pub fn tick(&mut self, now: i64, out: &mut Vec<Control>) {
        if let State::One {
            last,
            since,
            moved: false,
            ..
        } = self.state
            && now >= since + HOLD
        {
            out.push(self.mouse(DOWN, PRIMARY, PRIMARY));
            self.state = State::Drag { last };
        }
    }

    /// Same contract as [`Gestures::touch`](crate::input::Gestures::touch).
    pub fn touch(&mut self, action: Action, fingers: &[Finger], changed: i64, now: i64, out: &mut Vec<Control>) {
        if fingers.is_empty() {
            return;
        }
        if action == Action::Cancel {
            return self.cancel(out);
        }
        let alone = fingers.len() == 1;
        if action == Action::Down && alone {
            self.cancel(out);
            self.state = State::One {
                start: fingers[0],
                last: fingers[0],
                since: now,
                moved: false,
            };
            return;
        }
        let find = |id| fingers.iter().copied().find(|f| f.id == id);
        match self.state {
            State::One {
                start,
                last,
                since,
                moved,
            } => match action {
                Action::Move => {
                    let Some(f) = find(start.id) else { return };
                    if !moved && near(f, start, self.scale.slop) {
                        return;
                    }
                    // Starts from where the slop ended, so the pointer does not jump.
                    if moved {
                        self.push(last, f);
                        out.push(self.mouse(HOVER, 0, 0));
                    }
                    self.state = State::One {
                        start,
                        last: f,
                        since,
                        moved: true,
                    };
                }
                Action::Up => {
                    if !moved && now - since <= TAP {
                        out.push(self.mouse(DOWN, PRIMARY, PRIMARY));
                        out.push(self.mouse(UP, PRIMARY, 0));
                    }
                    self.state = State::Idle;
                }
                Action::Down if fingers.len() == 2 => {
                    let second = find(changed).unwrap_or(fingers[1]);
                    let first = find(start.id).unwrap_or(last);
                    self.state = State::Two {
                        start: [first, second],
                        since: now,
                        lifted: false,
                    };
                }
                _ => self.state = State::Spent,
            },
            State::Drag { last } => match action {
                Action::Move => {
                    if let Some(f) = find(last.id)
                        && f != last
                    {
                        self.push(last, f);
                        out.push(self.mouse(MOVE, 0, PRIMARY));
                        self.state = State::Drag { last: f };
                    }
                }
                Action::Up if changed == last.id => {
                    out.push(self.mouse(UP, PRIMARY, 0));
                    self.state = if alone { State::Idle } else { State::Spent };
                }
                _ => {}
            },
            State::Two { start, since, lifted } => match action {
                Action::Up if alone => {
                    if lifted && now - since <= TWO_FINGER_TAP {
                        let (x, y) = self.cursor();
                        out.extend(right_click(x, y));
                    }
                    self.state = State::Idle;
                }
                Action::Up => {
                    self.state = State::Two {
                        start,
                        since,
                        lifted: true,
                    }
                }
                Action::Move if !lifted => {
                    let (Some(a), Some(b)) = (find(start[0].id), find(start[1].id)) else {
                        return;
                    };
                    let (from, to) = (middle(&start), middle(&[a, b]));
                    if (to.0 - from.0).hypot(to.1 - from.1) > self.scale.slop {
                        self.state = State::Scroll { last: from };
                        self.scroll(to, out);
                    }
                }
                Action::Move => {}
                _ => self.state = State::Spent,
            },
            State::Scroll { .. } => match action {
                Action::Move if fingers.len() == 2 => self.scroll(middle(fingers), out),
                Action::Move => {}
                _ => self.state = if alone { State::Idle } else { State::Spent },
            },
            State::Idle | State::Spent => {
                if action == Action::Up && alone {
                    self.state = State::Idle;
                }
            }
        }
    }

    fn scroll(&mut self, to: (f32, f32), out: &mut Vec<Control>) {
        let at = self.cursor();
        if let State::Scroll { last } = &mut self.state
            && let Some(c) = wheel(*last, to, self.scale.notch, at)
        {
            *last = to;
            out.push(c);
        }
    }

    pub fn cancel(&mut self, out: &mut Vec<Control>) {
        if let State::Drag { .. } = self.state {
            out.push(self.mouse(CANCEL, 0, PRIMARY));
            out.push(self.mouse(UP, PRIMARY, 0));
        }
        self.state = State::Idle;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;

    fn pad(speed: f32) -> Trackpad {
        let mut t = Trackpad::default();
        t.configure(
            Scale {
                slop: 10.0,
                notch: 50.0,
            },
            speed,
            (1000, 500),
        );
        t
    }

    fn f(id: i64, x: f32, y: f32) -> Finger {
        Finger { id, x, y }
    }

    fn kinds(out: &[Control]) -> Vec<(u8, u32, u32)> {
        out.iter()
            .map(|c| match c {
                Control::Touch {
                    action,
                    id: MOUSE,
                    button,
                    buttons,
                    ..
                } => (*action, *button, *buttons),
                Control::Scroll { .. } => (99, 0, 0),
                _ => panic!("{c:?}"),
            })
            .collect()
    }

    #[test]
    fn finger_pushes_the_pointer_and_stays_inside() {
        let (mut t, mut o) = (pad(2.0), vec![]);
        assert_eq!(t.cursor(), (500., 250.));
        t.touch(Down, &[f(0, 10., 10.)], 0, 0, &mut o);
        t.touch(Move, &[f(0, 30., 10.)], 0, 10, &mut o);
        assert_eq!(t.cursor(), (500., 250.));
        t.touch(Move, &[f(0, 60., 20.)], 0, 20, &mut o);
        assert_eq!(t.cursor(), (560., 270.));
        t.touch(Move, &[f(0, 900., 900.)], 0, 30, &mut o);
        assert_eq!(t.cursor(), (999., 499.));
        t.touch(Up, &[f(0, 900., 900.)], 0, 40, &mut o);
        assert_eq!(kinds(&o), [(HOVER, 0, 0); 2]);
        // The next stroke continues from there.
        t.touch(Down, &[f(0, 900., 900.)], 0, 100, &mut o);
        t.touch(Move, &[f(0, 850., 900.)], 0, 110, &mut o);
        t.touch(Move, &[f(0, 840., 900.)], 0, 120, &mut o);
        assert_eq!(t.cursor(), (979., 499.));
    }

    #[test]
    fn tap_clicks_at_the_pointer_not_at_the_finger() {
        let (mut t, mut o) = (pad(1.0), vec![]);
        t.touch(Down, &[f(0, 10., 10.)], 0, 0, &mut o);
        t.touch(Up, &[f(0, 12., 10.)], 0, 80, &mut o);
        assert_eq!(kinds(&o), [(DOWN, PRIMARY, PRIMARY), (UP, PRIMARY, 0)]);
        assert!(matches!(o[0], Control::Touch { x: 500., y: 250., .. }));
    }

    #[test]
    fn hold_then_move_drags() {
        let (mut t, mut o) = (pad(1.0), vec![]);
        t.touch(Down, &[f(0, 10., 10.)], 0, 0, &mut o);
        assert_eq!(t.deadline(), Some(400));
        t.tick(399, &mut o);
        assert!(o.is_empty());
        t.tick(400, &mut o);
        t.touch(Move, &[f(0, 40., 10.)], 0, 450, &mut o);
        t.touch(Up, &[f(0, 40., 10.)], 0, 500, &mut o);
        assert_eq!(
            kinds(&o),
            [(DOWN, PRIMARY, PRIMARY), (MOVE, 0, PRIMARY), (UP, PRIMARY, 0)]
        );
        assert_eq!(t.cursor(), (530., 250.));
    }

    #[test]
    fn two_fingers_scroll_or_right_click() {
        let (mut t, mut o) = (pad(1.0), vec![]);
        let y = |d: f32| [f(0, 100., 100. + d), f(1, 200., 100. + d)];
        t.touch(Down, &y(0.)[..1], 0, 0, &mut o);
        t.touch(Down, &y(0.), 1, 20, &mut o);
        t.touch(Move, &y(50.), 0, 40, &mut o);
        t.touch(Up, &y(50.), 1, 60, &mut o);
        t.touch(Up, &y(50.)[..1], 0, 70, &mut o);
        assert!(matches!(
            o[..],
            [Control::Scroll {
                x: 500.,
                y: 250.,
                v: 1.,
                ..
            }]
        ));
        o.clear();
        t.touch(Down, &y(0.)[..1], 0, 1000, &mut o);
        t.touch(Down, &y(0.), 1, 1020, &mut o);
        t.touch(Up, &y(0.), 0, 1100, &mut o);
        t.touch(Up, &y(0.)[1..], 1, 1110, &mut o);
        assert_eq!(kinds(&o), [(DOWN, 2, 2), (UP, 2, 0)]);
    }

    #[test]
    fn cancel_and_lost_up_release_the_button() {
        for again in [Cancel, Down] {
            let (mut t, mut o) = (pad(1.0), vec![]);
            t.touch(Down, &[f(0, 10., 10.)], 0, 0, &mut o);
            t.tick(500, &mut o);
            t.touch(again, &[f(0, 10., 10.)], 0, 600, &mut o);
            assert_eq!(kinds(&o).last(), Some(&(UP, PRIMARY, 0)));
            o.clear();
            t.cancel(&mut o);
            assert!(o.is_empty());
        }
    }
}
