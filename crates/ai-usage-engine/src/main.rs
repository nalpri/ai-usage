//! The usage engine: `serve`, and later `once`, `check` and `backup`. The one process that owns the writer lease, the
//! schedule of the sources, publication, the workers and the control server. The Rust counterpart of `apps/usage-engine`
//! and `packages/usage-engine-runtime`.
//!
//! No crate depends on it.

mod arguments;
mod board;
mod commands;
mod configuration;
mod control;
mod engine;
mod executor;
mod log_settings;
mod private_directory;
mod publication;
mod rendezvous_file;
mod report;
mod schedule;
mod sources;
mod store;
mod termination;

use std::process::ExitCode;
use std::time::Duration;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::identity::InstanceId;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use tokio_util::sync::CancellationToken;

use arguments::Mode;
use engine::Settings;
use report::StartupFailure;
use termination::Signals;

/// `EX_USAGE` of sysexits.h: nothing was attempted.
const NOT_PORTED: u8 = 64;
const INSTANCE: &str = "AI_USAGE_ENGINE_INSTANCE_ID";
/// One for the schedule and one for the clients. What takes long has threads of its own.
const THREADS: usize = 2;
/// What still blocks a thread when everything else has ended is left to the end of the process.
const LAST_THREADS: Duration = Duration::from_secs(1);

fn main() -> ExitCode {
    let code = run();
    report::finish();
    code
}

fn run() -> ExitCode {
    match Mode::parse(std::env::args_os().skip(1)) {
        Ok(Mode::Serve { port }) => serve(port).unwrap_or_else(|failure| {
            report::line(failure);
            ExitCode::FAILURE
        }),
        Ok(Mode::NotPorted(mode)) => {
            report::line(format_args!(
                "The Rust usage engine cannot run `{mode}` yet. Use the TypeScript application."
            ));
            ExitCode::from(NOT_PORTED)
        }
        Err(error) => {
            report::line(error);
            report::line(StartupFailure::Unnamed);
            ExitCode::FAILURE
        }
    }
}

fn serve(port: u16) -> Result<ExitCode, StartupFailure> {
    if let Some(reason) = log_settings::refusal(|name| std::env::var_os(name)) {
        return Err(StartupFailure::Setting(reason));
    }
    let settings = settings(port).ok_or(StartupFailure::Unnamed)?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(THREADS)
        .enable_all()
        .build()
        .map_err(|_| StartupFailure::Unnamed)?;
    let served = runtime.block_on(async {
        let signals = Signals::listen().map_err(|_| StartupFailure::Unnamed)?;
        let stopping = CancellationToken::new();
        tokio::select! {
            served = Box::pin(engine::serve(settings, stopping.clone())) => served.map(|()| ExitCode::SUCCESS),
            code = signals.watch(stopping) => Ok(ExitCode::from(code)),
        }
    });
    runtime.shutdown_timeout(LAST_THREADS);
    served
}

fn settings(port: u16) -> Option<Settings> {
    let instance_id = match std::env::var_os(INSTANCE) {
        Some(id) => InstanceId::parse(id.to_str()?).ok()?,
        None => InstanceId::random(),
    };
    Some(Settings {
        clock: Clock::from_environment().ok()?,
        environment: Environment::of_this_process(),
        instance_id,
        paths: RuntimePaths::from_environment(None).ok()?,
        port,
    })
}
