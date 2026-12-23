//! The private engine protocol: discovery through the rendezvous file, commands, events and status over authenticated
//! loopback HTTP, and the client the web server, the CLI and the MCP server share. The Rust counterpart of
//! `packages/usage-engine-control`.
//!
//! Report data never travels here: it stays in SQLite. The client sends the engine's token, so it accepts a numeric
//! loopback address only, uses no proxy (`ClientBuilder::no_proxy`) and refuses redirects (`redirect::Policy::none`).
//! `reqwest` does none of the three by itself.
