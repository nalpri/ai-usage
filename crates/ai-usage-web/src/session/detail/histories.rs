//! The histories that the tools keep on this machine, read for the pages a few at a time.

use std::io;
use std::panic;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;

use ai_usage_platform::clock::Clock;
use ai_usage_session_detail::{Harness, LocalSession, Unread, read};
use tokio_util::sync::CancellationToken;

use crate::readers::Readers;

/// More requests than this wait for their turn. A history may hold a gigabyte, in records of 32 MiB, and a page looks at one
/// Session at a time: a long one does not hold up the page beside it, and all of them leave the disk to the engine. Only
/// those of OpenCode are read one after the other, whatever the number of turns.
const MOST_AT_ONCE: usize = 2;

/// The name of the threads that read them.
const THREADS: &str = "history-reader";

type Read = dyn Fn(Harness, &str, &CancellationToken) -> Result<Option<LocalSession>, Unread> + Send + Sync;

pub(crate) struct Histories {
    readers: Readers,
    read: Arc<Read>,
}

impl Histories {
    /// Those below this home.
    pub(crate) fn of(home: PathBuf, clock: Clock) -> io::Result<Self> {
        Self::read_by(move |harness, source_session_id, cancellation| {
            read(&home, harness, source_session_id, &clock, cancellation)
        })
    }

    pub(crate) fn read_by(
        read: impl Fn(Harness, &str, &CancellationToken) -> Result<Option<LocalSession>, Unread> + Send + Sync + 'static,
    ) -> io::Result<Self> {
        Ok(Self {
            readers: Readers::start(THREADS, MOST_AT_ONCE)?,
            read: Arc::new(read),
        })
    }

    /// Reads the history of a Session once it is its turn, and tells what it says on the thread that read it: that may take
    /// long as well. The read is given up when nobody waits for it any more, or when the server has to stop. One that did not
    /// begin by then never does.
    pub(super) async fn tell<T: Send + 'static>(
        &self,
        harness: Harness,
        source_session_id: String,
        stopping: &CancellationToken,
        tell: impl FnOnce(LocalSession) -> Result<T, Unread> + Send + 'static,
    ) -> Result<Option<T>, Unread> {
        let is_over = stopping.child_token();
        let _leaves = is_over.clone().drop_guard();
        let read = Arc::clone(&self.read);
        let told = self.readers.run(move || {
            if is_over.is_cancelled() {
                return Err(Unread::Cancelled);
            }
            read(harness, &source_session_id, &is_over)?.map(tell).transpose()
        });
        match stopping.run_until_cancelled(told).await {
            Some(Some(told)) => told,
            // A defect met while reading tells no more of a history than a file that cannot be read.
            Some(None) => Err(Unread::Unreadable),
            None => Err(Unread::Cancelled),
        }
    }
}

/// The message of a panic can hold a text of the history. So a thread that reads one only tells where it met the defect.
pub(crate) fn keep_defects_private(tell: impl Fn(&str) + Send + Sync + 'static) {
    let tell_all = panic::take_hook();
    panic::set_hook(Box::new(move |defect| {
        if thread::current().name() != Some(THREADS) {
            tell_all(defect);
        } else if let Some(place) = defect.location() {
            tell(&place.to_string());
        }
    }));
}

/// Histories whose reads wait for the test.
#[cfg(test)]
pub(crate) mod held {
    use std::sync::mpsc::{RecvTimeoutError, Sender, channel};
    use std::time::Duration;

    use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};
    use tokio::time::timeout;

    use super::*;

    /// Far longer than a busy machine needs for what a test waits for.
    pub(crate) const PATIENCE: Duration = Duration::from_secs(60);

    /// A read that has begun. It goes on once this is gone, and not before: a read may be long at something else when it is
    /// given up.
    pub(crate) struct Begun {
        pub(crate) source_session_id: String,
        pub(crate) cancellation: CancellationToken,
        _until: Sender<()>,
    }

    /// Such histories, and the reads of them that begin.
    pub(crate) fn held(
        read: impl Fn(Harness, &str, &CancellationToken) -> Result<Option<LocalSession>, Unread> + Send + Sync + 'static,
    ) -> (Histories, UnboundedReceiver<Begun>) {
        let (begins, begun) = unbounded_channel();
        let histories = Histories::read_by(move |harness, source_session_id, cancellation| {
            let (until, goes_on) = channel();
            let begun = Begun {
                source_session_id: source_session_id.to_owned(),
                cancellation: cancellation.clone(),
                _until: until,
            };
            begins.send(begun).unwrap();
            let gone = Err(RecvTimeoutError::Disconnected);
            assert_eq!(goes_on.recv_timeout(2 * PATIENCE), gone, "nobody let the read go on");
            read(harness, source_session_id, cancellation)
        });
        (histories.unwrap(), begun)
    }

    pub(crate) async fn next(begun: &mut UnboundedReceiver<Begun>) -> Begun {
        timeout(PATIENCE, begun.recv()).await.unwrap().unwrap()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use futures_util::FutureExt as _;
    use tokio::sync::mpsc::UnboundedReceiver;
    use tokio::time::timeout;

    use super::held::{Begun, PATIENCE, held, next};
    use super::*;

    /// Histories that hold no Session.
    fn empty() -> (Histories, UnboundedReceiver<Begun>) {
        held(|_, _, _| Ok(None))
    }

    async fn ask(histories: &Histories, id: &str, stopping: &CancellationToken) -> Result<Option<()>, Unread> {
        let told = histories.tell(Harness::Codex, id.to_owned(), stopping, |_| Ok(()));
        timeout(PATIENCE, told).await.unwrap()
    }

    /// Whoever begins has a turn. So nothing goes on once all of them are free, and what began is in `begun`.
    async fn nothing_goes_on(histories: &Histories) {
        let turns = histories.readers.turns();
        let every_turn = turns.acquire_many(u32::try_from(MOST_AT_ONCE).unwrap());
        drop(timeout(PATIENCE, every_turn).await.unwrap().unwrap());
    }

    #[tokio::test]
    async fn a_read_that_nobody_waits_for_ends_and_one_that_waits_for_its_turn_never_begins() {
        let stopping = CancellationToken::new();
        let (histories, mut begun) = empty();
        let asking = |id| ask(&histories, id, &stopping);
        let (mut first, mut second) = (Box::pin(asking("first")), Box::pin(asking("second")));
        let mut reads = Vec::new();
        for _ in 0..MOST_AT_ONCE {
            tokio::select! {
                read = next(&mut begun) => reads.push(read),
                _ = &mut first => panic!("the first ended by itself"),
                _ = &mut second => panic!("the second ended by itself"),
            }
        }
        // It waits for its turn, and leaves.
        assert!(asking("third").now_or_never().is_none());
        drop(first);
        let given_up = reads.iter().position(|read| read.source_session_id == "first").unwrap();
        let given_up = reads.swap_remove(given_up);
        timeout(PATIENCE, given_up.cancellation.cancelled()).await.unwrap();
        assert!(!reads[0].cancellation.is_cancelled());
        // Its turn is the one of the next that asks.
        drop(given_up);
        let mut fourth = Box::pin(asking("fourth"));
        let read = tokio::select! {
            read = next(&mut begun) => read,
            _ = &mut fourth => panic!("the fourth ended by itself"),
        };
        assert_eq!(read.source_session_id, "fourth");
        drop((read, reads));
        assert_eq!(tokio::join!(second, fourth), (Ok(None), Ok(None)));
        assert!(begun.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_server_that_stops_waits_for_no_read_and_begins_none() {
        let stopping = CancellationToken::new();
        let (histories, mut begun) = empty();
        let stop = async {
            let reads = [next(&mut begun).await, next(&mut begun).await];
            stopping.cancel();
            reads
        };
        let asking = |id| ask(&histories, id, &stopping);
        let (first, second, third, reads) = tokio::join!(asking("first"), asking("second"), asking("third"), stop);
        // Two of them are still read.
        assert_eq!([first, second, third], [Err(Unread::Cancelled); 3]);
        assert!(reads.iter().all(|read| read.cancellation.is_cancelled()));
        assert_eq!(asking("fourth").await, Err(Unread::Cancelled));
        drop(reads);
        nothing_goes_on(&histories).await;
        assert!(begun.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_turn_that_comes_when_the_server_stops_begins_nothing() {
        let stopping = CancellationToken::new();
        let (histories, mut begun) = empty();
        let turns = histories.readers.turns();
        let every_turn = turns.acquire_many(u32::try_from(MOST_AT_ONCE).unwrap()).await.unwrap();
        let mut asked = Box::pin(ask(&histories, "session", &stopping));
        assert!((&mut asked).now_or_never().is_none());
        stopping.cancel();
        drop(every_turn);
        assert_eq!(asked.await, Err(Unread::Cancelled));
        nothing_goes_on(&histories).await;
        assert!(begun.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_defect_is_an_unreadable_history_and_only_tells_where_it_is() {
        const PRIVATE: &str = "a prompt of the history";
        let [said, told] = [(), ()].map(|()| Arc::new(Mutex::new(Vec::new())));
        let (says, tells) = (Arc::clone(&said), Arc::clone(&told));
        let before = panic::take_hook();
        panic::set_hook(Box::new(move |defect| {
            says.lock().unwrap().push(defect.to_string());
            before(defect);
        }));
        keep_defects_private(move |place| tells.lock().unwrap().push(place.to_owned()));
        let stopping = CancellationToken::new();
        let histories = Histories::read_by(|_, _, _| panic!("{PRIVATE}")).unwrap();
        for _ in 0..=MOST_AT_ONCE {
            assert_eq!(ask(&histories, "session", &stopping).await, Err(Unread::Unreadable));
        }
        let told = told.lock().unwrap();
        assert_eq!(told.len(), MOST_AT_ONCE + 1);
        assert!(told.iter().all(|place| place.starts_with(file!())), "{told:?}");
        assert!(!said.lock().unwrap().iter().any(|defect| defect.contains(PRIVATE)));
        // The threads that read no history tell all of theirs.
        thread::spawn(|| panic!("a defect of another thread"))
            .join()
            .unwrap_err();
        assert!(
            said.lock()
                .unwrap()
                .iter()
                .any(|defect| defect.contains("a defect of another thread"))
        );
    }
}
