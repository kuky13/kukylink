use std::{fmt, io};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    Io(io::Error),
    Tls(String),
    /// The code typed by the user does not match the one on the device.
    WrongCode,
    /// The device does not know our key (never paired, or the pairing was removed).
    NotAuthorized,
    /// The device refused to open the requested service.
    Refused(String),
    Key(String),
    Protocol(String),
    Closed,
}

impl Error {
    /// Stable identifier shown to the UI, which owns the translated message.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Io(e) if e.kind() == io::ErrorKind::ConnectionRefused => "unreachable",
            Error::Io(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => "timeout",
            Error::Io(_) => "io",
            Error::Tls(_) => "tls",
            Error::WrongCode => "wrong_code",
            Error::NotAuthorized => "not_authorized",
            Error::Refused(_) => "refused",
            Error::Key(_) => "key",
            Error::Protocol(_) => "protocol",
            Error::Closed => "closed",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Io(e) => write!(f, "i/o: {e}"),
            Error::Tls(m) => write!(f, "tls: {m}"),
            Error::WrongCode => f.write_str("wrong pairing code"),
            Error::NotAuthorized => f.write_str("device does not recognise this key"),
            Error::Refused(s) => write!(f, "device refused service {s}"),
            Error::Key(m) => write!(f, "key: {m}"),
            Error::Protocol(m) => write!(f, "protocol: {m}"),
            Error::Closed => f.write_str("connection closed"),
        }
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Error::Io(e)
    }
}

impl From<rustls::Error> for Error {
    fn from(e: rustls::Error) -> Self {
        Error::Tls(e.to_string())
    }
}
