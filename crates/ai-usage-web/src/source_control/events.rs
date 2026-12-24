//! The events a page follows. It is told a snapshot of the engine and then whether the engine is there, and from then on
//! what changes. A stream that ends says why first; the browser then asks for another one.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_control::identity::{InstanceId, PublicationRevision};
use ai_usage_control::source_control::Snapshot;
use ai_usage_domain::json_output;
use axum::body::Bytes;
use futures_util::{Stream, stream};
use serde::Serialize;
use serde_json::json;
use tokio::sync::mpsc::error::SendError;
use tokio::sync::mpsc::{self, Sender};
use tokio::time::{Instant, MissedTickBehavior, interval_at};
use tokio_util::sync::CancellationToken;

use super::Unfit;
use super::following::{Follower, Known};

/// How long a browser waits before it asks again, in milliseconds.
const RETRY: u32 = 3000;

/// What one page is told, until it leaves or the server stops. A connection on which nothing moves is closed, here and
/// elsewhere, so it is told a `heartbeat` that often.
pub(super) fn of(
    follower: Arc<Follower>,
    heartbeat: Duration,
    stopping: CancellationToken,
) -> impl Stream<Item = Result<Bytes, Infallible>> + Send + 'static {
    // One frame waits for a page that is slow. Only the latest state counts, so such a page skips the ones before.
    let (page, told) = mpsc::channel(1);
    tokio::spawn(async move {
        tokio::select! {
            () = page.closed() => {}
            // Nobody asks for the next frame of a page that reads nothing, so the end of the stream would come too late.
            () = stopping.cancelled() => {}
            // It fails when the page has left, which ends the stream as well.
            _ = tell(&follower, heartbeat, &page) => {}
        }
    });
    stream::unfold(told, async |mut told| Some((Ok(told.recv().await?), told)))
}

async fn tell(follower: &Follower, heartbeat: Duration, page: &Sender<Bytes>) -> Result<(), SendError<()>> {
    let retry = Bytes::from(format!("retry: {RETRY}\n\n"));
    page.reserve().await?.send(retry);
    // The engine is followed for as long as this is kept.
    let following = follower.join().await;
    let mut known = following.known.clone();
    let mut told = Told::default();
    let mut heartbeat = interval_at(Instant::now() + heartbeat, heartbeat);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        let room = page.reserve().await?;
        let next = told.next(&known.borrow_and_update());
        if let Some(frame) = next {
            room.send(frame);
            if told.is_over {
                return Ok(());
            }
            continue;
        }
        tokio::select! {
            changed = known.changed() => {
                if changed.is_err() {
                    return Ok(());
                }
            }
            _ = heartbeat.tick() => room.send(Bytes::from_static(b": heartbeat\n\n")),
        }
    }
}

/// What a page was told so far.
#[derive(Default)]
struct Told {
    snapshot: Option<(InstanceId, u64)>,
    is_live: bool,
    revision: Option<PublicationRevision>,
    is_over: bool,
}

impl Told {
    /// The next thing to tell, if the page does not know it all.
    fn next(&mut self, known: &Known) -> Option<Bytes> {
        if let Some(snapshot) = &known.snapshot {
            let last = Some((snapshot.instance_id.clone(), snapshot.generation));
            if self.snapshot != last {
                if self.snapshot.is_none() {
                    self.revision.clone_from(&snapshot.publication.revision);
                }
                self.snapshot = last;
                return Some(frame("snapshot", &snapshot_id(snapshot), snapshot));
            }
            if !self.is_live && known.ending.is_none() {
                self.is_live = true;
                return Some(control_state("live", &known.status));
            }
        }
        if let Some(publication) = known.publication()
            && self.revision.as_ref() != Some(&publication.revision)
        {
            self.revision = Some(publication.revision.clone());
            let id = format!(
                "{}:report:{}",
                publication.instance_id, publication.source_control_generation
            );
            return Some(frame("report-published", &id, publication));
        }
        let (why, id) = known.ending.as_ref()?;
        self.is_over = true;
        let state = match why {
            Unfit::Disconnected => "disconnected",
            Unfit::Incompatible => "protocol-mismatch",
        };
        Some(control_state(state, id))
    }
}

fn snapshot_id(snapshot: &Snapshot) -> String {
    format!("{}:{}", snapshot.instance_id, snapshot.generation)
}

fn control_state(state: &str, id: &str) -> Bytes {
    frame("control-state", id, &json!({ "state": state }))
}

/// The client of the engine held each document to its limit when it read it.
fn frame(event: &str, id: &str, data: &impl Serialize) -> Bytes {
    // Texts and numbers always encode, on one line.
    let data = json_output::to_vec(data).unwrap_or_default();
    let head = format!("event: {event}\nid: {id}\ndata: ");
    [head.as_bytes(), &data, b"\n\n"].concat().into()
}
