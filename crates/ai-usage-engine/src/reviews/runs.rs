//! The reviews that this engine has started, until the end of each one is written.

use std::collections::HashMap;
use std::sync::Arc;

use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Default)]
pub(super) struct Runs(Arc<watch::Sender<State>>);

#[derive(Default)]
struct State {
    is_stopping: bool,
    /// By the id of their attempts.
    runs: HashMap<String, Run>,
    /// Those that may still start a client.
    starts: usize,
}

struct Run {
    pid: u32,
    stopping: CancellationToken,
}

/// A start that the end of the engine waits for, and that stops what it starts.
pub(super) struct Start(Runs);

/// A client that may still run. The end of the engine waits for it until this is dropped.
pub(super) struct Followed {
    attempt_id: String,
    runs: Runs,
}

impl Runs {
    /// `None` once the engine ends.
    pub(super) fn hold_start(&self) -> Option<Start> {
        let is_held = self.0.send_if_modified(|state| {
            state.starts += usize::from(!state.is_stopping);
            !state.is_stopping
        });
        is_held.then(|| Start(self.clone()))
    }

    pub(super) fn follow(&self, attempt_id: &str, pid: u32, stopping: CancellationToken) -> Followed {
        self.0
            .send_modify(|state| drop(state.runs.insert(attempt_id.to_owned(), Run { pid, stopping })));
        Followed {
            attempt_id: attempt_id.to_owned(),
            runs: self.clone(),
        }
    }

    pub(super) fn is_stopping(&self) -> bool {
        self.0.borrow().is_stopping
    }

    pub(super) fn pid_of(&self, attempt_id: &str) -> Option<u32> {
        self.0.borrow().runs.get(attempt_id).map(|run| run.pid)
    }

    pub(super) fn stop(&self, attempt_id: &str) {
        if let Some(run) = self.0.borrow().runs.get(attempt_id) {
            run.stopping.cancel();
        }
    }

    /// Lets nothing start any more, stops every client and waits until the end of each one is written. Says how many there
    /// were. A start that is under way goes on until its client runs, or has failed.
    pub(super) async fn stop_all(&self) -> usize {
        self.0.send_modify(|state| state.is_stopping = true);
        self.until(|state| state.starts == 0).await;
        let stopped = {
            let state = self.0.borrow();
            for run in state.runs.values() {
                run.stopping.cancel();
            }
            state.runs.len()
        };
        self.until(|state| state.runs.is_empty()).await;
        stopped
    }

    async fn until(&self, is_so: impl FnMut(&State) -> bool) {
        // It cannot fail: whoever changes the state is here.
        drop(self.0.subscribe().wait_for(is_so).await);
    }
}

impl Followed {
    pub(super) fn attempt_id(&self) -> &str {
        &self.attempt_id
    }
}

impl Drop for Start {
    fn drop(&mut self) {
        self.0.0.send_modify(|state| state.starts -= 1);
    }
}

impl Drop for Followed {
    fn drop(&mut self) {
        self.runs
            .0
            .send_modify(|state| drop(state.runs.remove(&self.attempt_id)));
    }
}

#[cfg(test)]
mod tests {
    use futures_util::poll;

    use super::*;

    #[tokio::test]
    async fn the_end_waits_for_the_starts_then_stops_what_they_started_and_waits_for_its_end() {
        let runs = Runs::default();
        let start = runs.hold_start().unwrap();
        let mut stopping = Box::pin(runs.stop_all());
        assert!(poll!(&mut stopping).is_pending());
        assert!(runs.is_stopping() && runs.hold_start().is_none());

        // It had begun, so it may still start its client.
        let stop = CancellationToken::new();
        let followed = runs.follow("attempt", 7, stop.clone());
        assert_eq!((runs.pid_of("attempt"), runs.pid_of("other")), (Some(7), None));
        assert!(poll!(&mut stopping).is_pending());
        assert!(!stop.is_cancelled());
        drop(start);
        assert!(poll!(&mut stopping).is_pending());
        assert!(stop.is_cancelled());

        drop(followed);
        assert_eq!(stopping.await, 1);
        assert_eq!(runs.pid_of("attempt"), None);
    }

    #[test]
    fn only_the_review_that_is_named_is_stopped() {
        let runs = Runs::default();
        let (one, other) = (CancellationToken::new(), CancellationToken::new());
        let _followed = [
            runs.follow("one", 1, one.clone()),
            runs.follow("other", 2, other.clone()),
        ];
        runs.stop("unknown");
        runs.stop("one");
        assert!(one.is_cancelled() && !other.is_cancelled());
        // It is still followed: its end is not written.
        assert_eq!(runs.pid_of("one"), Some(1));
    }
}
