//! The collection sources: bounded readers of local histories, adapters of the installed provider clients, and the
//! normalized observations, warnings and checkpoints they return. The Rust counterpart of `packages/local-collectors`
//! and of the history readers of `packages/local-machine`.
//!
//! A source publishes nothing and opens no usage database. The web server, the CLI and the MCP server never depend on
//! this crate, directly or not.

mod codex_app_server;
pub mod quota;
