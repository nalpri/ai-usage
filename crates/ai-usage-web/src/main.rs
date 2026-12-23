//! The web server: the public API, the event stream, file transfers and the static application, on the loopback only.
//! It reads SQLite and sends every mutation of the usage database to the engine.
//!
//! No crate depends on it.

use std::process::ExitCode;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;

#[expect(clippy::print_stderr, reason = "the only thing this program does yet")]
fn main() -> ExitCode {
    eprintln!("The Rust web server is not available yet. Use the TypeScript application.");
    ExitCode::from(NOT_PORTED)
}
