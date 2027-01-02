//! The life of an engine: it takes the lease of the store, starts what it is made of, and gives everything back in the
//! reverse order.

use std::mem::ManuallyDrop;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::document::Document as _;
use ai_usage_control::envelope::{CommandRequest, ForegroundOutcome};
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::status::Readiness;
use ai_usage_control::token::Token;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::EventLog;
use ai_usage_platform::event_log::settings::DIRECTORY as LOG_DIRECTORY;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::quota::QuotaHost;
use ai_usage_sources::reviews::LONGEST_END;
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use ai_usage_store_writer::quota::retain_observations;
use ai_usage_store_writer::skills::retain_exposures;
use ai_usage_store_writer::{LeaseError, LeaseRequest, WriterLease};
use tokio::sync::OnceCell;
use tokio::task::JoinHandle;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::board::Board;
use crate::commands::{Commands, Queue};
use crate::configuration::{Configuration, ConfigurationWriter};
use crate::control::{Control, ControlServer};
use crate::delegations::Delegations;
use crate::delegations::policy::Host;
use crate::executor::Executor;
use crate::handed_files::HandedFiles;
use crate::kept_exports::KeptExports;
use crate::merges::Merges;
use crate::own_machine::OwnMachine;
use crate::publication::Publisher;
use crate::publication::demand::Publications;
use crate::recovery::InUse;
use crate::rendezvous_file::{PublishedRendezvous, RendezvousFileError};
use crate::report::{self, Cleanup, Phase, StartupFailure};
use crate::reviews::Reviews;
use crate::runs::Runs;
use crate::schedule::state::State;
use crate::schedule::{Collecting, Schedule, Setup};
use crate::store::{Store, WriteError};
use crate::{events, private_directory, publication, recovery, sources, suspension};

/// Empty, for the clients that are asked for a quota. They must find no project where they start.
const QUOTA_HELPERS: &str = "quota-helpers";
/// How long each step may take once the engine was told to stop, which is longer than a source takes to end. SQLite undoes
/// what is not done then.
///
/// Once it serves, there are five at most: the rendezvous file, the commands with the sources, what runs without them, the
/// store and the lease. With the open requests they take less than the 90 seconds after which systemd kills a service.
const GIVING_UP: Duration = Duration::from_secs(15);
/// The same for what runs without the commands. A review or a job takes longer to end than a source, and its end is
/// written then.
const LAST_ENDS: Duration = LONGEST_END.saturating_add(Duration::from_secs(5));
/// How long the jobs go on at most while the reviews end. In the TypeScript engine they go on until the last review is over,
/// however long that takes. Here the end of a job has to be written in time too.
const HEAD_START: Duration = Duration::from_secs(3);
const _: () = assert!(HEAD_START.saturating_add(LONGEST_END).as_millis() < LAST_ENDS.as_millis());

/// What an engine is started with.
pub(crate) struct Settings {
    pub(crate) clock: Clock,
    pub(crate) environment: Environment,
    pub(crate) instance_id: InstanceId,
    pub(crate) log: EventLog,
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
/// soon as it is known: what is left to do cannot change it. Nothing waits for whoever reads it but the end of the
/// process.
///
/// Says whether the command did what was asked, and `None` when the engine was told to stop first.
pub(crate) async fn once(
    settings: Settings,
    request: CommandRequest,
    stopping: CancellationToken,
) -> Result<Option<bool>, StartupFailure> {
    let mut has_started = false;
    let mut telling = None;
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
        let Ok(outcome) = outcome.to_json() else {
            return (Err(StartupFailure::Unnamed), Left::Nothing);
        };
        telling = Some(tokio::spawn(report::answer(outcome, stopping.clone())));
        (Ok(has_succeeded), Left::Nothing)
    };
    let ended = hold_lease(&settings, Collecting::OnDemand, &stopping, running).await;
    let is_told = match telling {
        Some(telling) => telling.await.is_ok_and(|told| told.is_ok()),
        None => true,
    };
    // An engine that has started and fails did not fail to start.
    match ended.map_err(|failure| if has_started { StartupFailure::Command } else { failure })? {
        Some(_) if !is_told && stopping.is_cancelled() => Ok(None),
        Some(_) if !is_told => Err(StartupFailure::Command),
        ended => Ok(ended),
    }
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
    let lease = match unless_stuck(stopping, acquire_lease(settings)).await {
        Some(Ok(lease)) => ManuallyDrop::new(lease),
        Some(Err(failure)) if !stopping.is_cancelled() => return Err(failure),
        Some(Err(_)) | None => return Ok(None),
    };
    let (done, left) = hold_store(settings, collecting, lease.database().to_owned(), stopping, work).await;
    let is_given_back = match left {
        Left::Nothing => {
            let released = blocking(stopping, move || ManuallyDrop::into_inner(lease).release());
            released.await.is_some_and(|released| released.is_ok())
        }
        Left::RendezvousFile => return done.and(Err(StartupFailure::Unnamed)),
        Left::Work => false,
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

/// Waits for a step. Nothing can stop one that blocks on the disk, so after `stopping` it only has a moment left to end.
/// `None` when it may still run.
async fn unless_stuck<T>(stopping: &CancellationToken, step: impl Future<Output = T>) -> Option<T> {
    let mut step = std::pin::pin!(step);
    tokio::select! {
        biased;
        done = &mut step => return Some(done),
        () = stopping.cancelled() => {}
    }
    tokio::time::timeout(GIVING_UP, step).await.ok()
}

/// Runs what blocks on the disk on a thread of its own, so that this task goes on hearing the signals. `None` when it may
/// still run a moment after `stopping`.
async fn blocking<T: Send + 'static>(
    stopping: &CancellationToken,
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    unless_stuck(stopping, tokio::task::spawn_blocking(work)).await?.ok()
}

/// What an engine that ended could not take away.
enum Left {
    Nothing,
    /// Or the file of somebody else in its place.
    RendezvousFile,
    /// Something that may still use the store or change the disk, or a store that the next start has to put right.
    Work,
}

/// A start that failed, and what it left.
struct Unstarted {
    failure: StartupFailure,
    left: Left,
}

impl From<StartupFailure> for Unstarted {
    fn from(failure: StartupFailure) -> Self {
        let left = Left::Nothing;
        Self { failure, left }
    }
}

async fn hold_store<Done>(
    settings: &Settings,
    collecting: Collecting,
    database: PathBuf,
    stopping: &CancellationToken,
    work: impl AsyncFnOnce(&Runtime) -> (Result<Done, StartupFailure>, Left),
) -> (Result<Done, StartupFailure>, Left) {
    // A store that is opened can be made or migrated, which there is no way back from.
    if stopping.is_cancelled() {
        return (Err(StartupFailure::Unnamed), Left::Nothing);
    }
    let event = settings
        .log
        .begin(events::MIGRATION)
        .with(events::PHASE, events::STARTUP);
    let store = match unless_stuck(stopping, Store::open(database, settings.clock)).await {
        Some(opened) => {
            events::end(event, opened.as_ref().err().map(events::of_write));
            match opened {
                Ok(store) => store,
                Err(error) => return (Err(of_store(Phase::StoreInitialization, &error)), Left::Nothing),
            }
        }
        None => return (Err(StartupFailure::Unnamed), Left::Work),
    };
    let (done, left) = match Runtime::start(settings, collecting, &store, stopping).await {
        Ok(runtime) => {
            let (done, left) = work(&runtime).await;
            let over_by = runtime.settle().await;
            // What still runs then can still write, and a review or a job without an end is for the next start to put right.
            let is_over = tokio::time::timeout_at(over_by, runtime.stop()).await == Ok(true);
            (done, if is_over { left } else { Left::Work })
        }
        Err(Unstarted { failure, left }) => (Err(failure), left),
    };
    match tokio::time::timeout(GIVING_UP, store.close()).await {
        Ok(Ok(())) => (done, left),
        Ok(Err(_)) | Err(_) => (done, Left::Work),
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
    let control = Control::new(
        token.clone(),
        settings.instance_id.clone(),
        Arc::clone(&runtime.board),
        Arc::clone(&runtime.commands),
    );
    let Ok(server) = ControlServer::start(port, control).await else {
        return (Err(StartupFailure::Unnamed), Left::Nothing);
    };
    let rendezvous = Rendezvous {
        instance_id: settings.instance_id.clone(),
        port: server.port(),
        target: TargetId::of(&settings.paths),
        token,
    };
    let ended = be_found(settings, rendezvous, stopping).await;
    // Whoever follows is told how its commands ended, then that there is nothing more.
    runtime.board.is_now(Readiness::Stopping);
    runtime.settle().await;
    runtime.board.close();
    if server.stop().await.is_err() {
        report::cleanup_failed(Cleanup::ControlServer);
    }
    ended
}

/// Leads clients to the server until `stopping`.
async fn be_found(
    settings: &Settings,
    rendezvous: Rendezvous,
    stopping: &CancellationToken,
) -> (Result<(), StartupFailure>, Left) {
    if stopping.is_cancelled() {
        return (Ok(()), Left::Nothing);
    }
    let (path, clock) = (settings.paths.rendezvous.clone(), settings.clock);
    let publish = move || PublishedRendezvous::publish(&path, &rendezvous, &clock);
    let published = match blocking(stopping, publish).await {
        Some(Ok(published)) => published,
        Some(Err(RendezvousFileError::Left(_))) | None => {
            report::cleanup_failed(Cleanup::Rendezvous);
            return (Err(StartupFailure::Unnamed), Left::RendezvousFile);
        }
        Some(Err(_)) => return (Err(StartupFailure::Unnamed), Left::Nothing),
    };
    stopping.cancelled().await;
    if blocking(stopping, move || published.remove())
        .await
        .is_some_and(|removed| removed.is_ok())
    {
        return (Ok(()), Left::Nothing);
    }
    report::cleanup_failed(Cleanup::Rendezvous);
    (Ok(()), Left::RendezvousFile)
}

/// What collects, and what runs commands.
struct Runtime {
    board: Arc<Board>,
    commands: Arc<Commands>,
    /// Ends the reviews and the jobs.
    ending: CancellationToken,
    executing: [JoinHandle<()>; 2],
    /// Ends the schedule.
    halting: CancellationToken,
    /// Says whether the end of every review and of every job is written.
    reviewing: JoinHandle<bool>,
    scheduling: JoinHandle<()>,
    /// When whatever runs has to be over. Set once the commands have ended, or were given up.
    settled: OnceCell<Instant>,
}

impl Runtime {
    async fn start(
        settings: &Settings,
        collecting: Collecting,
        store: &Store,
        stopping: &CancellationToken,
    ) -> Result<Self, Unstarted> {
        let Settings {
            clock,
            environment,
            instance_id,
            log,
            paths,
        } = settings;
        // A start that is told to stop ends the step it is in, and begins no other.
        let go_on = || {
            if stopping.is_cancelled() {
                return Err(StartupFailure::Unnamed);
            }
            Ok(())
        };

        go_on()?;
        let (files, own_clock) = (ConfigFiles::of(paths), *clock);
        let configuration = blocking(stopping, move || Configuration::read(&files, &own_clock)).await;
        let Configuration { machine, policies } = finished(configuration, Phase::ConfigValidation)?;

        go_on()?;
        let now = clock.now();
        let machine = OwnMachine::new(machine);
        let (own, own_clock) = (machine.clone(), *clock);
        // Readers find the readings of this machine by the identity in the store.
        let recorded = store.write(move |writer| own.record(writer, &own_clock));
        let recorded = unless_stuck(stopping, recorded).await.ok_or(StartupFailure::Unnamed)?;
        recorded.map_err(|error| of_store(Phase::ConfigValidation, &error))?;

        go_on()?;
        let event = log.begin(events::RETENTION).with(events::PHASE, events::STARTUP);
        let recovered = store.write(move |writer| {
            let served = publication::remove_expired(writer, now);
            let observations = retain_observations(writer, now).and_then(|readings| {
                Ok(events::DeletedObservations {
                    readings,
                    skills: retain_exposures(writer, now)?,
                })
            });
            events::end_startup_retention(event, served.as_ref().copied(), observations.as_ref().copied());
            observations
        });
        let recovered = unless_stuck(stopping, recovered).await.ok_or(StartupFailure::Unnamed)?;
        recovered.map_err(|error| of_store(Phase::Recovery, &error))?;

        go_on()?;
        let host = Arc::new(Host {
            clock: *clock,
            environment: environment.clone(),
            files: ConfigFiles::of(paths),
            jobs: Runs::default(),
            machine: machine.clone(),
            report: Box::new(|line| report::line(line)),
            store: store.clone(),
        });
        let reviews = Arc::new(Reviews::new(Arc::clone(&host)));
        let recovered = unless_stuck(stopping, reviews.recover()).await;
        let recovered = recovered.ok_or(StartupFailure::Unnamed)?;
        recovered.map_err(|error| of_store(Phase::Recovery, &error))?;
        let delegations = Arc::new(Delegations::new(host, &paths.state));
        let recovered = unless_stuck(stopping, delegations.recover()).await;
        let recovered = recovered.ok_or(StartupFailure::Unnamed)?;
        recovered.map_err(|error| of_store(Phase::Recovery, &error))?;
        // They may have come with the rights that a backup or another machine gave them.
        let kept = KeptExports::of(&paths.installation);
        let exports = kept.clone();
        let repairing = blocking(stopping, move || kept.make_private());
        finished(repairing.await, Phase::Recovery)?;
        let (places, opened) = (paths.clone(), store.clone());
        let logs = environment.get(LOG_DIRECTORY).map(PathBuf::from);
        let removing = blocking(stopping, move || {
            let in_use = InUse::of(&places, logs.as_deref(), opened.database());
            recovery::remove_leftovers(&places, &in_use, now).map(|removed| (removed, in_use))
        });
        let (removed, in_use) = finished(removing.await, Phase::Recovery)?;
        report::line(removed);

        go_on()?;
        let publisher = Publisher::new(
            *clock,
            ConfigFiles::of(paths),
            paths.home.clone(),
            log.clone(),
            machine.clone(),
            store.clone(),
        );
        let published = unless_stuck(stopping, publisher.publish_first()).await;
        let published = published.ok_or(StartupFailure::Unnamed)?;

        go_on()?;
        let state = paths.state.clone();
        let empty_directory = blocking(stopping, move || quota_directory(&state)).await;
        let empty_directory = finished(empty_directory, Phase::SourceControlStart)?;
        let sources = sources::all(&Arc::new(sources::Host {
            clock: *clock,
            files: ConfigFiles::of(paths),
            home: paths.home.clone(),
            machine: machine.clone(),
            quota: QuotaHost {
                environment: environment.clone(),
                empty_directory,
            },
            store: store.clone(),
        }));
        let state = State::new(instance_id.clone(), &policies, Publications::new(published), now);
        let schema_version = u64::try_from(USAGE_STORE_SCHEMA_VERSION).map_err(|_| StartupFailure::Unnamed)?;
        let board = Arc::new(Board::new(*clock, state.snapshot(), schema_version));
        let files = Arc::new(HandedFiles::new(paths, in_use, log.clone()));
        let commands = Arc::new(Commands::new(Arc::clone(&board), *clock, Arc::clone(&files)));
        let halting = CancellationToken::new();
        let told = Arc::clone(&board);
        let starting = Schedule::start(Setup {
            clock: *clock,
            closing: commands.closing(),
            collecting,
            log: log.clone(),
            publish: Box::new(move |event| {
                let publisher = publisher.clone();
                Box::pin(async move { publisher.publish(event).await })
            }),
            slept: Box::new(suspension::slept),
            sources,
            state,
            stopping: halting.clone(),
            tell: Box::new(move |snapshot| told.follow_schedule(snapshot)),
        });
        // It only looks for the input of the sources, which can be left at any time.
        let (schedule, scheduling) = tokio::select! {
            started = starting => started,
            () = stopping.cancelled() => return Err(StartupFailure::Unnamed.into()),
        };
        let told = Arc::clone(&board);
        let scheduling = tokio::spawn(async move {
            if scheduling.await.is_err() {
                told.lose_schedule();
            }
        });
        let executor = Arc::new(Executor {
            board: Arc::clone(&board),
            clock: *clock,
            configuration: ConfigurationWriter::new(*clock, ConfigFiles::of(paths)),
            delegations: Arc::clone(&delegations),
            exports,
            merges: Merges {
                clock: *clock,
                database: paths.database.clone(),
                files: Arc::clone(&files),
                machine: machine.clone(),
                store: store.clone(),
            },
            files,
            machine,
            store: store.clone(),
            log: log.clone(),
            reviews: Arc::clone(&reviews),
            schedule,
            halting: halting.clone(),
        });
        let executing = [Queue::Ordinary, Queue::Overtaking]
            .map(|queue| tokio::spawn(Arc::clone(&executor).serve(Arc::clone(&commands), queue)));
        let ending = CancellationToken::new();
        let told = ending.clone();
        let reviewing = tokio::spawn(async move {
            told.cancelled().await;
            let reviews = async { reviews.shut_down().await.is_ok() };
            let jobs = async { delegations.shut_down().await.is_ok() };
            end_in_turn(reviews, jobs).await
        });
        board.is_now(Readiness::Ready);
        Ok(Self {
            board,
            commands,
            ending,
            executing,
            halting,
            reviewing,
            scheduling,
            settled: OnceCell::new(),
        })
    }

    /// Takes no more commands, starts nothing by itself any more, and stops the sources, the reviews and the jobs. Returns
    /// once the commands that ran were told to have ended, or were given up, and says when whatever still runs has to be
    /// over. Who comes second waits for nothing again.
    ///
    /// A command that has changed something may still wait for a source, or for the report that shows the change. So the
    /// sources are stopped after it.
    async fn settle(&self) -> Instant {
        let settling = async || {
            self.commands.close();
            drop(tokio::time::timeout(GIVING_UP, self.commands.settled()).await);
            self.halting.cancel();
            self.ending.cancel();
            let over_by = Instant::now() + LAST_ENDS;
            drop(tokio::time::timeout_at(over_by, self.commands.settled()).await);
            over_by
        };
        *self.settled.get_or_init(settling).await
    }

    /// Waits for the programs the sources started, for the commands that cannot be stopped, and for the reviews and the
    /// jobs. Says whether the end of each one is written.
    async fn stop(self) -> bool {
        let [ordinary, overtaking] = self.executing;
        // Of the others none fails: what a command or a source does wrong ends with it.
        let (_, _, _, ended) = tokio::join!(self.scheduling, ordinary, overtaking, self.reviewing);
        ended.unwrap_or(false)
    }
}

/// Stops the reviews, and then the jobs: one that is done while a review still ends was not stopped. They do not wait for
/// longer than [`HEAD_START`], and are stopped too when the end of a review cannot be written. Says whether the end of
/// each one is.
async fn end_in_turn(reviews: impl Future<Output = bool>, jobs: impl Future<Output = bool>) -> bool {
    let mut reviews = std::pin::pin!(reviews);
    let in_time = tokio::time::timeout(HEAD_START, &mut reviews).await;
    let reviews = async {
        match in_time {
            Ok(are_written) => are_written,
            Err(_) => reviews.await,
        }
    };
    let (reviews, jobs) = tokio::join!(reviews, jobs);
    reviews && jobs
}

/// What a step on the disk gave. One that is given up may still go on.
fn finished<T, E>(step: Option<Result<T, E>>, phase: Phase) -> Result<T, Unstarted> {
    let failure = StartupFailure::In { phase, reason: None };
    let left = Left::Work;
    step.ok_or(Unstarted { failure, left })?.map_err(|_| failure.into())
}

fn quota_directory(state: &Path) -> Result<PathBuf, private_directory::PrivateDirectoryError> {
    let directory = state.join(QUOTA_HELPERS);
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
    use ai_usage_control::command::Command;
    use ai_usage_control::identity::CommandId;

    use super::*;
    use crate::commands::tests::{board, clock};
    use crate::handed_files::tests::no_files;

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
            log: EventLog::none(),
            paths: paths.clone(),
        };
        let stopping = CancellationToken::new();
        // The identity of this machine cannot be read, which fails the start of an engine that goes on.
        private_directory::ensure(&place.join("home/.config/ai-usage")).unwrap();
        std::fs::write(place.join("home/.config/ai-usage/machine.json"), "{}").unwrap();
        let failure = StartupFailure::In {
            phase: Phase::ConfigValidation,
            reason: None,
        };
        assert_eq!(serve(settings(), 0, stopping.clone()).await, Err(failure));
        let left = || {
            let left = std::fs::read_dir(place.join("store")).unwrap();
            left.map(|entry| entry.unwrap().file_name()).collect::<Vec<_>>()
        };
        assert_eq!(left(), ["usage.sqlite"]);

        // It made no store either.
        std::fs::remove_file(place.join("store/usage.sqlite")).unwrap();
        stopping.cancel();
        assert_eq!(serve(settings(), 0, stopping).await, Ok(()));
        assert!(left().is_empty());
    }

    #[tokio::test]
    async fn the_signals_are_heard_while_the_disk_does_not_answer() {
        let (answer, answered) = std::sync::mpsc::channel();
        let stopping = CancellationToken::new();
        let mut working = std::pin::pin!(blocking(&stopping, move || answered.recv()));
        let heard = tokio::time::timeout(Duration::from_millis(20), &mut working);
        assert!(heard.await.is_err());
        answer.send("written").unwrap();
        assert_eq!(working.await, Some(Ok("written")));
    }

    /// Both the server and whoever holds the store wait for the commands.
    #[tokio::test(start_paused = true)]
    async fn commands_that_do_not_end_are_waited_for_once() {
        let board = board();
        let commands = Arc::new(Commands::new(Arc::clone(&board), clock(), no_files()));
        let request = CommandRequest {
            command: Command::Publish,
            command_id: CommandId::random(),
        };
        assert!(commands.admit(request).is_ok());
        let _running = commands.next(Queue::Ordinary).await;
        let endless = || tokio::spawn(std::future::pending());
        let runtime = Runtime {
            board,
            commands,
            ending: CancellationToken::new(),
            executing: [endless(), endless()],
            halting: CancellationToken::new(),
            reviewing: tokio::spawn(std::future::pending()),
            scheduling: endless(),
            settled: OnceCell::new(),
        };
        let told = Instant::now();
        let mut settling = std::pin::pin!(runtime.settle());
        assert!(tokio::time::timeout(GIVING_UP / 2, &mut settling).await.is_err());
        // The sources go on, for the command may need them. So do the reviews, for it may be starting one.
        assert!(!runtime.halting.is_cancelled() && !runtime.ending.is_cancelled());
        let over_by = settling.await;
        assert!(runtime.halting.is_cancelled() && runtime.ending.is_cancelled());
        assert_eq!(told.elapsed(), GIVING_UP + LAST_ENDS);
        assert_eq!((runtime.settle().await, over_by), (over_by, Instant::now()));
    }

    #[tokio::test(start_paused = true)]
    async fn the_jobs_are_stopped_once_the_reviews_are_over_or_take_too_long() {
        let none = Duration::ZERO;
        for (reviews, jobs_begin) in [
            (none, none),
            (HEAD_START / 2, HEAD_START / 2),
            (LONGEST_END, HEAD_START),
        ] {
            for (is_review_written, is_job_written) in [(true, true), (false, true), (true, false)] {
                let told = Instant::now();
                let mut stopped = None;
                let reviews = async {
                    tokio::time::sleep(reviews).await;
                    is_review_written
                };
                let jobs = async {
                    stopped = Some(told.elapsed());
                    is_job_written
                };
                assert_eq!(end_in_turn(reviews, jobs).await, is_review_written && is_job_written);
                assert_eq!(stopped, Some(jobs_begin));
            }
        }
    }

    /// Their clients ignore that they have to end, and whoever those left behind goes on writing. The end is written after
    /// that, and the one of the job last.
    #[tokio::test(start_paused = true)]
    async fn a_review_and_a_job_are_waited_for_as_long_as_their_clients_may_take_to_end() {
        let board = board();
        let commands = Arc::new(Commands::new(Arc::clone(&board), clock(), no_files()));
        let ending = CancellationToken::new();
        let told = ending.clone();
        let done = || tokio::spawn(std::future::ready(()));
        let runtime = Runtime {
            board,
            commands,
            ending,
            executing: [done(), done()],
            halting: CancellationToken::new(),
            reviewing: tokio::spawn(async move {
                told.cancelled().await;
                let slowly = async || {
                    tokio::time::sleep(LONGEST_END + Duration::from_secs(1)).await;
                    true
                };
                end_in_turn(slowly(), slowly()).await
            }),
            scheduling: done(),
            settled: OnceCell::new(),
        };
        let over_by = runtime.settle().await;
        assert_eq!(tokio::time::timeout_at(over_by, runtime.stop()).await, Ok(true));
    }

    #[test]
    fn a_step_that_is_given_up_keeps_the_lease_of_the_engine() {
        let failure = StartupFailure::In {
            phase: Phase::Recovery,
            reason: None,
        };
        let step = |step: Option<Result<(), ()>>| finished(step, Phase::Recovery);
        assert!(step(Some(Ok(()))).is_ok());
        assert!(
            matches!(step(Some(Err(()))), Err(Unstarted { failure: told, left: Left::Nothing }) if told == failure)
        );
        assert!(matches!(step(None), Err(Unstarted { failure: told, left: Left::Work }) if told == failure));
    }

    #[tokio::test(start_paused = true)]
    async fn a_step_that_blocks_is_not_waited_for_for_ever() {
        let stopping = CancellationToken::new();
        let slow = |time| async move { tokio::time::sleep(time).await };
        assert!(unless_stuck(&stopping, slow(10 * GIVING_UP)).await.is_some());
        stopping.cancel();
        assert!(unless_stuck(&stopping, async {}).await.is_some());
        assert!(unless_stuck(&stopping, slow(GIVING_UP / 2)).await.is_some());
        assert!(unless_stuck(&stopping, slow(2 * GIVING_UP)).await.is_none());
    }
}
