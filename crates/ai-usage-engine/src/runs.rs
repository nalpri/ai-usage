//! The clients that this engine has started, until the end of each one is written. The reviews of sessions and the
//! delegated jobs are followed apart, in the same way.

use std::collections::HashMap;
use std::sync::Arc;

use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Default)]
pub(crate) struct Runs {
    /// Cancelled once the engine ends, and with it every token of [`Runs::token`].
    ending: CancellationToken,
    state: Arc<watch::Sender<State>>,
}

#[derive(Default)]
struct State {
    /// By the id of their rows.
    runs: HashMap<String, Run>,
    /// Those that may still start a client.
    starts: usize,
    /// How many clients had their end written after the engine was told to end.
    stopped: usize,
}

struct Run {
    pid: u32,
    stopping: CancellationToken,
}

/// A start that the end of the engine waits for.
pub(crate) struct Start(Runs);

/// A client that may still run. The end of the engine waits for it until this is dropped.
pub(crate) struct Followed {
    id: String,
    runs: Runs,
}

impl Runs {
    /// `None` once the engine ends.
    pub(crate) fn hold_start(&self) -> Option<Start> {
        let is_held = self.state.send_if_modified(|state| {
            let is_held = !self.is_stopping();
            state.starts += usize::from(is_held);
            is_held
        });
        is_held.then(|| Start(self.clone()))
    }

    /// Stops one client, from the moment that it is asked anything, and hears of the end of the engine too.
    pub(crate) fn token(&self) -> CancellationToken {
        self.ending.child_token()
    }

    /// `stopping` is the token that stops the client.
    pub(crate) fn follow(&self, id: &str, pid: u32, stopping: CancellationToken) -> Followed {
        self.state
            .send_modify(|state| drop(state.runs.insert(id.to_owned(), Run { pid, stopping })));
        Followed {
            id: id.to_owned(),
            runs: self.clone(),
        }
    }

    pub(crate) fn is_stopping(&self) -> bool {
        self.ending.is_cancelled()
    }

    pub(crate) fn pid_of(&self, id: &str) -> Option<u32> {
        self.state.borrow().runs.get(id).map(|run| run.pid)
    }

    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.state.borrow().runs.is_empty()
    }

    pub(crate) fn stop(&self, id: &str) {
        if let Some(run) = self.state.borrow().runs.get(id) {
            run.stopping.cancel();
        }
    }

    /// Lets nothing start any more, stops every client, and waits until the end of each one is written. Says how many there
    /// were. A client that is still asked what it can do is stopped as well: it gets nothing to do once this has begun.
    pub(crate) async fn stop_all(&self) -> usize {
        // Nobody starts or ends in between.
        self.state.send_modify(|_| self.ending.cancel());
        let mut state = self.state.subscribe();
        let over = state.wait_for(|state| state.starts == 0 && state.runs.is_empty());
        // It cannot fail: whoever changes the state is here.
        over.await.map_or(0, |state| state.stopped)
    }
}

impl Followed {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
}

impl Drop for Start {
    fn drop(&mut self) {
        self.0.state.send_modify(|state| state.starts -= 1);
    }
}

impl Drop for Followed {
    fn drop(&mut self) {
        self.runs.state.send_modify(|state| {
            state.stopped += usize::from(self.runs.is_stopping());
            state.runs.remove(&self.id);
        });
    }
}

#[cfg(test)]
mod tests {
    use futures_util::poll;

    use super::*;

    #[tokio::test]
    async fn the_end_stops_what_runs_and_what_starts_at_once_and_waits_for_the_end_of_both() {
        let runs = Runs::default();
        // It has its end already, and is none of those that are stopped.
        drop(runs.follow("before", 5, runs.token()));
        let (running, starting) = (runs.token(), runs.token());
        let followed = runs.follow("running", 6, running.clone());
        let start = runs.hold_start().unwrap();
        assert!(!runs.is_stopping() && !running.is_cancelled() && !starting.is_cancelled());

        let mut stopping = Box::pin(runs.stop_all());
        assert!(poll!(&mut stopping).is_pending());
        assert!(runs.is_stopping() && runs.hold_start().is_none());
        assert!(running.is_cancelled() && starting.is_cancelled() && runs.token().is_cancelled());
        // One is over before the other is, and counts all the same.
        drop(followed);
        assert!(poll!(&mut stopping).is_pending());

        // This one had its client a moment earlier.
        let followed = runs.follow("starting", 7, starting);
        assert_eq!((runs.pid_of("starting"), runs.pid_of("running")), (Some(7), None));
        drop(start);
        assert!(poll!(&mut stopping).is_pending());
        drop(followed);
        assert_eq!(stopping.await, 2);
        assert_eq!(runs.pid_of("starting"), None);
    }

    #[test]
    fn only_the_client_that_is_named_is_stopped() {
        let runs = Runs::default();
        let (one, other) = (runs.token(), runs.token());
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
