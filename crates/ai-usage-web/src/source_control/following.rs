//! Follows the engine once for all the pages. An engine lets a limited number of clients follow it, so a page takes none
//! of these places: what is known of the engine is kept here, and each page is told from it.

use std::pin::pin;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::Duration;

use ai_usage_control::client::Client;
use ai_usage_control::error::{ControlError, ErrorCode};
use ai_usage_control::event::Payload;
use ai_usage_control::source_control::{ReportPublished, Snapshot};
use ai_usage_control::status::Status;
use futures_util::{StreamExt as _, stream};
use tokio::sync::watch;
use tokio::time::sleep;
use tokio_util::sync::{CancellationToken, DropGuard};

use super::{Unfit, unfit};

pub(crate) struct Follower {
    engine: Client,
    /// How often the engine is asked for its status, beside the events it tells.
    probe: Duration,
    followed: Mutex<Weak<Following>>,
}

/// What the pages that are open share. The engine is left with the last one of them.
pub(super) struct Following {
    pub(super) known: watch::Receiver<Known>,
    _is_left: DropGuard,
}

impl Follower {
    pub(crate) fn new(engine: Client, probe: Duration) -> Self {
        Self {
            engine,
            probe,
            followed: Mutex::default(),
        }
    }

    /// For a page that opens. It asks once whether the engine is there: what the other pages know may be from before it
    /// left. Where it is not, the page is told so and nobody is followed. The first page, and the one after an ending,
    /// follows it from this answer on.
    pub(super) async fn join(&self) -> Arc<Following> {
        let mut first = Known::default();
        match self.engine.status().await {
            Ok(status) => first.learn_status(status),
            Err(error) => first.end(&error, "usage-engine:initial-status-failed"),
        }
        let is_there = first.ending.is_none();
        let (known, told) = watch::channel(first);
        let is_left = CancellationToken::new();
        let following = Arc::new(Following {
            known: told,
            _is_left: is_left.clone().drop_guard(),
        });
        if !is_there {
            return following;
        }
        let mut followed = self.followed.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(others) = followed.upgrade()
            && others.known.borrow().ending.is_none()
        {
            return others;
        }
        let (engine, probe) = (self.engine.clone(), self.probe);
        tokio::spawn(async move {
            tokio::select! {
                () = is_left.cancelled() => {}
                () = follow(&engine, probe, &known) => {}
            }
        });
        *followed = Arc::downgrade(&following);
        following
    }
}

/// The last state of the engine. It never goes back to an older one.
#[derive(Default)]
pub(super) struct Known {
    pub(super) snapshot: Option<Snapshot>,
    publication: Option<ReportPublished>,
    /// The identifier of the last status.
    pub(super) status: String,
    /// Why nobody follows the engine any more, with the identifier it is told under.
    pub(super) ending: Option<(Unfit, String)>,
}

impl Known {
    /// The last report that was published, unless the snapshot knows of a later one: a snapshot can come from a probe,
    /// which overtakes the events.
    pub(super) fn publication(&self) -> Option<&ReportPublished> {
        let (publication, snapshot) = (self.publication.as_ref()?, self.snapshot.as_ref()?);
        let is_shown = || match &snapshot.publication.revision {
            Some(revision) => *revision == publication.revision,
            None => true,
        };
        let is_last = snapshot.instance_id == publication.instance_id
            && (snapshot.generation < publication.source_control_generation || is_shown());
        is_last.then_some(publication)
    }

    /// Whether it is not older than the last one.
    fn learn(&mut self, snapshot: Snapshot) -> bool {
        let is_older = self
            .snapshot
            .as_ref()
            .is_some_and(|last| last.instance_id == snapshot.instance_id && last.generation > snapshot.generation);
        if !is_older {
            self.snapshot = Some(snapshot);
        }
        !is_older
    }

    /// The snapshot and what follows from the status at once, so that no page takes an engine for live that is not.
    fn learn_status(&mut self, status: Status) {
        let why = unfit(&status);
        let id = format!("{}:control:{}", status.instance_id(), status.generation);
        if self.learn(status.source_control) {
            self.ending = why.map(|why| (why, id.clone()));
            self.status = id;
        }
    }

    fn end(&mut self, error: &ControlError, id: &str) {
        let why = if error.code() == ErrorCode::ProtocolMismatch {
            Unfit::Incompatible
        } else {
            Unfit::Disconnected
        };
        self.ending = Some((why, id.to_owned()));
    }
}

/// Keeps `known` up to date until there is a reason to end.
async fn follow(engine: &Client, probe: Duration, known: &watch::Sender<Known>) {
    let end = |error: &ControlError, id| known.send_modify(|known| known.end(error, id));
    let is_another = |status: &Status| {
        let known = known.borrow();
        let last = known.snapshot.as_ref();
        last.is_none_or(|last| last.instance_id != *status.instance_id())
    };
    // It holds the read that is under way, so nothing is lost when another branch comes first.
    let subscribe = || {
        stream::unfold(engine.changes(), async |mut changes| {
            Some((changes.next().await, changes))
        })
    };
    let ask = async || {
        sleep(probe).await;
        engine.status().await
    };
    let mut changes = pin!(subscribe());
    let mut probed = pin!(ask());
    // The changes go on through an engine that starts again, which looks like none for a second or two. So it ends when
    // a second probe in a row finds none, with no status in between.
    let mut was_unreachable = false;
    while known.borrow().ending.is_none() {
        // Either of the two may be the first to find another engine. What the other one is about to say can still come
        // from the engine before, so it is given up and asked again.
        let status = tokio::select! {
            Some(change) = changes.next() => match change.map(|event| event.payload) {
                Ok(Payload::Status(status)) => {
                    if is_another(&status) {
                        probed.set(ask());
                    }
                    *status
                }
                Ok(Payload::SourceControl(snapshot)) => {
                    known.send_if_modified(|known| known.learn(*snapshot));
                    continue;
                }
                Ok(Payload::ReportPublished(publication)) => {
                    known.send_modify(|known| known.publication = Some(publication));
                    continue;
                }
                Ok(Payload::CommandCompleted(_)) => continue,
                Err(error) => return end(&error, "usage-engine:events-failed"),
            },
            answer = &mut probed => {
                probed.set(ask());
                match answer {
                    Ok(status) => {
                        if is_another(&status) {
                            changes.set(subscribe());
                        }
                        status
                    }
                    Err(error) if is_unreachable(&error) && !was_unreachable => {
                        was_unreachable = true;
                        continue;
                    }
                    Err(error) => return end(&error, "usage-engine:control-error"),
                }
            }
        };
        was_unreachable = false;
        known.send_modify(|known| known.learn_status(status));
    }
}

/// There is no engine: it left no address, or nobody listens there.
fn is_unreachable(error: &ControlError) -> bool {
    matches!(error.code(), ErrorCode::EngineUnavailable | ErrorCode::TransportFailed)
}
