//! The usage engine: `serve`, `once`, `check` and `backup`. The one process that owns the writer lease, the schedule of
//! the sources, publication, the workers and the control server. The Rust counterpart of `apps/usage-engine` and
//! `packages/usage-engine-runtime`.
//!
//! No crate depends on it.

use std::process::ExitCode;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;

#[expect(clippy::print_stderr, reason = "the only thing this program does yet")]
fn main() -> ExitCode {
    eprintln!("The Rust usage engine is not available yet. Use the TypeScript application.");
    ExitCode::from(NOT_PORTED)
}
