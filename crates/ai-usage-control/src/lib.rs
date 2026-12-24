//! The private engine protocol: discovery through the rendezvous file, commands, events and status over authenticated
//! loopback HTTP, and the client the web server, the CLI and the MCP server share. The Rust counterpart of
//! `packages/usage-engine-control`.
//!
//! Report data never travels here: it stays in SQLite. The client sends the engine's token, so it accepts a numeric
//! loopback address only, uses no proxy (`ClientBuilder::no_proxy`) and refuses redirects (`redirect::Policy::none`).
//! `reqwest` does none of the three by itself.

pub mod bounds;
pub mod changes;
pub mod client;
pub mod command;
pub mod completion;
pub mod document;
pub mod envelope;
pub mod error;
pub mod event;
pub mod execution;
pub mod identity;
mod javascript;
pub mod output;
mod reading;
pub mod rendezvous;
pub mod routing;
pub mod source_control;
pub mod status;
mod stream;
pub mod token;
mod vocabulary;
pub mod work_thread;

/// The version both sides have to speak. A version is never used twice.
pub const PROTOCOL_VERSION: u64 = 5;
