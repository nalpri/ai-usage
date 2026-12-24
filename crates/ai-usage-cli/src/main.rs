//! The command line `ai-usage`: arguments, tables, CSV and JSON over the stored report, and commands to the engine. The
//! Rust counterpart of `apps/cli`.
//!
//! No crate depends on it.

mod arguments;
mod engine;
mod error;
mod output;
mod program;
mod quota;
mod style;
#[cfg(test)]
mod tests;
mod warnings;

use std::io::{self, IsTerminal as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_platform::clock::Clock;
use jiff::tz::TimeZone;
use tokio::runtime::Builder;
use tokio::signal::unix::{Signal, SignalKind, signal};
use tokio_util::sync::CancellationToken;

use error::CliError;
use program::{Program, report};

const ENGINE: &str = "ai-usage-engine";

const INTERRUPTED: u8 = 130;
const TERMINATED: u8 = 143;

fn main() -> ExitCode {
    let runtime = match Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => return failed(&CliError::Runtime(error)),
    };
    let code = runtime.block_on(run()).unwrap_or_else(|error| failed(&error));
    // A read of the store that nobody waits for any more is only told to stop. It writes nothing.
    runtime.shutdown_background();
    code
}

fn failed(error: &CliError) -> ExitCode {
    report(error, io::stderr());
    ExitCode::FAILURE
}

async fn run() -> Result<ExitCode, CliError> {
    let mut signals = Signals::listen().map_err(CliError::Runtime)?;
    let cancelled = CancellationToken::new();
    let program = program(&cancelled)?;
    let arguments: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|argument| argument.to_string_lossy().into_owned())
        .collect();
    let ending = program.run(&arguments, io::stdout(), io::stderr());
    let mut ending = std::pin::pin!(ending);
    let mut stopped_by = None;
    loop {
        tokio::select! {
            biased;
            code = &mut ending => return Ok(ExitCode::from(stopped_by.unwrap_or(code))),
            code = signals.next() => {
                // Who asks twice does not wait for the end. An engine that was started for the command goes with it.
                if stopped_by == Some(code) {
                    return Ok(ExitCode::from(code));
                }
                stopped_by = Some(code);
                cancelled.cancel();
            }
        }
    }
}

/// This process, as the environment describes it.
fn program(cancelled: &CancellationToken) -> Result<Program<'_>, CliError> {
    let own = std::env::current_exe().map_err(CliError::Runtime)?;
    // The programs of one installation are together in its `bin`.
    let programs = own.parent().unwrap_or(Path::new("/"));
    let paths = RuntimePaths::from_environment(programs.parent())?;
    let log_directory = std::env::var_os("AI_USAGE_LOG_DIR").map(PathBuf::from);
    if log_directory.is_some_and(|directory| !directory.is_absolute()) {
        return Err(CliError::LogDirectory);
    }
    Ok(Program {
        cancelled,
        clock: Clock::from_environment()?,
        engine: programs.join(ENGINE),
        is_terminal: io::stdout().is_terminal(),
        paths,
        zone: TimeZone::system(),
    })
}

/// The two ways to ask this program to stop, as the exit codes that say so.
struct Signals {
    interrupt: Signal,
    terminate: Signal,
}

impl Signals {
    fn listen() -> io::Result<Self> {
        Ok(Self {
            interrupt: signal(SignalKind::interrupt())?,
            terminate: signal(SignalKind::terminate())?,
        })
    }

    async fn next(&mut self) -> u8 {
        tokio::select! {
            _ = self.interrupt.recv() => INTERRUPTED,
            _ = self.terminate.recv() => TERMINATED,
        }
    }
}
