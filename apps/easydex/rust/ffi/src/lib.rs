//! JNI bridge for `solutions.kuky.easydex.core.Native`.
//!
//! Sessions are named by a number and looked up in a table, so a stale handle
//! from Kotlin does nothing instead of touching freed memory. Panics never cross.

use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr},
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{
        Arc, LazyLock, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};

use easydex_adb::{Connection, Error, Identity, pairing, service};
use easydex_core::{
    Event, Session,
    diag::Log,
    input::{Action, Finger, Gestures, Scale},
    profile::Preset,
    scrcpy::{self, Codec, Control, Display},
    session::Config,
    trackpad::Trackpad,
};
use jni::{
    JNIEnv,
    objects::{JByteArray, JClass, JFloatArray, JLongArray, JString},
    sys::{jboolean, jfloat, jint, jintArray, jlong, jstring},
};

struct Entry {
    session: Arc<Session>,
    gestures: Mutex<Gestures>,
    trackpad: Mutex<Trackpad>,
}

static SESSIONS: LazyLock<Mutex<HashMap<i64, Arc<Entry>>>> = LazyLock::new(Mutex::default);
static NEXT: AtomicI64 = AtomicI64::new(1);
static LOG: LazyLock<Arc<Log>> = LazyLock::new(Arc::default);

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn entry(handle: jlong) -> Option<Arc<Entry>> {
    lock(&SESSIONS).get(&handle).cloned()
}

/// What Kotlin receives as the message of a `NativeException`.
struct Failure(&'static str);

impl From<Error> for Failure {
    fn from(e: Error) -> Self {
        LOG.add(&format!("error {}: {e}", e.code()));
        Failure(e.code())
    }
}

impl From<jni::errors::Error> for Failure {
    fn from(_: jni::errors::Error) -> Self {
        Failure("bridge")
    }
}

impl From<std::io::Error> for Failure {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e).into()
    }
}

/// Runs `f`, turning errors and panics into a Java exception.
fn guard<'l, T>(env: &mut JNIEnv<'l>, fallback: T, f: impl FnOnce(&mut JNIEnv<'l>) -> Result<T, Failure>) -> T {
    let code = match catch_unwind(AssertUnwindSafe(|| f(env))) {
        Ok(Ok(v)) => return v,
        Ok(Err(Failure(code))) => code,
        Err(_) => {
            LOG.add("internal error");
            "internal"
        }
    };
    if !env.exception_check().unwrap_or(true) {
        let _ = env.throw_new("solutions/kuky/easydex/core/NativeException", code);
    }
    fallback
}

/// For calls on the touch path: no exceptions, a failure is simply ignored.
fn quiet<T>(fallback: T, f: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(fallback)
}

fn loopback(port: jint) -> Result<SocketAddr, Failure> {
    match u16::try_from(port) {
        Ok(p) if p != 0 => Ok((Ipv4Addr::LOCALHOST, p).into()),
        _ => Err(Failure("unreachable")),
    }
}

fn identity(env: &JNIEnv, key: &JByteArray) -> Result<Identity, Failure> {
    Ok(Identity::from_pkcs8(&env.convert_byte_array(key)?)?)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_pair<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    port: jint,
    code: JString<'l>,
    key: JByteArray<'l>,
) {
    guard(&mut env, (), |env| {
        let code: String = env.get_string(&code)?.into();
        pairing::pair(loopback(port)?, &code, &identity(env, &key)?)?;
        LOG.add("paired");
        Ok(())
    })
}

/// Connects, runs one command and returns its standard output.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_shell<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    port: jint,
    key: JByteArray<'l>,
    command: JString<'l>,
) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let command: String = env.get_string(&command)?.into();
        let conn = Connection::open(loopback(port)?, &identity(env, &key)?)?;
        let out = service::shell(&conn, &command, Duration::from_secs(15))?;
        if out.status != 0 {
            LOG.add(&format!("command ended with {}: {}", out.status, out.stderr));
            return Err(Failure("command"));
        }
        Ok(env.new_string(out.stdout)?.into_raw())
    })
}

/// `[width, height, dpi, fps, bitrate]` for a preset on a screen of this size.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_preset<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    index: jint,
    a: jint,
    b: jint,
) -> jintArray {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let p = Preset::ALL.get(index as usize).ok_or(Failure("bridge"))?;
        let d = p.display(a.max(1) as u32, b.max(1) as u32);
        let array = env.new_int_array(5)?;
        env.set_int_array_region(
            &array,
            0,
            &[d.width, d.height, d.dpi, d.fps, d.bitrate].map(|v| v as jint),
        )?;
        Ok(array.into_raw())
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_start<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    port: jint,
    key: JByteArray<'l>,
    server: JByteArray<'l>,
    width: jint,
    height: jint,
    dpi: jint,
    fps: jint,
    bitrate: jint,
    h265: jboolean,
) -> jlong {
    guard(&mut env, 0, |env| {
        let [width, height, dpi, fps, bitrate] = [width, height, dpi, fps, bitrate].map(|v| v.max(0) as u32);
        let cfg = Config {
            addr: loopback(port)?,
            display: Display {
                width,
                height,
                dpi,
                fps,
                bitrate,
            },
            codec: if h265 != 0 { Codec::H265 } else { Codec::H264 },
            server: env.convert_byte_array(&server)?,
            sha256: scrcpy::SERVER_SHA256,
            pc: false,
        };
        let session = Session::start(identity(env, &key)?, cfg, LOG.clone())?;
        let gestures = Mutex::new(Gestures::new(Scale {
            slop: 16.0,
            notch: 64.0,
        }));
        let handle = NEXT.fetch_add(1, Ordering::SeqCst);
        let trackpad = Mutex::default();
        let entry = Entry {
            session,
            gestures,
            trackpad,
        };
        lock(&SESSIONS).insert(handle, Arc::new(entry));
        Ok(handle)
    })
}

/// Waits up to `timeout` ms. Returns `state <name>`, `size <w> <h>`,
/// `ended` or `ended <code>`, or null if nothing happened.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_poll<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    handle: jlong,
    timeout: jint,
) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        let event = match entry(handle) {
            Some(e) => e.session.poll(Duration::from_millis(timeout.max(0) as u64)),
            None => Some(Event::Ended(None)),
        };
        let text = match event {
            None => return Ok(std::ptr::null_mut()),
            Some(Event::State(s)) => format!("state {s:?}"),
            Some(Event::Size(w, h)) => format!("size {w} {h}"),
            Some(Event::Ended(None)) => "ended".into(),
            Some(Event::Ended(Some(code))) => format!("ended {code}"),
            // Only the PC viewer asks for these.
            Some(Event::Clipboard(_) | Event::Pushed(..)) => return Ok(std::ptr::null_mut()),
        };
        Ok(env.new_string(text)?.into_raw())
    })
}

/// Returns a socket that carries the video from the next keyframe on. The
/// caller owns it, and closing it is enough to detach.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_attach<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    handle: jlong,
) -> jint {
    guard(&mut env, -1, |_| {
        let e = entry(handle).ok_or(Failure("closed"))?;
        attach(&e.session)
    })
}

#[cfg(unix)]
fn attach(session: &Session) -> Result<jint, Failure> {
    use std::os::{fd::IntoRawFd, unix::net::UnixStream};
    let (ours, theirs) = UnixStream::pair()?;
    // A viewer that stops reading is dropped before the server's own limit of 10 s.
    ours.set_write_timeout(Some(Duration::from_secs(2)))?;
    session.attach(Box::new(ours));
    Ok(theirs.into_raw_fd())
}

#[cfg(not(unix))]
fn attach(_: &Session) -> Result<jint, Failure> {
    Err(Failure("bridge"))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_detach(_: JNIEnv, _: JClass, handle: jlong) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            let mut out = Vec::new();
            lock(&e.gestures).cancel(&mut out);
            lock(&e.trackpad).cancel(&mut out);
            out.into_iter().for_each(|c| e.session.send(c));
            e.session.detach();
        }
    })
}

/// Feeds one touch event. Returns when `tick` is due, or -1. With `pointer` above
/// zero the glass is a trackpad and that is the pointer's speed.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_touch<'l>(
    env: JNIEnv<'l>,
    _: JClass<'l>,
    handle: jlong,
    action: jint,
    changed: jint,
    ids: JLongArray<'l>,
    xy: JFloatArray<'l>,
    now: jlong,
    slop: jfloat,
    notch: jfloat,
    pointer: jfloat,
) -> jlong {
    quiet(-1, || {
        let Some(e) = entry(handle) else { return -1 };
        let count = env.get_array_length(&ids).unwrap_or(0).clamp(0, 10) as usize;
        let (mut id, mut pos) = ([0i64; 10], [0f32; 20]);
        if env.get_long_array_region(&ids, 0, &mut id[..count]).is_err()
            || env.get_float_array_region(&xy, 0, &mut pos[..count * 2]).is_err()
        {
            let _ = env.exception_clear();
            return -1;
        }
        let fingers: Vec<Finger> = (0..count)
            .map(|i| Finger {
                id: id[i],
                x: pos[i * 2],
                y: pos[i * 2 + 1],
            })
            .collect();
        let action = match action {
            0 => Action::Down,
            1 => Action::Up,
            2 => Action::Move,
            _ => Action::Cancel,
        };
        let scale = Scale {
            slop: slop.max(1.0),
            notch: if notch < 0.0 { notch.min(-1.0) } else { notch.max(1.0) },
        };
        let mut out = Vec::new();
        let deadline = if pointer > 0.0 {
            let mut t = lock(&e.trackpad);
            t.configure(scale, pointer, e.session.size().unwrap_or((1, 1)));
            t.touch(action, &fingers, changed as i64, now, &mut out);
            t.deadline()
        } else {
            let mut g = lock(&e.gestures);
            g.set_scale(scale);
            g.touch(action, &fingers, changed as i64, now, &mut out);
            g.deadline()
        };
        out.into_iter().for_each(|c| e.session.send(c));
        deadline.unwrap_or(-1)
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_tick(_: JNIEnv, _: JClass, handle: jlong, now: jlong) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            let mut out = Vec::new();
            lock(&e.gestures).tick(now, &mut out);
            lock(&e.trackpad).tick(now, &mut out);
            out.into_iter().for_each(|c| e.session.send(c));
        }
    })
}

/// The trackpad's pointer in video pixels: x in the high half, y in the low one.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_cursor(_: JNIEnv, _: JClass, handle: jlong) -> jlong {
    quiet(0, || {
        let Some(e) = entry(handle) else { return 0 };
        let mut t = lock(&e.trackpad);
        t.resize(e.session.size().unwrap_or((1, 1)));
        let (x, y) = t.cursor();
        ((x as jlong) << 32) | y as jlong
    })
}

/// A physical mouse. `action` is a MotionEvent action: down, up, move or hover.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_mouse(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
    action: jint,
    x: jfloat,
    y: jfloat,
    button: jint,
    buttons: jint,
) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            e.session.send(Control::Touch {
                action: action as u8,
                id: scrcpy::MOUSE,
                x,
                y,
                pressure: if buttons == 0 { 0.0 } else { 1.0 },
                button: button as u32,
                buttons: buttons as u32,
            });
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_wheel(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
    x: jfloat,
    y: jfloat,
    h: jfloat,
    v: jfloat,
) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            e.session.send(Control::Scroll { x, y, h, v, buttons: 0 });
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_key(
    _: JNIEnv,
    _: JClass,
    handle: jlong,
    action: jint,
    code: jint,
    repeat: jint,
    meta: jint,
) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            let [code, repeat, meta] = [code, repeat, meta].map(|v| v as u32);
            e.session.send(Control::Key {
                action: action as u8,
                code,
                repeat,
                meta,
            });
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_closeRecents(_: JNIEnv, _: JClass, handle: jlong) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            e.session.close_recents();
        }
    })
}

/// Asks for an orderly stop. `poll` reports when it is done.
#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_stop(_: JNIEnv, _: JClass, handle: jlong) {
    quiet((), || {
        if let Some(e) = entry(handle) {
            e.session.stop();
        }
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_free(_: JNIEnv, _: JClass, handle: jlong) {
    quiet((), || drop(lock(&SESSIONS).remove(&handle)))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_note<'l>(
    mut env: JNIEnv<'l>,
    _: JClass<'l>,
    text: JString<'l>,
) {
    guard(&mut env, (), |env| {
        let text: String = env.get_string(&text)?.into();
        LOG.add(&text);
        Ok(())
    })
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_solutions_kuky_easydex_core_Native_log<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) -> jstring {
    guard(&mut env, std::ptr::null_mut(), |env| {
        Ok(env.new_string(LOG.text())?.into_raw())
    })
}
