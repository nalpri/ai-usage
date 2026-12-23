//! The command line `ai-usage`: arguments, tables, CSV and JSON over the stored report, and commands to the engine. The
//! Rust counterpart of `apps/cli`.
//!
//! No crate depends on it.

use std::process::ExitCode;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;

#[expect(clippy::print_stderr, reason = "the only thing this program does yet")]
fn main() -> ExitCode {
    eprintln!("The Rust command line is not available yet. Use the TypeScript application.");
    ExitCode::from(NOT_PORTED)
}
