//! The MCP server over standard input and output, and its registration in a client. The Rust counterpart of `apps/mcp`
//! and `packages/mcp-adapter`.
//!
//! No crate depends on it.

use std::process::ExitCode;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;

#[expect(clippy::print_stderr, reason = "the only thing this program does yet")]
fn main() -> ExitCode {
    eprintln!("The Rust MCP server is not available yet. Use the TypeScript application.");
    ExitCode::from(NOT_PORTED)
}
