//! A machine with a store of its own, for the tests of the sources.

use std::path::Path;
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::files::ConfigFiles;
use ai_usage_control::source_control::Progress;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::Within;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::quota::QuotaHost;
use tempfile::TempDir;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::{Host, ProgressReport, Run};
use crate::own_machine::OwnMachine;
use crate::store::Store;

pub(super) struct Fixture {
    pub(super) host: Arc<Host>,
    /// It is the home too.
    pub(super) place: TempDir,
}

impl Fixture {
    pub(super) async fn new() -> Self {
        let place = tempfile::tempdir().unwrap();
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let store = Store::open(place.path().join("store/usage.sqlite"), clock);
        let files = ConfigFiles::new(place.path(), place.path());
        let host = Host {
            clock,
            home: place.path().to_owned(),
            machine: OwnMachine::new(files.ensure_machine(&clock).unwrap()),
            files,
            quota: QuotaHost {
                environment: Environment::default(),
                empty_directory: place.path().to_owned(),
            },
            store: store.await.unwrap(),
        };
        Self {
            host: Arc::new(host),
            place,
        }
    }

    /// The same machine at another time.
    pub(super) fn at(&self, now: &str) -> Arc<Host> {
        self.with(Clock::frozen(now.parse().unwrap()))
    }

    /// The same machine with another clock.
    pub(super) fn with(&self, clock: Clock) -> Arc<Host> {
        self.changed(|host| host.clock = clock)
    }

    /// The same machine with the programs of this directory.
    pub(super) fn with_programs(&self, directory: &str) -> Arc<Host> {
        let environment = Environment::from_iter([("PATH", self.path(directory))]);
        self.changed(|host| host.quota.environment = environment)
    }

    fn changed(&self, change: impl FnOnce(&mut Host)) -> Arc<Host> {
        let Host {
            clock,
            files,
            home,
            machine,
            quota,
            store,
        } = &*self.host;
        let mut host = Host {
            clock: *clock,
            files: files.clone(),
            home: home.clone(),
            machine: machine.clone(),
            quota: quota.clone(),
            store: store.clone(),
        };
        change(&mut host);
        Arc::new(host)
    }

    pub(super) fn path(&self, name: impl AsRef<Path>) -> std::path::PathBuf {
        self.place.path().join(name)
    }
}

pub(super) fn run_of(source: SourceId) -> (Run, mpsc::Receiver<(SourceId, Progress)>) {
    let (told, progress) = mpsc::channel(16);
    let run = Run {
        cancellation: CancellationToken::new(),
        follows_a_stop: false,
        progress: ProgressReport { source, told },
        within: Within::default(),
    };
    (run, progress)
}
