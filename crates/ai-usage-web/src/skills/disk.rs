//! The threads that work on the files of the Skills.

use std::sync::Arc;

use tokio::sync::Semaphore;
use tokio::task::spawn_blocking;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// More requests than this wait for their turn. A page that opens asks for as many things at once.
const MOST_AT_ONCE: usize = 4;

/// Work that waits for the disk, and for other programs that work on the same Skill, so no thread that answers requests
/// does it. All of it may write: whoever reads a Skill finishes the edit that was cut off before.
pub(crate) struct Disk {
    turns: Arc<Semaphore>,
    under_way: TaskTracker,
    stopping: CancellationToken,
}

impl Disk {
    pub(crate) fn new(stopping: CancellationToken) -> Self {
        Self {
            turns: Arc::new(Semaphore::new(MOST_AT_ONCE)),
            under_way: TaskTracker::new(),
            stopping,
        }
    }

    /// Does this work once it is its turn. It never begins when nobody waits for it any more by then, or when the server has
    /// to stop. Once it has begun it comes to its end, whoever leaves, so that no change is left half done. `None` when it
    /// did not begin or did not come to its end.
    pub(crate) async fn run<T: Send + 'static>(&self, work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        let turn = Arc::clone(&self.turns).acquire_owned().await.ok()?;
        // Whoever waits for the end of the work sees this one before it is asked whether it may begin.
        let under_way = self.under_way.token();
        if self.stopping.is_cancelled() {
            return None;
        }
        let working = spawn_blocking(move || {
            let _until_it_ends = (turn, under_way);
            work()
        });
        working.await.ok()
    }

    /// What tells when the work that has begun is done. The server has to stop first, or there may be more.
    pub(crate) fn under_way(&self) -> TaskTracker {
        self.under_way.clone()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::{self, RecvTimeoutError};
    use std::time::Duration;

    use futures_util::FutureExt as _;
    use tokio::sync::oneshot;
    use tokio::time::timeout;

    use super::*;

    /// Longer than a test ever waits for something that comes. Work that has to go on meanwhile takes twice as long.
    const LONGEST: Duration = Duration::from_secs(60);

    /// Begins work for somebody who leaves then. It ends with what this gives back.
    async fn begin(disk: &Disk, done: &Arc<AtomicUsize>) -> mpsc::Sender<()> {
        let (says_so, has_begun) = oneshot::channel();
        let (until, ends) = mpsc::channel::<()>();
        let done = Arc::clone(done);
        let work = move || {
            // Nobody hears it any more when it begins too late. It counts all the same.
            let _is_heard = says_so.send(());
            assert_eq!(ends.recv_timeout(2 * LONGEST), Err(RecvTimeoutError::Disconnected));
            done.fetch_add(1, Ordering::Relaxed);
        };
        tokio::select! {
            begun = has_begun => begun.unwrap(),
            _ = disk.run(work) => panic!("the work ended by itself"),
        }
        until
    }

    async fn all_done(disk: &Disk) {
        let under_way = disk.under_way();
        under_way.close();
        timeout(LONGEST, under_way.wait()).await.unwrap();
    }

    #[tokio::test]
    async fn work_that_has_begun_is_done_and_what_nobody_waits_for_any_more_never_begins() {
        let disk = Disk::new(CancellationToken::new());
        let done = Arc::new(AtomicUsize::new(0));
        let mut under_way = Vec::new();
        for _ in 0..MOST_AT_ONCE {
            under_way.push(timeout(LONGEST, begin(&disk, &done)).await.unwrap());
        }
        // It waits for its turn, and leaves.
        assert!(begin(&disk, &done).now_or_never().is_none());
        assert_eq!(done.load(Ordering::Relaxed), 0);
        drop(under_way);
        all_done(&disk).await;
        assert_eq!(done.load(Ordering::Relaxed), MOST_AT_ONCE);
        assert_eq!(disk.run(|| 1).await, Some(1));
    }

    #[tokio::test]
    async fn a_server_that_stops_begins_nothing_and_can_wait_for_the_rest() {
        let stopping = CancellationToken::new();
        let disk = Disk::new(stopping.clone());
        let done = Arc::new(AtomicUsize::new(0));
        let until = timeout(LONGEST, begin(&disk, &done)).await.unwrap();
        stopping.cancel();
        assert_eq!(disk.run(|| 1).await, None);
        let under_way = disk.under_way();
        under_way.close();
        assert!(under_way.wait().now_or_never().is_none());
        drop(until);
        all_done(&disk).await;
        assert_eq!(done.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn work_that_panics_leaves_its_turn() {
        let disk = Disk::new(CancellationToken::new());
        for _ in 0..=MOST_AT_ONCE {
            assert_eq!(disk.run(|| -> u8 { panic!("a defect of the work") }).await, None);
        }
        assert_eq!(disk.run(|| 1).await, Some(1));
        all_done(&disk).await;
    }
}
