//! One run of the command line, from what it was given to its exit code.

use std::io::Write;
use std::path::PathBuf;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreSnapshot};
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use crate::arguments::Command;
use crate::engine::Engine;
use crate::error::CliError;
use crate::output::tell;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;
const FAILED: u8 = 1;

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
    pub(crate) paths: RuntimePaths,
    pub(crate) zone: TimeZone,
}

impl Program<'_> {
    pub(crate) async fn run(&self, arguments: &[String], mut output: impl Write, mut errors: impl Write) -> u8 {
        match self.carry_out(arguments, &mut output, &mut errors).await {
            Ok(code) => code,
            Err(error) => {
                report(&error, errors);
                FAILED
            }
        }
    }

    async fn carry_out(
        &self,
        arguments: &[String],
        mut output: impl Write,
        mut errors: impl Write,
    ) -> Result<u8, CliError> {
        match Command::parse(arguments)? {
            Command::Help => tell(output, &format!("{HELP}\n")),
            Command::NotPorted(family) => {
                let refusal = format!(
                    "The Rust command line does not have the command `{family}` yet. Use the TypeScript application.\n"
                );
                tell(errors, &refusal);
                return Ok(NOT_PORTED);
            }
            Command::Quota(arguments) => self.quota(arguments, &mut output, &mut errors).await?,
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
pub(crate) fn report(error: &CliError, errors: impl Write) {
    if !matches!(error, CliError::Interrupted) {
        tell(errors, &format!("Error: {error}\n"));
    }
}
