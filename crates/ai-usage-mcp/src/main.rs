//! The MCP server over standard input and output, and its registration in a client. The Rust counterpart of `apps/mcp`
//! and `packages/mcp-adapter`.
//!
//! No crate depends on it.

mod arguments;
mod delegation;
mod engine;
mod message;
mod parameters;
mod registration;
mod server;
mod store;
mod tools;

use std::error::Error;
use std::ffi::OsString;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use ai_usage_config::paths::{PathsError, RuntimePaths, resolve_from};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::time_zone;
use tokio::runtime::{Builder, Runtime};

use engine::Engine;
use registration::{Answer, Failure, Registered};
use server::Server;
use store::Store;

const USAGE: &str = "Usage: ai-usage-mcp
       ai-usage-mcp register codex
       ai-usage-mcp register json <absolute path of .mcp.json or mcp.json>
       ai-usage-mcp register opencode [absolute path of opencode.json or opencode.jsonc]
";
/// `EX_USAGE` of sysexits.h: nothing was attempted.
const MISUSED: u8 = 64;
/// The name of this server is taken in the configuration of the client.
const REFUSED: u8 = 2;

fn main() -> ExitCode {
    let arguments: Vec<OsString> = std::env::args_os().skip(1).collect();
    let ended = match arguments.split_first() {
        None => serve().map_err(|_| "ai-usage MCP failed to start.\n".to_owned()),
        Some((command, client)) if command == "register" => register(client),
        Some(_) => {
            tell(USAGE);
            return ExitCode::from(MISUSED);
        }
    };
    ended.unwrap_or_else(|failure| {
        tell(&failure);
        ExitCode::FAILURE
    })
}

/// On the standard error, as nothing but the protocol goes to a client. Where nobody hears it, nobody can be told either.
fn tell(text: &str) {
    drop(io::stderr().write_all(text.as_bytes()));
}

fn serve() -> Result<ExitCode, Box<dyn Error>> {
    let paths = paths(&own_path()?)?;
    let server = Server {
        engine: Engine::of(&paths),
        is_delegated: std::env::var_os("AI_USAGE_DELEGATION_DEPTH").is_some(),
        store: Store {
            path: paths.database,
            clock: Clock::from_environment()?,
            zone: time_zone::of_host(),
        },
        tools: tools::definitions()?,
    };
    let runtime = runtime()?;
    runtime.block_on(server.serve(tokio::io::stdin(), tokio::io::stdout()));
    // A read may still wait for a client that says nothing, and a write for one that reads nothing.
    runtime.shutdown_background();
    Ok(ExitCode::SUCCESS)
}

fn register(client: &[OsString]) -> Result<ExitCode, String> {
    let failed = || "ai-usage MCP registration failed.\n".to_owned();
    let program = own_path().map_err(|_| failed())?;
    let paths = paths(&program).map_err(|_| failed())?;
    let program = program.to_str().ok_or_else(failed)?;
    let Answer { registered, advice } = match registration::register(client, &paths, program) {
        Ok(answer) => answer,
        Err(Failure::Stopped { exit_code }) => return Ok(ExitCode::from(exit_code)),
        Err(failure) => return Err(failure.text(program)),
    };
    // It is registered even if nobody hears it, and the exit code says so.
    drop(io::stdout().write_all(format!("{}\n", registered.to_value()).as_bytes()));
    // A program reads the line above. This is for whoever typed the command.
    tell(&advice);
    Ok(match registered {
        Registered::Created | Registered::Unchanged => ExitCode::SUCCESS,
        Registered::NameTaken => ExitCode::from(REFUSED),
    })
}

/// Clients start this program from anywhere, so it does not matter how it was typed.
fn own_path() -> io::Result<PathBuf> {
    Ok(resolve_from(Path::new("/"), &std::env::current_exe()?))
}

fn paths(program: &Path) -> Result<RuntimePaths, PathsError> {
    // The programs of one installation are together in its `bin`.
    RuntimePaths::from_environment(program.parent().and_then(Path::parent))
}

fn runtime() -> io::Result<Runtime> {
    Builder::new_current_thread().enable_all().build()
}
