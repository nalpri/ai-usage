//! The threads that read the store.
//!
//! The C library gives each thread a heap of its own, and keeps there what the thread has freed. A pool that ends its
//! threads and starts others, as the one of the runtime does, leaves the tens of megabytes of a read in one heap after
//! another. Here are as many threads as there are reads at once, and they last as long as the server.

use std::io;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use tokio::sync::{Semaphore, oneshot};

/// More requests than this wait for their turn.
const MAX_STORE_READS: usize = 4;

type Read = Box<dyn FnOnce() + Send>;

pub(crate) struct StoreReaders {
    turns: Arc<Semaphore>,
    /// The threads end once it is gone.
    reads: Sender<Read>,
}

impl StoreReaders {
    pub(crate) fn start() -> io::Result<Self> {
        let (reads, waiting) = channel();
        let waiting = Arc::new(Mutex::new(waiting));
        for _ in 0..MAX_STORE_READS {
            let waiting = Arc::clone(&waiting);
            thread::Builder::new()
                .name("store-reader".to_owned())
                .spawn(move || read_all(&waiting))?;
        }
        Ok(Self {
            turns: Arc::new(Semaphore::new(MAX_STORE_READS)),
            reads,
        })
    }

    /// Runs a read once it is its turn, or never when nobody waits for it any more by then. `None` when it did not come to
    /// its end.
    pub(crate) async fn run<T: Send + 'static>(&self, read: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let turn = Arc::clone(&self.turns).acquire_owned().await.ok()?;
        let (done, value) = oneshot::channel();
        let read = move || {
            // The turn ends with the read.
            let _turn = turn;
            let _is_awaited = done.send(read());
        };
        self.reads.send(Box::new(read)).ok()?;
        value.await.ok()
    }
}

fn read_all(waiting: &Mutex<Receiver<Read>>) {
    loop {
        let next = waiting.lock().unwrap_or_else(PoisonError::into_inner).recv();
        let Ok(read) = next else {
            return;
        };
        // Whoever waits for a read that panics is told by the end of its channel. The thread goes on with the next one.
        let _is_done = catch_unwind(AssertUnwindSafe(read));
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[tokio::test]
    async fn the_same_threads_read_again_and_again() {
        let readers = StoreReaders::start().unwrap();
        let reads = (0..100).map(|_| readers.run(|| thread::current().id()));
        let threads: HashSet<_> = futures_util::future::join_all(reads)
            .await
            .into_iter()
            .flatten()
            .collect();
        assert!((1..=MAX_STORE_READS).contains(&threads.len()));
    }

    #[tokio::test]
    async fn a_read_that_panics_leaves_its_turn_and_its_thread() {
        let readers = StoreReaders::start().unwrap();
        for _ in 0..=MAX_STORE_READS {
            assert_eq!(readers.run(|| -> u8 { panic!("a defect of a read") }).await, None);
        }
        assert_eq!(readers.run(|| 1).await, Some(1));
    }
}
