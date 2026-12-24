//! The events a page follows. It is told a snapshot of the engine and then whether the engine is there, and from then on
//! what changes. A stream that ends says why first; the browser then asks for another one.

use std::convert::Infallible;
use std::pin::pin;
use std::time::Duration;

use ai_usage_control::client::Client;
use ai_usage_control::error::{ControlError, ErrorCode};
use ai_usage_control::event::Payload;
use ai_usage_control::identity::InstanceId;
use ai_usage_control::source_control::{ReportPublished, Snapshot};
use ai_usage_control::status::Status;
use ai_usage_domain::json_output;
use axum::body::Bytes;
use futures_util::{Stream, StreamExt as _, stream};
use serde::Serialize;
use serde_json::json;
use tokio::sync::mpsc::error::SendError;
use tokio::sync::mpsc::{self, Sender};
use tokio::time::{Instant, MissedTickBehavior, interval_at, sleep};

use super::{Unfit, unfit};

/// How long a browser waits before it asks again, in milliseconds.
const RETRY: u32 = 3000;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Pace {
    /// A connection on which nothing moves is closed, here and elsewhere.
    pub(crate) heartbeat: Duration,
    /// How often the engine is asked for its status, beside the events it tells.
    pub(crate) probe: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            heartbeat: Duration::from_secs(5),
            probe: Duration::from_secs(5),
        }
    }
}

/// What one page is told. The engine is followed for as long as somebody reads.
pub(crate) fn of(engine: Client, pace: Pace) -> impl Stream<Item = Result<Bytes, Infallible>> + Send + 'static {
    // One frame waits for a page that is slow, and `News` keeps the latest state only.
    let (page, told) = mpsc::channel(1);
    tokio::spawn(async move {
        tokio::select! {
            () = page.closed() => {}
            // It fails when the page has left, which ends the stream as well.
            _ = tell(&engine, pace, &page) => {}
        }
    });
    stream::unfold(told, async |mut told| Some((Ok(told.recv().await?), told)))
}

async fn tell(engine: &Client, pace: Pace, page: &Sender<Bytes>) -> Result<(), SendError<Bytes>> {
    page.send(Bytes::from(format!("retry: {RETRY}\n\n"))).await?;
    let first = match engine.status().await {
        Ok(status) => status,
        Err(error) => {
            let last = ending(unfit_after(&error), "usage-engine:initial-status-failed");
            return page.send(last).await;
        }
    };
    page.send(snapshot_frame(&first.source_control)).await?;
    if let Some(why) = unfit(&first) {
        return page.send(ending(why, &id_of(&first))).await;
    }
    page.send(control_state("live", &id_of(&first))).await?;

    let mut news = News::after(&first);
    let (why, id) = follow(engine, pace, page, &mut news).await?;
    while let Some(frame) = news.take() {
        page.send(frame).await?;
    }
    page.send(ending(why, &id)).await
}

/// Tells what changes until there is a reason to end, and gives that reason with the identifier it is told under.
async fn follow(
    engine: &Client,
    pace: Pace,
    page: &Sender<Bytes>,
    news: &mut News,
) -> Result<(Unfit, String), SendError<Bytes>> {
    // It holds the read that is under way, so nothing is lost when another branch comes first.
    let changes = stream::unfold(engine.changes(), async |mut changes| {
        Some((changes.next().await, changes))
    });
    let mut changes = pin!(changes);
    let ask = async || {
        sleep(pace.probe).await;
        engine.status().await
    };
    let mut probe = pin!(ask());
    let mut heartbeat = interval_at(Instant::now() + pace.heartbeat, pace.heartbeat);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // The changes go on through an engine that starts again, which looks like none for a second or two. So the stream
    // ends when a second probe in a row finds none, with no status in between.
    let mut was_unreachable = false;
    loop {
        let status = tokio::select! {
            room = page.reserve(), if news.is_waiting() => {
                let room = room.map_err(|_| SendError(Bytes::new()))?;
                if let Some(frame) = news.take() {
                    room.send(frame);
                }
                continue;
            }
            _ = heartbeat.tick() => {
                if !news.is_waiting() {
                    // A page that has something left to read needs none.
                    let _is_told = page.try_send(Bytes::from_static(b": heartbeat\n\n"));
                }
                continue;
            }
            Some(change) = changes.next() => match change.map(|event| event.payload) {
                Ok(Payload::Status(status)) => *status,
                Ok(Payload::SourceControl(snapshot)) => {
                    news.snapshot(*snapshot);
                    continue;
                }
                Ok(Payload::ReportPublished(publication)) => {
                    news.publication(publication);
                    continue;
                }
                Ok(Payload::CommandCompleted(_)) => continue,
                Err(error) => return Ok((unfit_after(&error), "usage-engine:events-failed".to_owned())),
            },
            probed = &mut probe => {
                probe.set(ask());
                match probed {
                    Ok(status) => status,
                    Err(error) if is_unreachable(&error) && !was_unreachable => {
                        was_unreachable = true;
                        continue;
                    }
                    Err(error) => return Ok((unfit_after(&error), "usage-engine:control-error".to_owned())),
                }
            }
        };
        was_unreachable = false;
        let (why, id) = (unfit(&status), id_of(&status));
        news.snapshot(status.source_control);
        if let Some(why) = why {
            return Ok((why, id));
        }
    }
}

/// What the page was not told yet. Only the latest state counts, so a page that is slow skips the ones before.
struct News {
    snapshot: Option<Snapshot>,
    publication: Option<ReportPublished>,
    last_snapshot: (InstanceId, u64),
    last_revision: Option<String>,
}

impl News {
    /// Nothing, for a page that was told this status.
    fn after(status: &Status) -> Self {
        let revision = status.source_control.publication.revision.as_ref();
        Self {
            snapshot: None,
            publication: None,
            last_snapshot: (
                status.source_control.instance_id.clone(),
                status.source_control.generation,
            ),
            last_revision: revision.map(ToString::to_string),
        }
    }

    fn snapshot(&mut self, snapshot: Snapshot) {
        let (instance_id, generation) = &self.last_snapshot;
        // A probe may answer after an event that is newer.
        if snapshot.instance_id == *instance_id && snapshot.generation <= *generation {
            return;
        }
        self.last_snapshot = (snapshot.instance_id.clone(), snapshot.generation);
        self.snapshot = Some(snapshot);
    }

    fn publication(&mut self, publication: ReportPublished) {
        let revision = Some(publication.revision.to_string());
        if revision != self.last_revision {
            self.last_revision = revision;
            self.publication = Some(publication);
        }
    }

    fn is_waiting(&self) -> bool {
        self.snapshot.is_some() || self.publication.is_some()
    }

    fn take(&mut self) -> Option<Bytes> {
        if let Some(snapshot) = self.snapshot.take() {
            return Some(snapshot_frame(&snapshot));
        }
        let publication = self.publication.take()?;
        let id = format!(
            "{}:report:{}",
            publication.instance_id, publication.source_control_generation
        );
        Some(frame("report-published", &id, &publication))
    }
}

/// There is no engine: it left no address, or nobody listens there.
fn is_unreachable(error: &ControlError) -> bool {
    matches!(error.code(), ErrorCode::EngineUnavailable | ErrorCode::TransportFailed)
}

fn unfit_after(error: &ControlError) -> Unfit {
    if error.code() == ErrorCode::ProtocolMismatch {
        Unfit::Incompatible
    } else {
        Unfit::Disconnected
    }
}

fn id_of(status: &Status) -> String {
    format!("{}:control:{}", status.instance_id(), status.generation)
}

fn snapshot_id(snapshot: &Snapshot) -> String {
    format!("{}:{}", snapshot.instance_id, snapshot.generation)
}

fn snapshot_frame(snapshot: &Snapshot) -> Bytes {
    frame("snapshot", &snapshot_id(snapshot), snapshot)
}

fn ending(why: Unfit, id: &str) -> Bytes {
    match why {
        Unfit::Disconnected => control_state("disconnected", id),
        Unfit::Incompatible => control_state("protocol-mismatch", id),
    }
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
