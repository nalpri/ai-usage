//! The command line `ai-usage`: arguments, tables, CSV and JSON over the stored report, and commands to the engine. The
//! Rust counterpart of `apps/cli`.
//!
//! No crate depends on it.

mod arguments;
mod cursor;
mod delegation;
mod engine;
mod error;
mod fields;
mod machine;
mod merge;
mod output;
mod program;
mod projects;
mod quota;
mod report;
mod snapshot;
mod snapshot_file;
mod stream;
mod style;
#[cfg(test)]
mod tests;
mod warnings;
mod work;

use std::io::{self, IsTerminal as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::identity::InstanceId;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::{Console, EventLog, Losses, Origin, Outcome, settings};
use ai_usage_platform::process::session;
use ai_usage_platform::time_zone;
use tokio::runtime::Builder;
use tokio::signal::unix::{Signal, SignalKind, signal};
use tokio_util::sync::CancellationToken;

use error::CliError;
use output::Output;
use program::{FAILED, Program, failure_line, tell_failure};
use style::Colours;

const ENGINE: &str = "ai-usage-engine";

const HUNG_UP: u8 = 129;
const INTERRUPTED: u8 = 130;
const TERMINATED: u8 = 143;

fn main() -> ExitCode {
    // An engine that this program starts begins as this program.
    if let Some(code) = session::enter() {
        return code;
    }
    let code = Builder::new_current_thread().enable_all().build().and_then(|runtime| {
        let code = runtime.block_on(run());
        // A read of the store that nobody waits for any more is only told to stop. It writes nothing. What another
        // program did not read yet is lost when the person asked twice.
        runtime.shutdown_background();
        code
    });
    code.unwrap_or_else(|error| {
        // Nothing was begun. There is nothing to do either when this cannot be written.
        let line = failure_line(&CliError::Runtime(error), colours_of_errors());
        let _is_read = io::stderr().write_all(line.as_bytes());
        ExitCode::FAILURE
    })
}

async fn run() -> io::Result<ExitCode> {
    let mut signals = Signals::listen()?;
    let (cancelled, hung_up) = (CancellationToken::new(), CancellationToken::new());
    let output = Output::of(io::stdout(), hung_up.clone())?;
    let errors = Output::of(io::stderr(), hung_up.clone())?;
    let arguments: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|argument| argument.to_string_lossy().into_owned())
        .collect();
    let ending = async {
        let program = match program(&cancelled) {
            Ok(program) => program,
            Err(error) => {
                tell_failure(&error, &errors, colours_of_errors()).await;
                return FAILED;
            }
        };
        let ended = program.run(&arguments, &output, &errors).await;
        if let Err(error) = &ended {
            tell_failure(error, &errors, colours_of_errors()).await;
        }
        program.log.finished().await;
        ended.unwrap_or(FAILED)
    };
    let mut ending = std::pin::pin!(ending);
    let mut heard = Vec::new();
    // The code of the last signal, but nothing changes the one of a terminal that was closed.
    let mut told = None;
    loop {
        tokio::select! {
            biased;
            code = &mut ending => return Ok(ExitCode::from(told.unwrap_or(code))),
            code = signals.next() => {
                if told != Some(HUNG_UP) {
                    told = Some(code);
                }
                // Who asks twice in the same way does not wait for the end, whatever came in between. An engine that was
                // started for the command goes with it.
                if heard.contains(&code) {
                    return Ok(ExitCode::from(told.unwrap_or(code)));
                }
                heard.push(code);
                cancelled.cancel();
                if code == HUNG_UP {
                    hung_up.cancel();
                }
            }
        }
    }
}

fn colours_of_errors() -> Colours {
    let [force_color, no_color] = ["FORCE_COLOR", "NO_COLOR"].map(std::env::var_os);
    Colours::of_errors(io::stderr().is_terminal(), force_color.as_deref(), no_color.as_deref())
}

/// This process, as the environment describes it.
fn program(cancelled: &CancellationToken) -> Result<Program<'_>, CliError> {
    let own = std::env::current_exe().map_err(CliError::Runtime)?;
    // The programs of one installation are together in its `bin`.
    let programs = own.parent().unwrap_or(Path::new("/"));
    let paths = RuntimePaths::from_environment(programs.parent())?;
    let log_directory = settings::directory(|name| std::env::var_os(name), Some(&own))?;
    let clock = Clock::from_environment()?;
    Ok(Program {
        cancelled,
        clock,
        engine: programs.join(ENGINE),
        is_terminal: io::stdout().is_terminal(),
        log: event_log(log_directory, clock),
        paths,
        zone: time_zone::of_host(),
    })
}

/// The log of what this program does. It is only in files: a person who reads the answer of a command is told nothing of it,
/// not even that it could not be written.
fn event_log(directory: Option<PathBuf>, clock: Clock) -> EventLog {
    let mode = std::env::var("NODE_ENV").ok();
    let origin = Origin::new("cli", InstanceId::random().as_str(), mode.as_deref());
    EventLog::start(directory, None, origin, clock, Nobody)
}

struct Nobody;

impl Console for Nobody {
    fn copy(&self, _: &str, _: Outcome) -> bool {
        true
    }

    fn say(&self, _: &str) {}

    fn lost(&self, _: Instant) -> Losses {
        Losses::default()
    }
}

/// The ways to ask this program to stop, as the exit codes that say so.
struct Signals {
    /// The terminal was closed. `None` when whoever started this program had it ignored, as `nohup` does.
    hang_up: Option<Signal>,
    interrupt: Signal,
    terminate: Signal,
}

impl Signals {
    /// From here on a write past the largest file that this process may have fails like any other write.
    fn listen() -> io::Result<Self> {
        drop(signal(SignalKind::from_raw(rustix::process::Signal::XFSZ.as_raw()))?);
        Ok(Self {
            hang_up: (!is_hang_up_ignored())
                .then(|| signal(SignalKind::hangup()))
                .transpose()?,
            interrupt: signal(SignalKind::interrupt())?,
            terminate: signal(SignalKind::terminate())?,
        })
    }

    async fn next(&mut self) -> u8 {
        let hang_up = async {
            match &mut self.hang_up {
                Some(hang_up) => hang_up.recv().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = hang_up => HUNG_UP,
            _ = self.interrupt.recv() => INTERRUPTED,
            _ = self.terminate.recv() => TERMINATED,
        }
    }
}

/// Whether this process was started with `SIGHUP` ignored. Only Linux tells.
fn is_hang_up_ignored() -> bool {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let ignored = status.lines().find_map(|line| line.strip_prefix("SigIgn:"));
    // One bit for each signal, from the first one, in hexadecimal.
    ignored
        .and_then(|signals| u64::from_str_radix(signals.trim(), 16).ok())
        .is_some_and(|signals| signals & 1 == 1)
}
