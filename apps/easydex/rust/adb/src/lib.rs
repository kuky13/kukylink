//! Minimal ADB client written from the public AOSP protocol documentation.
//!
//! * [`pairing`]: wireless pairing with the six digit code (TLS 1.3 + SPAKE2).
//! * [`conn`]: authenticated TLS transport and stream multiplexing.
//! * [`service`]: shell commands and file push on top of a stream.

pub mod conn;
pub mod error;
#[cfg(any(test, feature = "fake"))]
pub mod fake;
pub mod identity;
pub mod pairing;
pub mod pubkey;
pub mod service;
pub mod spake2;
mod tls;
pub mod wire;

pub use conn::{Connection, Stream};
pub use error::{Error, Result};
pub use identity::Identity;
