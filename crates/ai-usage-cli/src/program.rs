//! One run of the command line, from what it was given to its exit code.

use std::path::PathBuf;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::EventLog;
use ai_usage_store::{StoreError, StoreSnapshot};
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use crate::arguments::Command;
use crate::engine::{Engine, EngineError};
use crate::error::CliError;
use crate::output::Output;
use crate::style::{Colours, Style};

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
        // Its form that needs the Sessions of this machine, with the command.
        let (family, ended) = match Command::parse(arguments)? {
            Command::Help => {
                output.tell(format!("{HELP}\n")).await;
                return Ok(0);
            }
            Command::Machine(arguments) => ("machine", self.machine(arguments, output).await),
            Command::Merge(arguments) => ("merge --local", self.merge(arguments, output, errors).await),
            Command::NotPorted(family) => return Ok(refuse(family, errors).await),
            Command::Projects(arguments) => ("projects list --local", self.projects(arguments, output, errors).await),
            Command::Quota(arguments) => ("quota", self.quota(arguments, output, errors).await),
            Command::Report(arguments) => ("report", self.report(arguments, output, errors).await),
            Command::Snapshot(arguments) => ("snapshot", self.snapshot(arguments, output, errors).await),
        };
        match ended {
            // A report or a file would be without the Sessions of that source, and nobody could tell.
            Err(CliError::Engine(EngineError::SourceNotPorted)) => Ok(refuse(family, errors).await),
            ended => ended.map(|()| 0),
        }
    }

    pub(crate) fn engine(&self) -> Engine<'_> {
        Engine {
            paths: &self.paths,
            program: self.engine.clone(),
        }
    }

    /// Does work that holds a thread, until the person stops the program.
    pub(crate) async fn unless_cancelled<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> Result<T, CliError> + Send + 'static,
    ) -> Result<T, CliError> {
        let working = tokio::task::spawn_blocking(work);
        tokio::select! {
            biased;
            () = self.cancelled.cancelled() => Err(CliError::Interrupted),
            done = working => done.map_err(|_| CliError::UnfinishedRead)?,
        }
    }

    /// Reads one state of the store. It is only opened to be read, and no engine is asked for anything.
    pub(crate) async fn read_store<T: Send + 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, CliError> {
        let cancelled = self.cancelled.clone();
        let reading = self.start_reading(move || cancelled.is_cancelled(), read);
        tokio::select! {
            biased;
            () = self.cancelled.cancelled() => Err(CliError::Interrupted),
            read = reading => read,
        }
    }

    /// The same for whoever knows when a read is given up. It has started when this returns.
    pub(crate) fn start_reading<T: Send + 'static>(
        &self,
        is_given_up: impl Fn() -> bool + Send + 'static,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> impl Future<Output = Result<T, CliError>> {
        let path = self.paths.database.clone();
        let reading = tokio::task::spawn_blocking(move || {
            let mut snapshot = StoreSnapshot::open(&path)?;
            snapshot.interrupt_when(is_given_up)?;
            read(&snapshot)
        });
        async move { Ok(reading.await.map_err(|_| CliError::UnfinishedRead)??) }
    }
}

/// Says that the command waits for its port, and gives the exit code for it.
async fn refuse(family: &str, errors: &Output) -> u8 {
    let refusal =
        format!("The Rust command line does not have the command `{family}` yet. Use the TypeScript application.\n");
    errors.tell(refusal).await;
    NOT_PORTED
}

/// Says why, in one line. A person who stopped the program is told nothing.
pub(crate) async fn tell_failure(error: &CliError, errors: &Output, colours: Colours) {
    if !matches!(error, CliError::Interrupted) {
        errors.tell(failure_line(error, colours)).await;
    }
}

/// The reference ends whatever colour the terminal was left with, before its own.
pub(crate) fn failure_line(error: &CliError, colours: Colours) -> String {
    let before = if colours.are_shown { "\u{1b}[0m" } else { "" };
    let line = colours.paint(Style::Red, &format!("Error: {error}"));
    format!("{before}{line}\n")
}
