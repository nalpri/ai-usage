//! One run of the command line, from what it was given to its exit code.

use std::path::PathBuf;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::EventLog;
use ai_usage_store::{StoreError, StoreSnapshot};
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use crate::arguments::Command;
use crate::engine::Engine;
use crate::error::CliError;
use crate::output::Output;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;
pub(crate) const FAILED: u8 = 1;

/// Generated from the reference by `tests/golden/make.js`.
const HELP: &str = include_str!("help.txt");

/// What a command may know and use.
pub(crate) struct Program<'a> {
    pub(crate) cancelled: &'a CancellationToken,
    pub(crate) clock: Clock,
    /// The program that is started when no engine runs.
    pub(crate) engine: PathBuf,
    /// Whether a person sees the output.
    pub(crate) is_terminal: bool,
    pub(crate) log: EventLog,
    pub(crate) paths: RuntimePaths,
    pub(crate) zone: TimeZone,
}

impl Program<'_> {
    /// Does what the arguments ask for, and gives the exit code.
    pub(crate) async fn run(&self, arguments: &[String], output: &Output, errors: &Output) -> Result<u8, CliError> {
        match Command::parse(arguments)? {
            Command::Help => output.tell(format!("{HELP}\n")).await,
            Command::NotPorted(family) => {
                let refusal = format!(
                    "The Rust command line does not have the command `{family}` yet. Use the TypeScript application.\n"
                );
                errors.tell(refusal).await;
                return Ok(NOT_PORTED);
            }
            Command::Quota(arguments) => self.quota(arguments, output, errors).await?,
        }
        Ok(0)
    }

    pub(crate) fn engine(&self) -> Engine<'_> {
        Engine {
            paths: &self.paths,
            program: self.engine.clone(),
        }
    }

    /// Reads one state of the store. It is only opened to be read, and no engine is asked for anything.
    pub(crate) async fn read_store<T: Send + 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, CliError> {
        let (path, cancelled) = (self.paths.database.clone(), self.cancelled.clone());
        let reading = tokio::task::spawn_blocking(move || {
            let mut snapshot = StoreSnapshot::open(&path)?;
            snapshot.interrupt_when(move || cancelled.is_cancelled())?;
            read(&snapshot)
        });
        tokio::select! {
            biased;
            () = self.cancelled.cancelled() => Err(CliError::Interrupted),
            read = reading => Ok(read.map_err(|_| CliError::UnfinishedRead)??),
        }
    }
}

/// Says why, in one line. A person who stopped the program is told nothing.
pub(crate) async fn report(error: &CliError, errors: &Output) {
    if !matches!(error, CliError::Interrupted) {
        errors.tell(format!("Error: {error}\n")).await;
    }
}
