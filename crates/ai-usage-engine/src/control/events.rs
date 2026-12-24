//! The stream of events of one client.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::Response;
use futures_util::stream;
use tokio::sync::{OwnedSemaphorePermit, broadcast};
use tokio::time::{Instant, Interval, MissedTickBehavior};

use super::respond as respond_with;
use crate::board::{Following, Frame};

pub(super) const MEDIA_TYPE: &str = "text/event-stream";
/// Clients take an engine that says nothing for longer than this for gone.
const HEARTBEAT: Duration = Duration::from_secs(5);

struct Stream {
    first: VecDeque<Frame>,
    next: broadcast::Receiver<Frame>,
    heartbeat: Interval,
    /// Given back when the client is gone.
    _place: OwnedSemaphorePermit,
}

pub(super) fn respond(following: Following, place: OwnedSemaphorePermit) -> Response {
    let mut heartbeat = tokio::time::interval_at(Instant::now() + HEARTBEAT, HEARTBEAT);
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let stream = Stream {
        first: following.first.into(),
        next: following.next,
        heartbeat,
        _place: place,
    };
    let chunks = stream::unfold(stream, |mut stream| async {
        let chunk = stream.chunk().await?;
        Some((Ok::<_, Infallible>(chunk), stream))
    });
    let mut response = respond_with(
        StatusCode::OK,
        MEDIA_TYPE,
        "no-cache, no-store",
        Body::from_stream(chunks),
    );
    let headers = response.headers_mut();
    headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
    headers.insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    response
}

impl Stream {
    /// `None` ends the stream: the engine has nothing more to tell, or the client fell behind and has to come back for
    /// what it missed.
    async fn chunk(&mut self) -> Option<Bytes> {
        if let Some(frame) = self.first.pop_front() {
            return Some(Bytes::copy_from_slice(frame.as_bytes()));
        }
        tokio::select! {
            biased;
            frame = self.next.recv() => frame.ok().map(|frame| Bytes::copy_from_slice(frame.as_bytes())),
            _ = self.heartbeat.tick() => Some(Bytes::from_static(b": heartbeat\n\n")),
        }
    }
}
