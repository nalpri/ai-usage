//! The life of an engine: it takes the lease of the store, starts what it is made of, and gives everything back in the
//! reverse order.

use std::mem::ManuallyDrop;
use std::path::PathBuf;
use std::sync::Arc;

use ai_usage_config::files::ConfigFiles;
use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::document::Document as _;
use ai_usage_control::envelope::{CommandRequest, ForegroundOutcome};
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::status::Readiness;
use ai_usage_control::token::Token;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::quota::QuotaHost;
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use ai_usage_store_writer::quota::retain_observations;
use ai_usage_store_writer::{LeaseError, LeaseRequest, WriterLease};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::board::Board;
use crate::commands::{Commands, Queue};
use crate::configuration::Configuration;
use crate::control::ControlServer;
use crate::executor::Executor;
use crate::rendezvous_file::PublishedRendezvous;
use crate::report::{self, Cleanup, Phase, StartupFailure};
use crate::schedule::state::State;
use crate::schedule::{Collecting, Schedule, Setup};
use crate::store::{Store, WriteError};
use crate::{private_directory, publication, recovery, sources, suspension};

/// Empty, for the clients that are asked for a quota. They must find no project where they start.
const QUOTA_HELPERS: &str = "quota-helpers";

/// What an engine is started with.
pub(crate) struct Settings {
    pub(crate) clock: Clock,
    pub(crate) environment: Environment,
    pub(crate) instance_id: InstanceId,
    pub(crate) paths: RuntimePaths,
}

/// Serves on `port` of 127.0.0.1 until `stopping`. The host picks a port for 0.
///
/// An engine that failed to start has given everything back when this returns, and one that was told to stop has not
/// failed, however far it came.
pub(crate) async fn serve(settings: Settings, port: u16, stopping: CancellationToken) -> Result<(), StartupFailure> {
    let serving = async |runtime: &Runtime| serve_clients(&settings, port, runtime, &stopping).await;
    hold_lease(&settings, Collecting::AtItsCadence, &stopping, serving).await?;
    Ok(())
}

/// Starts an engine for one command, which no client can reach, and gives everything back. The outcome is written as
/// soon as it is known: what is left to do cannot change it.
///
/// Says whether the command did what was asked, and `None` when the engine was told to stop first.
pub(crate) async fn once(
    settings: Settings,
    request: CommandRequest,
    stopping: CancellationToken,
) -> Result<Option<bool>, StartupFailure> {
    let mut has_started = false;
    let running = async |runtime: &Runtime| {
        has_started = true;
        let command_id = request.command_id.clone();
        let ended = tokio::select! {
            ended = runtime.commands.run(request) => ended,
            () = stopping.cancelled() => return (Err(StartupFailure::Unnamed), Left::Nothing),
        };
        let has_succeeded = ended.as_ref().is_ok_and(|completion| completion.outcome.is_ok());
        let outcome = match ended {
            Ok(completion) => ForegroundOutcome::CommandCompleted {
                completion: Box::new(completion),
                status: Box::new(runtime.board.status()),
            },
            Err(error) => ForegroundOutcome::AdmissionRejected {
                command_id,
                error,
                instance_id: settings.instance_id.clone(),
            },
        };
        let is_told = outcome.to_json().is_ok_and(|outcome| report::answer(outcome).is_ok());
        let told = if is_told {
            Ok(has_succeeded)
        } else {
            Err(StartupFailure::Unnamed)
        };
        (told, Left::Nothing)
    };
    let ended = hold_lease(&settings, Collecting::OnDemand, &stopping, running).await;
    // An engine that has started and fails did not fail to start.
    ended.map_err(|failure| if has_started { StartupFailure::Command } else { failure })
}

/// Runs an engine for as long as `work` takes. `None` when it was told to stop before the work was done.
async fn hold_lease<Done>(
    settings: &Settings,
    collecting: Collecting,
    stopping: &CancellationToken,
    work: impl AsyncFnOnce(&Runtime) -> (Result<Done, StartupFailure>, Left),
) -> Result<Option<Done>, StartupFailure> {
    // A lease that is dropped is given back. This one is not: when the engine is forced to end, or leaves something
    // behind, its lock stays. The next start sees from it that this process is gone, and recovers what it left.
    let lease = match acquire_lease(settings).await {
        Ok(lease) => ManuallyDrop::new(lease),
        Err(_) if stopping.is_cancelled() => return Ok(None),
        Err(failure) => return Err(failure),
    };
    let (done, left) = hold_store(settings, collecting, lease.database().to_owned(), stopping, work).await;
    let is_given_back = match left {
        Left::Nothing => ManuallyDrop::into_inner(lease).release().is_ok(),
        Left::RendezvousFile => return done.and(Err(StartupFailure::Unnamed)),
        Left::OpenStore => false,
    };
    if !is_given_back {
        report::cleanup_failed(Cleanup::Runtime);
        return done.and(Err(StartupFailure::Unnamed));
    }
    match done {
        Ok(done) => Ok(Some(done)),
        Err(_) if stopping.is_cancelled() => Ok(None),
        Err(failure) => Err(failure),
    }
}

/// What an engine that ended could not take away.
enum Left {
    Nothing,
    /// Or the file of somebody else in its place.
    RendezvousFile,
    OpenStore,
}

async fn hold_store<Done>(
    settings: &Settings,
    collecting: Collecting,
    database: PathBuf,
    stopping: &CancellationToken,
    work: impl AsyncFnOnce(&Runtime) -> (Result<Done, StartupFailure>, Left),
) -> (Result<Done, StartupFailure>, Left) {
    let store = match Store::open(database, settings.clock).await {
        Ok(store) => store,
        Err(error) => return (Err(of_store(Phase::StoreInitialization, &error)), Left::Nothing),
    };
    let (done, left) = match Runtime::start(settings, collecting, &store, stopping).await {
        Ok(runtime) => {
            let done = work(&runtime).await;
            runtime.stop().await;
            done
        }
        Err(failure) => (Err(failure), Left::Nothing),
    };
    match store.close().await {
        Ok(()) => (done, left),
        Err(_) => (done, Left::OpenStore),
    }
}

/// Answers clients until `stopping`. The rendezvous file is there only while the server answers.
async fn serve_clients(
    settings: &Settings,
    port: u16,
    runtime: &Runtime,
    stopping: &CancellationToken,
) -> (Result<(), StartupFailure>, Left) {
    let token = Token::random();
    let server = ControlServer::start(
        port,
        token.clone(),
        settings.instance_id.clone(),
        Arc::clone(&runtime.board),
        Arc::clone(&runtime.commands),
    );
    let Ok(server) = server.await else {
        return (Err(StartupFailure::Unnamed), Left::Nothing);
    };
    let rendezvous = Rendezvous {
        instance_id: settings.instance_id.clone(),
        port: server.port(),
        target: TargetId::of(&settings.paths),
        token,
    };
    let published = PublishedRendezvous::publish(&settings.paths.rendezvous, &rendezvous, &settings.clock);
    let ended = match published {
        Ok(published) => {
            stopping.cancelled().await;
            if published.remove().is_ok() {
                (Ok(()), Left::Nothing)
            } else {
                report::cleanup_failed(Cleanup::Rendezvous);
                (Ok(()), Left::RendezvousFile)
            }
        }
        Err(_) => (Err(StartupFailure::Unnamed), Left::Nothing),
    };
    // Whoever follows is told how its commands ended, then that there is nothing more.
    runtime.board.is_now(Readiness::Stopping);
    runtime.commands.close();
    runtime.board.close();
    if server.stop().await.is_err() {
        report::cleanup_failed(Cleanup::ControlServer);
    }
    ended
}

/// What collects, and what runs commands.
struct Runtime {
    board: Arc<Board>,
    commands: Arc<Commands>,
    executing: [JoinHandle<()>; 2],
    halting: CancellationToken,
    scheduling: JoinHandle<()>,
}

impl Runtime {
    async fn start(
        settings: &Settings,
        collecting: Collecting,
        store: &Store,
        stopping: &CancellationToken,
    ) -> Result<Self, StartupFailure> {
        let Settings {
            clock,
            environment,
            instance_id,
            paths,
            ..
        } = settings;
        let failed_in = |phase| StartupFailure::In { phase, reason: None };
        // A start that is told to stop ends the step it is in, and begins no other.
        let go_on = || {
            if stopping.is_cancelled() {
                return Err(StartupFailure::Unnamed);
            }
            Ok(())
        };

        go_on()?;
        let Configuration { machine, policies } =
            Configuration::read(&ConfigFiles::of(paths)).map_err(|_| failed_in(Phase::ConfigValidation))?;

        go_on()?;
        let now = clock.now();
        let recovered = store.write(move |writer| {
            retain_observations(writer, now)?;
            publication::stored(writer)
        });
        let published = recovered.await.map_err(|error| of_store(Phase::Recovery, &error))?;
        let places = paths.clone();
        let removed = tokio::task::spawn_blocking(move || recovery::remove_leftovers(&places, now)).await;
        let Ok(Ok(removed)) = removed else {
            return Err(failed_in(Phase::Recovery));
        };
        report::line(removed);

        go_on()?;
        let empty_directory = quota_directory(paths).map_err(|_| failed_in(Phase::SourceControlStart))?;
        let sources = sources::ported(&Arc::new(sources::Host {
            clock: *clock,
            home: paths.home.clone(),
            machine,
            quota: QuotaHost {
                environment: environment.clone(),
                empty_directory,
            },
            store: store.clone(),
        }));
        let ported: Vec<_> = sources.iter().map(|source| source.id()).collect();
        let state = State::new(
            instance_id.clone(),
            &ported,
            &policies,
            publication::initial_state(published),
            now,
        );
        let schema_version = u64::try_from(USAGE_STORE_SCHEMA_VERSION).map_err(|_| StartupFailure::Unnamed)?;
        let board = Arc::new(Board::new(*clock, state.snapshot(), schema_version));
        let commands = Arc::new(Commands::new(Arc::clone(&board), *clock));
        let halting = CancellationToken::new();
        let told = Arc::clone(&board);
        let (schedule, scheduling) = Schedule::start(Setup {
            clock: *clock,
            collecting,
            slept: Box::new(suspension::slept),
            sources,
            state,
            stopping: halting.clone(),
            tell: Box::new(move |snapshot| told.follow_schedule(snapshot)),
        })
        .await;
        let told = Arc::clone(&board);
        let scheduling = tokio::spawn(async move {
            if scheduling.await.is_err() {
                told.lose_schedule();
            }
        });
        let executor = Arc::new(Executor {
            board: Arc::clone(&board),
            schedule,
        });
        let executing = [Queue::Ordinary, Queue::Overtaking]
            .map(|queue| tokio::spawn(Arc::clone(&executor).serve(Arc::clone(&commands), queue)));
        board.is_now(Readiness::Ready);
        Ok(Self {
            board,
            commands,
            executing,
            halting,
            scheduling,
        })
    }

    /// Stops the sources, waits for the programs they started, and lets the commands that cannot be stopped end.
    async fn stop(self) {
        self.commands.close();
        self.halting.cancel();
        let [ordinary, overtaking] = self.executing;
        // None of them fails: what a command or a source does wrong ends with it.
        drop(tokio::join!(self.scheduling, ordinary, overtaking));
    }
}

fn quota_directory(paths: &RuntimePaths) -> Result<PathBuf, private_directory::PrivateDirectoryError> {
    let directory = paths.state.join(QUOTA_HELPERS);
    private_directory::ensure(&directory)?;
    Ok(directory)
}

async fn acquire_lease(settings: &Settings) -> Result<WriterLease, StartupFailure> {
    let Settings {
        clock,
        instance_id,
        paths,
        ..
    } = settings;
    let (clock, instance_id, paths) = (*clock, instance_id.clone(), paths.clone());
    let acquire = move || {
        let request = LeaseRequest {
            database: &paths.database,
            instance_id: instance_id.as_str(),
            state_directory: &paths.state,
        };
        WriterLease::acquire(request, &clock)
    };
    let refused = StartupFailure::In {
        phase: Phase::WriterLease,
        reason: None,
    };
    let acquired = tokio::task::spawn_blocking(acquire).await.map_err(|_| refused)?;
    acquired.map_err(|error| match error {
        LeaseError::Contended(_) => StartupFailure::WriterLockContended,
        LeaseError::Refused { .. } | LeaseError::NotUndone { .. } | LeaseError::Io { .. } => refused,
    })
}

fn of_store(phase: Phase, error: &WriteError) -> StartupFailure {
    let reason = match error {
        WriteError::Store(error) => Some(error.reason().as_str()),
        WriteError::Closed => None,
    };
    StartupFailure::In { phase, reason }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_engine_that_is_told_to_stop_while_it_starts_has_not_failed() {
        let root = tempfile::tempdir().unwrap();
        let place = root.path().canonicalize().unwrap();
        private_directory::ensure(&place).unwrap();
        let variable = |name: &str| {
            let name = match name {
                "AI_USAGE_DATABASE_PATH" => "store/usage.sqlite",
                "AI_USAGE_ENGINE_STATE_DIR" => "state",
                "AI_USAGE_HOME" => "home",
                "AI_USAGE_ROOT_DIR" => "installation",
                "AI_USAGE_TEMP_ROOT" => "temporary",
                _ => return None,
            };
            Some(place.join(name).into_os_string())
        };
        let environment = ai_usage_config::paths::Environment {
            variable: &variable,
            system_home: None,
            working_directory: Some(place.clone()),
        };
        let paths = RuntimePaths::resolve(&environment, None).unwrap();
        let settings = || Settings {
            clock: Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap()),
            environment: Environment::default(),
            instance_id: InstanceId::random(),
            paths: paths.clone(),
        };
        let stopping = CancellationToken::new();
        // This home has no identity, which fails the start of an engine that goes on.
        let failure = StartupFailure::In {
            phase: Phase::ConfigValidation,
            reason: None,
        };
        assert_eq!(serve(settings(), 0, stopping.clone()).await, Err(failure));
        stopping.cancel();
        assert_eq!(serve(settings(), 0, stopping).await, Ok(()));
        let left = std::fs::read_dir(place.join("store")).unwrap();
        let left: Vec<_> = left.map(|entry| entry.unwrap().file_name()).collect();
        assert_eq!(left, ["usage.sqlite"]);
    }
}
