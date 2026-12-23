//! The private engine protocol: discovery through the rendezvous file, commands, events and status over authenticated
//! loopback HTTP, and the client the web server, the CLI and the MCP server share. The Rust counterpart of
//! `packages/usage-engine-control`.
//!
//! Report data never travels here: it stays in SQLite. The client must refuse the proxy of the environment
//! (`reqwest::ClientBuilder::no_proxy`), because every address is the loopback.
