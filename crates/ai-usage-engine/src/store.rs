//! The one writer of the store, on a thread of its own.
//!
//! What is asked of it runs in the order it came in, one piece at a time. Most pieces are one transaction, and what has to
//! be seen whole always is: the longest one is the collection of a source.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use tokio::sync::{mpsc, oneshot};

use crate::report;

/// Who asks waits for the answer, so there are never many.
const WAITING: usize = 16;

type Work = Box<dyn FnOnce(&mut StoreWriter) + Send>;

enum Request {
    Work(Work),
    Close(oneshot::Sender<Result<(), StoreError>>),
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum WriteError {
    #[error(transparent)]
    Store(#[from] StoreError),
    /// The engine is stopping, or writes nothing any more, or the thread of the store is gone.
    #[error("the usage store is closed")]
    Closed,
}

impl WriteError {
    /// A closed word, for the journal.
    pub(crate) fn reason(&self) -> &'static str {
        match self {
            Self::Store(error) => error.reason().as_str(),
            Self::Closed => "store-closed",
        }
    }

    /// The same with what was asked of the store and what SQLite answered, for a line of the journal.
    pub(crate) fn told(&self) -> String {
        match self {
            Self::Store(error) => told(error),
            Self::Closed => format!("reason={}", self.reason()),
        }
    }
}

/// In closed words: the error itself can name a path, or hold what is stored.
fn told(error: &StoreError) -> String {
    let sqlite = error.sqlite_code().map(|code| format!(" sqlite={code}"));
    format!(
        "reason={} operation={}{}",
        error.reason().as_str(),
        error.operation(),
        sqlite.unwrap_or_default()
    )
}

/// Says what SQLite refused, and why: that the disk is full, or that somebody else writes. Events and the line of a failed
/// start have no place for it, and some of those who ask make nothing of a failure.
fn tell<T>(failed: &str, done: Result<T, StoreError>) -> Result<T, StoreError> {
    done.inspect_err(|error| {
        if error.sqlite_code().is_some() {
            report::store_failed(failed, &told(error));
        }
    })
}

#[derive(Clone)]
pub(crate) struct Store {
    database: Arc<Path>,
    requests: mpsc::Sender<Request>,
    is_refusing: Arc<AtomicBool>,
}

impl Store {
    /// Opens the store, and makes or migrates it when that is needed. The caller holds its lease.
    pub(crate) async fn open(database: PathBuf, clock: Clock) -> Result<Self, WriteError> {
        let place = Arc::from(database.as_path());
        let (requests, received) = mpsc::channel(WAITING);
        let (opened, is_open) = oneshot::channel();
        let serve = move || match tell("open-failed", StoreWriter::open(&database, &clock)) {
            Ok(writer) => {
                if opened.send(Ok(())).is_ok() {
                    write_what_is_asked(writer, received);
                }
            }
            Err(error) => drop(opened.send(Err(error))),
        };
        std::thread::Builder::new()
            .name("usage-store".to_owned())
            .spawn(serve)
            .map_err(|_| WriteError::Closed)?;
        is_open.await.map_err(|_| WriteError::Closed)??;
        Ok(Self {
            database: place,
            requests,
            is_refusing: Arc::default(),
        })
    }

    /// Where it was opened.
    pub(crate) fn database(&self) -> &Path {
        &self.database
    }

    /// Writes nothing any more, not even what was asked before. Only [`Self::close`] is left.
    pub(crate) fn refuse_writes(&self) {
        self.is_refusing.store(true, Ordering::Release);
    }

    /// Runs `work` on the store. It is left out when nobody waits for it any more by the time that it has its turn. Once it
    /// has begun it is run whole.
    pub(crate) async fn write<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut StoreWriter) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, WriteError> {
        let (answer, answered) = oneshot::channel();
        let is_refusing = Arc::clone(&self.is_refusing);
        let work: Work = Box::new(move |writer| {
            // Whoever waits for the answer learns that the store is closed.
            if !is_refusing.load(Ordering::Acquire) && !answer.is_closed() {
                drop(answer.send(tell("write-failed", work(writer))));
            }
        });
        let request = Request::Work(work);
        self.requests.send(request).await.map_err(|_| WriteError::Closed)?;
        Ok(answered.await.map_err(|_| WriteError::Closed)??)
    }

    /// How many requests have not had their turn yet.
    #[cfg(test)]
    pub(crate) fn waiting(&self) -> usize {
        self.requests.max_capacity() - self.requests.capacity()
    }

    /// Ends the thread once it did what was asked before, and leaves the store as one file. One that refuses writes is not
    /// closed as it should be: the next start has to put it right.
    pub(crate) async fn close(&self) -> Result<(), WriteError> {
        let (answer, answered) = oneshot::channel();
        self.requests
            .send(Request::Close(answer))
            .await
            .map_err(|_| WriteError::Closed)?;
        answered.await.map_err(|_| WriteError::Closed)??;
        if self.is_refusing.load(Ordering::Acquire) {
            return Err(WriteError::Closed);
        }
        Ok(())
    }
}

fn write_what_is_asked(mut writer: StoreWriter, mut requests: mpsc::Receiver<Request>) {
    while let Some(request) = requests.blocking_recv() {
        match request {
            Request::Work(work) => work(&mut writer),
            Request::Close(answer) => {
                drop(answer.send(tell("close-failed", writer.quiesce())));
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn store_below(directory: &tempfile::TempDir) -> Store {
        let clock = Clock::from_environment().unwrap();
        let opened = Store::open(directory.path().join("store/usage.sqlite"), clock);
        opened.await.unwrap()
    }

    /// Whoever was stopped or timed out has said how it ended, and what it still asked for would come after that.
    #[tokio::test]
    async fn what_nobody_waits_for_is_not_begun_and_what_has_begun_is_finished() {
        let directory = tempfile::tempdir().unwrap();
        let store = store_below(&directory).await;
        let (done, order) = std::sync::mpsc::channel();
        let note = |name: &'static str| {
            let done = done.clone();
            move |_: &mut StoreWriter| {
                done.send(name).unwrap();
                Ok(())
            }
        };
        let (begin, has_begun) = oneshot::channel();
        let (release, is_released) = std::sync::mpsc::channel::<()>();
        let finish = note("begun");
        let mut begun = Box::pin(store.write(move |writer| {
            begin.send(()).unwrap();
            is_released.recv().unwrap();
            finish(writer)
        }));
        assert!(futures_util::poll!(&mut begun).is_pending());
        has_begun.await.unwrap();
        let mut left = Box::pin(store.write(note("left")));
        assert!(futures_util::poll!(&mut left).is_pending());
        let mut waited_for = Box::pin(store.write(note("waited for")));
        assert!(futures_util::poll!(&mut waited_for).is_pending());

        drop((begun, left));
        release.send(()).unwrap();
        waited_for.await.unwrap();
        assert_eq!(order.try_iter().collect::<Vec<_>>(), ["begun", "waited for"]);
    }

    #[tokio::test]
    async fn what_was_asked_first_is_done_first_and_a_closed_store_refuses() {
        let directory = tempfile::tempdir().unwrap();
        let store = store_below(&directory).await;
        let (done, order) = std::sync::mpsc::channel();
        let note = |name: &'static str| {
            let done = done.clone();
            store.write(move |_| {
                done.send(name).unwrap();
                Ok(name)
            })
        };
        let (first, second) = tokio::join!(note("first"), note("second"));
        assert_eq!((first.unwrap(), second.unwrap()), ("first", "second"));
        assert_eq!(order.try_iter().collect::<Vec<_>>(), ["first", "second"]);

        store.close().await.unwrap();
        assert!(!directory.path().join("store/usage.sqlite-wal").exists());
        assert!(matches!(store.write(|_| Ok(())).await, Err(WriteError::Closed)));
        assert!(matches!(store.close().await, Err(WriteError::Closed)));
    }
}
