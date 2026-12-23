//! What the operations work with.

use std::path::PathBuf;
use std::sync::Arc;

use ai_usage_contract::refusal::Refusal;
use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreSnapshot};
use tokio::sync::Semaphore;

use crate::announcements::AnnouncementReader;
use crate::operation::Failure;

/// Each connection to the store may keep 64 MiB of it in memory. More requests than this wait for their turn.
const MAX_STORE_READS: usize = 4;

pub(crate) struct Services {
    pub(crate) announcements: AnnouncementReader,
    pub(crate) clock: Clock,
    database: Arc<PathBuf>,
    store_reads: Arc<Semaphore>,
}

impl Services {
    pub(crate) fn new(database: PathBuf, clock: Clock, announcements: AnnouncementReader) -> Self {
        Self {
            announcements,
            clock,
            database: Arc::new(database),
            store_reads: Arc::new(Semaphore::new(MAX_STORE_READS)),
        }
    }

    /// Runs reads on one state of the store, away from the threads that answer requests. `refusal` is what the client is
    /// told when the store fails; the cause goes to the output of the server.
    pub(crate) async fn read_store<T: Send + 'static>(
        &self,
        refusal: Refusal,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, Failure> {
        let database = Arc::clone(&self.database);
        let Ok(turn) = Arc::clone(&self.store_reads).acquire_owned().await else {
            return Err(Failure::from(Refusal::not_run()));
        };
        let task = tokio::task::spawn_blocking(move || {
            // The turn ends with the read, which goes on when the client leaves.
            let _turn = turn;
            read(&StoreSnapshot::open(&database)?)
        });
        match task.await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(error)) => Err(Failure::new(refusal, error)),
            Err(error) => Err(Failure::new(Refusal::not_run(), error)),
        }
    }
}
