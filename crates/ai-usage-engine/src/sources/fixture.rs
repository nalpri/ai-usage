//! A machine with a store of its own, for the tests of the sources.

use std::os::unix::fs::symlink;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::files::ConfigFiles;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::Within;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::quota::QuotaHost;
use futures_util::future::BoxFuture;
use futures_util::poll;
use tempfile::TempDir;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::{Host, ProgressReport, Run, RunResult};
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

    /// Asks for a turn at the store behind those who asked before.
    pub(super) async fn turn(&self) -> Turn<'_> {
        let (begin, has_begun) = tokio::sync::oneshot::channel();
        let (end, has_ended) = std::sync::mpsc::channel();
        let holding = self.host.store.write(move |_| {
            begin.send(()).unwrap();
            has_ended.recv().unwrap();
            Ok(())
        });
        let mut over = Box::pin(async { holding.await.unwrap() });
        // It has its place once it was asked for.
        assert!(poll!(over.as_mut()).is_pending());
        Turn { over, has_begun, end }
    }

    /// Goes on with a run until it has asked the store for its import, which waits for the end of the turn.
    pub(super) async fn until_it_imports(
        &self,
        running: &mut BoxFuture<'static, RunResult>,
        progress: &mut mpsc::Receiver<(SourceId, Progress)>,
    ) -> Turn<'_> {
        let is_import = |progress: &Progress| progress.phase == ProgressPhase::Importing;
        self.until_it_tells(is_import, running, progress).await
    }

    /// Goes on with a run until it has told this. What it asked the store for since then waits for the end of the turn.
    pub(super) async fn until_it_tells(
        &self,
        is_it: impl Fn(&Progress) -> bool,
        running: &mut (impl Future<Output = RunResult> + Unpin),
        progress: &mut mpsc::Receiver<(SourceId, Progress)>,
    ) -> Turn<'_> {
        let mut turn = self.turn().await;
        loop {
            // The run is polled during a turn only, so all that it asks the store for waits for the end of one.
            assert!(poll!(&mut *running).is_pending());
            while let Ok((_, progress)) = progress.try_recv() {
                if is_it(&progress) {
                    return turn;
                }
            }
            let next = self.turn().await;
            turn.end().await;
            turn = next;
            tokio::time::sleep(Duration::from_millis(1)).await;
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

    /// The same machine with one of `tests/programs`. No test writes it: while another one starts a program, nothing that is
    /// being written can be started.
    pub(super) fn with_program(&self, name: &str) -> Arc<Host> {
        let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs").join(name);
        std::fs::create_dir(self.path("programs")).unwrap();
        symlink(program, self.path("programs").join(name)).unwrap();
        self.with_programs("programs")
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

/// A turn at the store that lasts until it is told to end.
pub(super) struct Turn<'a> {
    over: Pin<Box<dyn Future<Output = ()> + 'a>>,
    has_begun: tokio::sync::oneshot::Receiver<()>,
    end: std::sync::mpsc::Sender<()>,
}

impl Turn<'_> {
    /// Whoever had the turn before was answered by then, and asks for the next one when it is polled again.
    pub(super) async fn begin(&mut self) {
        (&mut self.has_begun).await.unwrap();
        for _ in 0..3 {
            tokio::task::yield_now().await;
        }
    }

    pub(super) async fn end(self) {
        self.end.send(()).unwrap();
        self.over.await;
    }
}

pub(super) fn run_of(source: SourceId) -> (Run, mpsc::Receiver<(SourceId, Progress)>) {
    let (told, progress) = mpsc::channel(16);
    let run = Run {
        cancellation: CancellationToken::new(),
        progress: ProgressReport { source, told },
        within: Within::default(),
    };
    (run, progress)
}
