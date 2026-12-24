//! What the operations work with.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ai_usage_contract::refusal::Refusal;
use ai_usage_control::client::Client;
use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreSnapshot};
use jiff::tz::TimeZone;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use crate::announcements::AnnouncementReader;
use crate::idle::IDLE;
use crate::operation::Failure;
use crate::source_control::following::Follower;

/// Each connection to the store may keep 64 MiB of it in memory. More requests than this wait for their turn.
const MAX_STORE_READS: usize = 4;
/// How often the engine is asked whether it is there, for as long as a page wants to know.
const PROBE: Duration = Duration::from_secs(5);

pub(crate) struct Services {
    pub(crate) announcements: AnnouncementReader,
    pub(crate) clock: Clock,
    pub(crate) engine: Client,
    pub(crate) follower: Arc<Follower>,
    /// Once the server has to stop. What has no end of its own ends then.
    pub(crate) stopping: CancellationToken,
    /// How long one use of the store may last. Nobody waits longer for an answer.
    longest_read: Duration,
    /// The one of this machine, for a time that names no offset.
    pub(crate) zone: TimeZone,
    database: Arc<PathBuf>,
    store_reads: Arc<Semaphore>,
}

impl Services {
    pub(crate) fn new(
        database: PathBuf,
        engine: Client,
        stopping: CancellationToken,
        clock: Clock,
        zone: TimeZone,
        announcements: AnnouncementReader,
    ) -> Self {
        Self {
            announcements,
            clock,
            follower: Arc::new(Follower::new(engine.clone(), PROBE)),
            engine,
            stopping,
            longest_read: IDLE,
            zone,
            database: Arc::new(database),
            store_reads: Arc::new(Semaphore::new(MAX_STORE_READS)),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_longest_read(self, longest_read: Duration) -> Self {
        Self { longest_read, ..self }
    }

    /// Runs reads on one state of the store, away from the threads that answer requests. `refusal` is what the client is
    /// told when the store fails; the cause goes to the output of the server. When nobody waits for the value any more, or
    /// after `longest_read`, the read is given up and leaves its turn.
    pub(crate) async fn read_store<T: Send + 'static>(
        &self,
        refusal: Refusal,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, Failure> {
        let database = Arc::clone(&self.database);
        let Ok(turn) = Arc::clone(&self.store_reads).acquire_owned().await else {
            return Err(Failure::from(Refusal::not_run()));
        };
        let is_left = CancellationToken::new();
        let _leaves = is_left.clone().drop_guard();
        let longest_read = self.longest_read;
        let task = tokio::task::spawn_blocking(move || {
            // The turn ends with the read.
            let _turn = turn;
            let begun = Instant::now();
            let mut snapshot = StoreSnapshot::open(&database)?;
            snapshot.interrupt_when(move || is_left.is_cancelled() || begun.elapsed() > longest_read)?;
            read(&snapshot)
        });
        match task.await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(error)) => Err(Failure::new(refusal, error)),
            Err(error) => Err(Failure::new(Refusal::not_run(), error)),
        }
    }
}
