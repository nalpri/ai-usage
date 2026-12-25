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
mod handed_files;
mod kept_exports;
mod log_settings;
mod maintenance;
mod merges;
mod own_machine;
mod private_directory;
mod private_file;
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
    run().unwrap_or_else(|failure| {
        let code = failed(failure);
        report::finish();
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
        aside(move || log.finish()).await;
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
        aside(move || log.finish()).await;
        Ok(match ended? {
            Some(true) => ExitCode::SUCCESS,
            Some(false) => ExitCode::FAILURE,
            // Whoever started it is told that a signal ended it.
            None => stopped_by.get().map_or(ExitCode::FAILURE, ExitCode::from),
        })
    })
}

/// Waits for something that takes a moment, and hears a second signal meanwhile. The thread is none of the runtime, which
/// would wait for it as well when that signal ends the program.
async fn aside(wait: impl Fn() + Clone + Send + 'static) {
    let (tell, told) = tokio::sync::oneshot::channel();
    let waiting = wait.clone();
    let waiting = std::thread::Builder::new().spawn(move || {
        waiting();
        // Nobody listens after a second signal.
        let _is_told = tell.send(());
    });
    match waiting {
        // It only ends without a word when the thread did.
        Ok(_) => drop(told.await),
        // The machine has no thread left. What has to be done is worth more than the signal.
        Err(_) => wait(),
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
        let work = work(stopping.clone(), &stopped_by);
        let to_its_last_word = async {
            let code = work.await.unwrap_or_else(failed);
            aside(report::finish).await;
            code
        };
        Ok(tokio::select! {
            code = Box::pin(to_its_last_word) => (code, false),
            code = signals.watch(parent, stopping, &stopped_by) => (ExitCode::from(code), true),
        })
    });
    let (code, is_forced) = ended?;
    if is_forced {
        runtime.shutdown_background();
    } else {
        runtime.shutdown_timeout(LAST_THREADS);
    }
    report::finish_at_once();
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
    EventLog::start(directory, Some(copying), origin, clock, report::StandardError)
}

fn clock() -> Result<Clock, StartupFailure> {
    Clock::from_environment().map_err(|_| StartupFailure::Unnamed)
}

fn paths() -> Result<RuntimePaths, StartupFailure> {
    RuntimePaths::from_environment(None).map_err(|_| StartupFailure::Unnamed)
}
