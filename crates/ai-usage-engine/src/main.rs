//! The usage engine: `serve`, `once`, `check` and `backup`. The one process that owns the writer lease, the schedule of
//! the sources, publication, the workers and the control server. The Rust counterpart of `apps/usage-engine` and
//! `packages/usage-engine-runtime`.
//!
//! No crate depends on it.

mod arguments;
mod board;
mod commands;
mod configuration;
mod control;
mod delegations;
mod engine;
mod events;
mod executor;
mod handed_files;
mod kept_exports;
mod maintenance;
mod merges;
mod own_machine;
mod private_directory;
mod private_file;
mod publication;
mod recovery;
mod rendezvous_file;
mod report;
mod reviews;
mod runs;
mod schedule;
mod sources;
mod store;
mod suspension;
mod termination;

use std::cell::Cell;
use std::ffi::OsString;
use std::io::IsTerminal as _;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::paths::{RuntimePaths, resolve_from};
use ai_usage_control::envelope::CommandRequest;
use ai_usage_control::identity::InstanceId;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::copy::Copying;
use ai_usage_platform::event_log::settings::{self as log_settings, SettingError};
use ai_usage_platform::event_log::{EventLog, Origin};
use ai_usage_platform::process::environment::Environment;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use arguments::Mode;
use engine::Settings;
use report::StartupFailure;
use termination::{Parent, Signals};

const INSTANCE: &str = "AI_USAGE_ENGINE_INSTANCE_ID";
/// One for the schedule and one for the clients. What takes long has threads of its own.
const THREADS: usize = 2;
/// What still blocks a thread when everything else has ended is left to the end of the process. Also how long an engine
/// that is forced to end has to drop what it does.
const LAST_THREADS: Duration = Duration::from_secs(1);

fn main() -> ExitCode {
    run().unwrap_or_else(|failure| {
        let code = failed(failure);
        report::journal().finish();
        code
    })
}

fn failed(failure: StartupFailure) -> ExitCode {
    report::line(failure);
    ExitCode::FAILURE
}

fn run() -> Result<ExitCode, StartupFailure> {
    // What is wrong with the arguments is not told: they can hold paths and more.
    let mode = Mode::parse(std::env::args_os().skip(1)).map_err(|_| StartupFailure::Unnamed)?;
    match mode {
        Mode::Serve { port } => serve(port, Telling::of_this_process()?),
        Mode::Once(request) => once(*request, Telling::of_this_process()?),
        // These two write no event, so nothing about the log can be in their way.
        Mode::Check => check(),
        Mode::BackUp { directory } => back_up(&directory),
    }
}

/// How the events of this engine are told.
struct Telling {
    copying: Copying,
    /// Where the files are.
    directory: Option<PathBuf>,
}

impl Telling {
    fn of_this_process() -> Result<Self, StartupFailure> {
        let program = std::env::current_exe().ok();
        Self::read(|name| std::env::var_os(name), program.as_deref()).map_err(StartupFailure::Setting)
    }

    /// Or the reason why the environment cannot be used, in one closed word that names the variable and not its value.
    fn read(variable: impl Fn(&str) -> Option<OsString>, program: Option<&Path>) -> Result<Self, &'static str> {
        let is_known_flag = |value: OsString| ["", "0", "false", "1", "true"].iter().any(|known| value == **known);
        if !variable("AI_USAGE_PERF").is_none_or(is_known_flag) {
            return Err("perf-flag-invalid");
        }
        let refused = |error| match error {
            SettingError::Level => "log-level-invalid",
            SettingError::Format => "log-format-invalid",
            SettingError::Directory => "log-dir-invalid",
        };
        Ok(Self {
            copying: log_settings::copying(&variable, std::io::stderr().is_terminal()).map_err(refused)?,
            directory: log_settings::directory(&variable, program).map_err(refused)?,
        })
    }
}

fn serve(port: u16, telling: Telling) -> Result<ExitCode, StartupFailure> {
    let settings = settings(telling)?;
    let log = settings.log.clone();
    until_stopped(None, async |stopping, _| {
        let ended = engine::serve(settings, port, stopping).await;
        log.finished().await;
        ended.map(|()| ExitCode::SUCCESS)
    })
}

fn once(request: CommandRequest, telling: Telling) -> Result<ExitCode, StartupFailure> {
    let parent = termination::end_with_parent()
        .map_err(|_| StartupFailure::Unnamed)?
        .ok_or(StartupFailure::Unnamed)?;
    let settings = settings(telling)?;
    let log = settings.log.clone();
    until_stopped(Some(parent), async |stopping, stopped_by| {
        let ended = engine::once(settings, request, stopping).await;
        log.finished().await;
        Ok(match ended? {
            Some(true) => ExitCode::SUCCESS,
            Some(false) => ExitCode::FAILURE,
            // Whoever started it is told that a signal ended it.
            None => stopped_by.get().map_or(ExitCode::FAILURE, ExitCode::from),
        })
    })
}

/// Runs what a signal stops, and the end of `parent` too. The second signal ends the process, whatever is still being done.
/// Only the clients end before it.
fn until_stopped(
    parent: Option<Parent>,
    work: impl AsyncFnOnce(CancellationToken, &Cell<Option<u8>>) -> Result<ExitCode, StartupFailure>,
) -> Result<ExitCode, StartupFailure> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(THREADS)
        .enable_all()
        .build()
        .map_err(|_| StartupFailure::Unnamed)?;
    let ended = runtime.block_on(async {
        let signals = Signals::listen().map_err(|_| StartupFailure::Unnamed)?;
        let stopping = CancellationToken::new();
        let stopped_by = Cell::new(None);
        let work = work(stopping.clone(), &stopped_by);
        let to_its_last_word = async {
            let code = work.await.unwrap_or_else(failed);
            report::journal().finished().await;
            code
        };
        Ok(tokio::select! {
            code = Box::pin(to_its_last_word) => code,
            code = signals.watch(parent, stopping, &stopped_by) => ExitCode::from(code),
        })
    });
    let code = ended?;
    // Also when it is forced: a client is killed when the task that has it is dropped, which the threads do here. It leads
    // a group of its own, so nothing else would end it with this process.
    runtime.shutdown_timeout(LAST_THREADS);
    report::journal().finish_at_once(std::io::stderr());
    Ok(code)
}

fn check() -> Result<ExitCode, StartupFailure> {
    let paths = paths()?;
    to_its_end(move || {
        let report = maintenance::check(&paths).map_err(|_| StartupFailure::Unnamed)?;
        Answer::of(&report, report.is_ok())
    })
}

fn back_up(directory: &Path) -> Result<ExitCode, StartupFailure> {
    let (paths, clock) = (paths()?, clock()?);
    let directory = resolve_from(&paths.working_directory, directory);
    to_its_end(move || {
        let report = maintenance::back_up(&paths, &directory, &clock);
        Answer::of(&report, report.is_ok())
    })
}

struct Answer {
    document: String,
    is_ok: bool,
}

impl Answer {
    fn of(report: &impl Serialize, is_ok: bool) -> Result<Self, StartupFailure> {
        let document = serde_json::to_string(report).map_err(|_| StartupFailure::Unnamed)?;
        Ok(Self { document, is_ok })
    }
}

/// Does what needs no engine, and says how it ended. The first signal lets it end, so that no half of a copy stays.
fn to_its_end(
    work: impl FnOnce() -> Result<Answer, StartupFailure> + Send + 'static,
) -> Result<ExitCode, StartupFailure> {
    until_stopped(None, async |stopping, _| {
        let done = tokio::task::spawn_blocking(work).await;
        let Answer { document, is_ok } = done.map_err(|_| StartupFailure::Unnamed)??;
        let told = report::answer(document, stopping).await;
        told.map_err(|_| StartupFailure::Unnamed)?;
        Ok(if is_ok { ExitCode::SUCCESS } else { ExitCode::FAILURE })
    })
}

fn settings(telling: Telling) -> Result<Settings, StartupFailure> {
    let instance_id = match std::env::var_os(INSTANCE) {
        Some(id) => id
            .to_str()
            .and_then(|id| InstanceId::parse(id).ok())
            .ok_or(StartupFailure::Unnamed)?,
        None => InstanceId::random(),
    };
    let (clock, paths) = (clock()?, paths()?);
    Ok(Settings {
        clock,
        environment: Environment::of_this_process(),
        log: event_log(clock, telling, &instance_id),
        instance_id,
        paths,
    })
}

/// Starts the log of what this engine does.
fn event_log(clock: Clock, Telling { copying, directory }: Telling, instance_id: &InstanceId) -> EventLog {
    let mode = std::env::var("NODE_ENV").ok();
    let origin = Origin::new("engine", instance_id.as_str(), mode.as_deref());
    EventLog::start(directory, Some(copying), origin, clock, Arc::clone(report::journal()))
}

fn clock() -> Result<Clock, StartupFailure> {
    Clock::from_environment().map_err(|_| StartupFailure::Unnamed)
}

fn paths() -> Result<RuntimePaths, StartupFailure> {
    RuntimePaths::from_environment(None).map_err(|_| StartupFailure::Unnamed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_setting_outside_its_vocabulary_stops_the_start_with_its_reason() {
        for (name, value, expected) in [
            ("AI_USAGE_PERF", "", None),
            ("AI_USAGE_PERF", "true", None),
            ("AI_USAGE_PERF", "yes", Some("perf-flag-invalid")),
            ("LOG_LEVEL", "debug", None),
            ("LOG_LEVEL", "INFO", Some("log-level-invalid")),
            ("LOG_FORMAT", "text", Some("log-format-invalid")),
            ("AI_USAGE_LOG_DIR", "/logs", None),
            ("AI_USAGE_LOG_DIR", "logs", Some("log-dir-invalid")),
        ] {
            let read = Telling::read(|asked| (asked == name).then(|| value.into()), None);
            assert_eq!(read.err(), expected, "{name}={value}");
        }
    }
}
