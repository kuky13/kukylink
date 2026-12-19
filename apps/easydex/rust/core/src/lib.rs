//! Everything between the ADB transport and the Android user interface.

pub mod diag;
pub mod input;
pub mod janitor;
pub mod profile;
pub mod scrcpy;
pub mod session;
pub mod trackpad;

pub use session::{Event, Session, State};
