//! What the operations work with.

use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ai_usage_config::files::ConfigFiles;
use ai_usage_contract::refusal::Refusal;
use ai_usage_control::client::Client;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::EventLog;
use ai_usage_reports::sessions::{SessionLists, SessionPerf};
use ai_usage_store::{StoreError, StoreSnapshot};
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use crate::announcements::AnnouncementReader;
use crate::idle::IDLE;
use crate::inbox::Inbox;
use crate::operation::Failure;
use crate::readers::Readers;
use crate::session::{Histories, PullRequests};
use crate::skills::Disk;
use crate::source_control::following::Follower;

/// How often the engine is asked whether it is there, for as long as a page wants to know.
const PROBE: Duration = Duration::from_secs(5);

/// More requests than this wait for their turn to read the store.
pub(crate) const MAX_STORE_READS: usize = 4;

/// The directories and files of this machine that the server uses.
pub(crate) struct Places {
    pub(crate) database: PathBuf,
    /// Of the person whose machine this is.
    pub(crate) home: PathBuf,
    /// Where the engine looks for the files of the pages.
    pub(crate) inbox: PathBuf,
}

pub(crate) struct Services {
    pub(crate) announcements: AnnouncementReader,
    pub(crate) clock: Clock,
    pub(crate) configuration: ConfigFiles,
    pub(crate) pull_requests: PullRequests,
    pub(crate) sessions: Arc<SessionLists>,
    pub(crate) engine: Client,
    pub(crate) inbox: Arc<Inbox>,
    pub(crate) follower: Arc<Follower>,
    pub(crate) histories: Histories,
    pub(crate) home: PathBuf,
    /// Works on the files of the Skills, which no engine does.
    pub(crate) skills: Disk,
    /// Once the server has to stop. What has no end of its own ends then.
    pub(crate) stopping: CancellationToken,
    /// How long one use of the store may last. Nobody waits longer for an answer.
    longest_read: Duration,
    /// The one of this machine, for a time that names no offset.
    pub(crate) zone: TimeZone,
    database: Arc<PathBuf>,
    store_readers: Readers,
    /// What the server does is told here.
    log: EventLog,
}

impl Services {
    pub(crate) fn new(
        Places { database, home, inbox }: Places,
        configuration: ConfigFiles,
        engine: Client,
        stopping: CancellationToken,
        clock: Clock,
        zone: TimeZone,
        announcements: AnnouncementReader,
    ) -> io::Result<Self> {
        Ok(Self {
            announcements,
            clock,
            configuration,
            pull_requests: PullRequests::default(),
            sessions: Arc::default(),
            follower: Arc::new(Follower::new(engine.clone(), PROBE)),
            engine,
            inbox: Arc::new(Inbox::new(inbox)),
            histories: Histories::of(home.clone(), clock)?,
            home,
            skills: Disk::new(stopping.clone()),
            stopping,
            longest_read: IDLE,
            zone,
            database: Arc::new(database),
            store_readers: Readers::start("store-reader", MAX_STORE_READS)?,
            log: EventLog::none(),
        })
    }

    /// Tells this log what the server does.
    pub(crate) fn telling(self, log: EventLog) -> Self {
        Self { log, ..self }
    }

    pub(crate) const fn log(&self) -> &EventLog {
        &self.log
    }

    /// Measures what the lists of Sessions take.
    pub(crate) fn measured(self) -> Self {
        Self {
            sessions: Arc::new(SessionLists::new(SessionPerf::measuring())),
            ..self
        }
    }

    pub(crate) fn is_measured(&self) -> bool {
        self.sessions.perf().is_measuring()
    }

    #[cfg(test)]
    pub(crate) fn with_longest_read(self, longest_read: Duration) -> Self {
        Self { longest_read, ..self }
    }

    #[cfg(test)]
    pub(crate) fn with_histories(self, histories: Histories) -> Self {
        Self { histories, ..self }
    }

    #[cfg(test)]
    pub(crate) fn turns_to_read_the_store(&self) -> Arc<tokio::sync::Semaphore> {
        self.store_readers.turns()
    }

    /// Runs reads on one state of the store, away from the threads that answer requests. `refusal` is what the client is
    /// told when the store fails; the cause goes to the output of the server. When nobody waits for the value any more, or
    /// after `longest_read`, the read is given up and leaves its turn.
    pub(crate) async fn read_store<T: Send + 'static>(
        &self,
        refusal: Refusal,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, Failure> {
        self.read_served(read)
            .await?
            .map_err(|error| Failure::new(refusal, error))
    }

    /// The same for an operation whose answer tells why the store was not read.
    pub(crate) async fn read_served<T: Send + 'static, E: From<StoreError> + Send + 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, E> + Send + 'static,
    ) -> Result<Result<T, E>, Failure> {
        let database = Arc::clone(&self.database);
        let is_left = CancellationToken::new();
        let _leaves = is_left.clone().drop_guard();
        let longest_read = self.longest_read;
        let read = self.store_readers.run(move || {
            let begun = Instant::now();
            let mut snapshot = StoreSnapshot::open(&database)?;
            snapshot.interrupt_when(move || is_left.is_cancelled() || begun.elapsed() > longest_read)?;
            read(&snapshot)
        });
        read.await
            .ok_or_else(|| Failure::new(Refusal::not_run(), "the read of the store did not come to its end"))
    }
}
