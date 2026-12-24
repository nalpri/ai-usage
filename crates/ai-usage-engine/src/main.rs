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
mod engine;
mod events;
mod executor;
mod log_settings;
mod maintenance;
mod private_directory;
mod publication;
mod recovery;
mod rendezvous_file;
mod report;
mod schedule;
mod sources;
mod store;
mod suspension;
mod termination;

use std::cell::Cell;
use std::io::IsTerminal as _;
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use ai_usage_config::paths::{RuntimePaths, resolve_from};
use ai_usage_control::envelope::CommandRequest;
use ai_usage_control::identity::InstanceId;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::copy::Copying;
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
/// What still blocks a thread when everything else has ended is left to the end of the process.
const LAST_THREADS: Duration = Duration::from_secs(1);

fn main() -> ExitCode {
    let code = run().unwrap_or_else(|failure| {
        report::line(failure);
        ExitCode::FAILURE
    });
    report::finish();
    code
}

fn run() -> Result<ExitCode, StartupFailure> {
    // What is wrong with the arguments is not told: they can hold paths and more.
    let mode = Mode::parse(std::env::args_os().skip(1)).map_err(|_| StartupFailure::Unnamed)?;
    let copying = log_settings::read(|name| std::env::var_os(name), std::io::stderr().is_terminal());
    let copying = copying.map_err(StartupFailure::Setting)?;
    match mode {
        Mode::Serve { port } => serve(port, copying),
        Mode::Once(request) => once(*request, copying),
        Mode::Check => check(),
        Mode::BackUp { directory } => back_up(&directory),
    }
}

fn serve(port: u16, copying: Copying) -> Result<ExitCode, StartupFailure> {
    let settings = settings(copying)?;
    let log = settings.log.clone();
    until_stopped(None, async |stopping, _| {
        let ended = engine::serve(settings, port, stopping).await;
        written(log).await;
        ended.map(|()| ExitCode::SUCCESS)
    })
}

fn once(request: CommandRequest, copying: Copying) -> Result<ExitCode, StartupFailure> {
    let parent = termination::end_with_parent()
        .map_err(|_| StartupFailure::Unnamed)?
        .ok_or(StartupFailure::Unnamed)?;
    let settings = settings(copying)?;
    let log = settings.log.clone();
    until_stopped(Some(parent), async |stopping, stopped_by| {
        let ended = engine::once(settings, request, stopping).await;
        written(log).await;
        Ok(match ended? {
            Some(true) => ExitCode::SUCCESS,
            Some(false) => ExitCode::FAILURE,
            // Whoever started it is told that a signal ended it.
            None => stopped_by.get().map_or(ExitCode::FAILURE, ExitCode::from),
        })
    })
}

/// Waits a moment for the last events. The thread is none of the runtime, which would wait for it as well when a second
/// signal ends the program.
async fn written(log: EventLog) {
    let (tell, told) = tokio::sync::oneshot::channel();
    let finishing = std::thread::Builder::new().spawn(move || {
        log.finish();
        // Nobody listens after a second signal.
        let _is_told = tell.send(());
    });
    if finishing.is_ok() {
        // It only ends without a word when the thread did.
        let _is_written = told.await;
    }
}

/// Runs what a signal stops, and the end of `parent` too. The second signal ends the process, whatever is still being done.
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
        tokio::select! {
            ended = Box::pin(work(stopping.clone(), &stopped_by)) => ended,
            code = signals.watch(parent, stopping, &stopped_by) => Ok(ExitCode::from(code)),
        }
    });
    runtime.shutdown_timeout(LAST_THREADS);
    ended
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

fn settings(copying: Copying) -> Result<Settings, StartupFailure> {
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
        log: event_log(clock, copying, &instance_id),
        instance_id,
        paths,
    })
}

/// Starts the log of what this engine does.
fn event_log(clock: Clock, copying: Copying, instance_id: &InstanceId) -> EventLog {
    let program = std::env::current_exe().ok();
    let directory = log_settings::directory(std::env::var_os(log_settings::DIRECTORY), program.as_deref());
    let mode = std::env::var("NODE_ENV").ok();
    let origin = Origin::new("engine", instance_id.as_str(), mode.as_deref());
    EventLog::start(directory, Some(copying), origin, clock, report::copied)
}

fn clock() -> Result<Clock, StartupFailure> {
    Clock::from_environment().map_err(|_| StartupFailure::Unnamed)
}

fn paths() -> Result<RuntimePaths, StartupFailure> {
    RuntimePaths::from_environment(None).map_err(|_| StartupFailure::Unnamed)
}
