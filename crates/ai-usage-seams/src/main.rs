//! Functions of the candidate that no process, protocol or page exposes on its own, called directly by the verification
//! harness: `ai-usage-seams <operation>`, input as JSON on standard input, answer as JSON on standard output.
//!
//! It exists only with the `verification` feature, which no production build enables. No crate depends on it.

use std::process::ExitCode;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;

#[expect(clippy::print_stderr, reason = "the only thing this program does yet")]
fn main() -> ExitCode {
    eprintln!("The Rust verification seams is not available yet. Use the TypeScript application.");
    ExitCode::from(NOT_PORTED)
}
