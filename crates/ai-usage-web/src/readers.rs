//! Threads for the reads that take long, away from the ones that answer requests.
//!
//! An allocator keeps what a thread has freed for that thread. A pool that ends its threads and starts others, as the one of
//! the runtime does, so leaves the tens of megabytes of a read behind one thread after another. Here are as many threads as
//! there are reads at once, and they last as long as the server.

use std::io;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use tokio::sync::{Semaphore, oneshot};

type Read = Box<dyn FnOnce() + Send>;

pub(crate) struct Readers {
    turns: Arc<Semaphore>,
    /// The threads end once it is gone.
    reads: Sender<Read>,
}

impl Readers {
    /// Starts threads of this name for so many reads at once. More of them wait for their turn.
    pub(crate) fn start(name: &str, at_once: usize) -> io::Result<Self> {
        let (reads, waiting) = channel();
        let waiting = Arc::new(Mutex::new(waiting));
        for _ in 0..at_once {
            let waiting = Arc::clone(&waiting);
            thread::Builder::new()
                .name(name.to_owned())
                .spawn(move || read_all(&waiting))?;
        }
        Ok(Self {
            turns: Arc::new(Semaphore::new(at_once)),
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

    /// Whoever takes them all waits until nobody reads, and nobody reads until they are given back.
    #[cfg(test)]
    pub(crate) fn turns(&self) -> Arc<Semaphore> {
        Arc::clone(&self.turns)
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

    const AT_ONCE: usize = 4;

    #[tokio::test]
    async fn the_same_threads_read_again_and_again() {
        let readers = Readers::start("reader", AT_ONCE).unwrap();
        let reads = (0..100).map(|_| readers.run(|| thread::current().id()));
        let threads: HashSet<_> = futures_util::future::join_all(reads)
            .await
            .into_iter()
            .flatten()
            .collect();
        assert!((1..=AT_ONCE).contains(&threads.len()));
    }

    #[tokio::test]
    async fn a_read_that_panics_leaves_its_turn_and_its_thread() {
        let readers = Readers::start("reader", AT_ONCE).unwrap();
        for _ in 0..=AT_ONCE {
            assert_eq!(readers.run(|| -> u8 { panic!("a defect of a read") }).await, None);
        }
        assert_eq!(readers.run(|| 1).await, Some(1));
    }
}
