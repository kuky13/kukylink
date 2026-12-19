//! Kukylink native agent.
//!
//! Drop-in replacement for `client-node/kukylink.mjs`: same `~/.kukylink/config.json`, same wire protocol
//! (`/node/poll` long-poll + `/node/result`), same tool names, arguments and messages. A computer paired by the
//! Node agent keeps working with this binary and vice versa.
//!
//! Layout:
//! - [`util`]      time formatting, sizes, small helpers shared by everything
//! - [`policy`]    the rules that decide what the AI may touch (secret files, skipped folders, vital paths)
//! - [`workspace`] the shared folder and every tool the AI can call on it
//! - [`config`]    config/state files, the log
//! - [`net`]       HTTPS (rustls, bundled roots) with timeouts and backoff with jitter
//! - [`daemon`]    the background loop: poll, run jobs on a bounded pool, report results
//! - [`service`]   autostart (systemd user unit, launchd, Windows Startup, Termux:Boot) and process control
//! - [`cli`]       terminal commands (status, pasta, edicao, comandos, admin, rodar, chamar, mcp...)
pub mod cli;
pub mod config;
pub mod daemon;
pub mod net;
pub mod policy;
pub mod service;
pub mod update;
pub mod util;
pub mod workspace;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
