//! HTTPS to the Kukylink server: rustls + bundled Mozilla roots, no redirects, explicit timeouts.
use serde_json::Value;
use std::time::Duration;

pub enum NetErr {
    /// The server answered with this HTTP status.
    Status(u16),
    /// No answer (DNS, TCP, TLS, timeout).
    Transport(String),
}

impl std::fmt::Display for NetErr {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            NetErr::Status(s) => write!(f, "HTTP {s}"),
            NetErr::Transport(e) => write!(f, "{e}"),
        }
    }
}

#[derive(Clone)]
pub struct Http {
    agent: ureq::Agent,
}

impl Default for Http {
    fn default() -> Self {
        Self::new()
    }
}

impl Http {
    pub fn new() -> Http {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(15))
            .redirects(0)
            .user_agent(&format!("kukylink-rust/{}", crate::VERSION))
            .max_idle_connections(2)
            .build();
        Http { agent }
    }

    /// POST JSON, read JSON. `timeout` covers the whole exchange (long-poll included).
    pub fn post(&self, url: &str, body: &Value, token: Option<&str>, timeout: Duration) -> Result<Value, NetErr> {
        let mut rq = self.agent.post(url).timeout(timeout).set("Content-Type", "application/json")
            .set("Accept", "application/json, text/event-stream");
        if let Some(t) = token {
            rq = rq.set("Authorization", &format!("Bearer {t}"));
        }
        match rq.send_string(&body.to_string()) {
            Ok(r) => {
                let text = r.into_string().map_err(|e| NetErr::Transport(e.to_string()))?;
                if text.is_empty() { Ok(Value::Object(Default::default())) } else { serde_json::from_str(&text).map_err(|e| NetErr::Transport(e.to_string())) }
            }
            Err(ureq::Error::Status(s, _)) => Err(NetErr::Status(s)),
            Err(e) => Err(NetErr::Transport(short(&e))),
        }
    }

    /// POST a raw JSON-RPC line (stdio bridge), returning the raw body.
    pub fn post_raw(&self, url: &str, body: &str, token: &str, timeout: Duration) -> Result<(u16, String), NetErr> {
        let rq = self.agent.post(url).timeout(timeout).set("Content-Type", "application/json")
            .set("Accept", "application/json, text/event-stream").set("Authorization", &format!("Bearer {token}"));
        match rq.send_string(body) {
            Ok(r) => { let s = r.status(); Ok((s, r.into_string().unwrap_or_default())) }
            Err(ureq::Error::Status(s, r)) => Ok((s, r.into_string().unwrap_or_default())),
            Err(e) => Err(NetErr::Transport(short(&e))),
        }
    }

    pub fn get_json(&self, url: &str, timeout: Duration) -> Result<Value, NetErr> {
        match self.agent.get(url).timeout(timeout).call() {
            Ok(r) => serde_json::from_str(&r.into_string().map_err(|e| NetErr::Transport(e.to_string()))?).map_err(|e| NetErr::Transport(e.to_string())),
            Err(ureq::Error::Status(s, _)) => Err(NetErr::Status(s)),
            Err(e) => Err(NetErr::Transport(short(&e))),
        }
    }

    /// Streams a download to `dest`, at most `max` bytes. Returns the number of bytes written.
    pub fn download(&self, url: &str, dest: &std::path::Path, max: u64, timeout: Duration) -> Result<u64, NetErr> {
        let r = match self.agent.get(url).timeout(timeout).call() {
            Ok(r) => r,
            Err(ureq::Error::Status(s, _)) => return Err(NetErr::Status(s)),
            Err(e) => return Err(NetErr::Transport(short(&e))),
        };
        let mut f = std::fs::File::create(dest).map_err(|e| NetErr::Transport(e.to_string()))?;
        let mut rd = std::io::Read::take(r.into_reader(), max + 1);
        let n = std::io::copy(&mut rd, &mut f).map_err(|e| NetErr::Transport(e.to_string()))?;
        if n > max {
            return Err(NetErr::Transport("arquivo grande demais".into()));
        }
        Ok(n)
    }
}

fn short(e: &ureq::Error) -> String {
    match e {
        ureq::Error::Transport(t) => t.kind().to_string(),
        e => e.to_string(),
    }
}

/// Wait before retrying after the n-th failure: 2 s doubling up to 30 s, with up to 50% random jitter so that
/// thousands of computers do not all reconnect at the same instant after a server restart.
pub fn backoff(failures: u32) -> Duration {
    let base = (2000u64 << failures.min(4)).min(30_000);
    Duration::from_millis(base / 2 + crate::util::jitter(base / 2 + 1) + base / 4)
}
