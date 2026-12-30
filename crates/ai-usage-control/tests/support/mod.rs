//! An engine that answers what a test wrote down, one answer for each request, in their order.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ai_usage_control::client::{Client, Timing};
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, Method};
use axum::response::Response;
use futures_util::StreamExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;

pub const INSTANCE: &str = "11111111-1111-4111-8111-111111111111";
pub const NEXT_INSTANCE: &str = "22222222-2222-4222-8222-222222222222";
pub const GENERATED_AT: &str = "2026-07-29T12:00:00.000Z";
pub const QUICK: Timing = Timing {
    request: Duration::from_secs(5),
    event_idle: Duration::from_secs(5),
    reconnect: Duration::from_millis(1),
    cancellation: Duration::from_secs(1),
};

pub struct Seen {
    /// The port the client connected from.
    pub from: u16,
    pub method: Method,
    pub path: String,
    pub headers: HeaderMap,
    pub body: String,
}

impl Seen {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(|value| value.to_str().unwrap())
    }
}

pub enum Answer {
    Give(Response),
    /// The engine takes the request and says nothing.
    Never,
    /// The answer, after the engine was started again.
    AsAnotherInstance(Response),
    /// The answer to a command, once somebody asked for the events again. Any other request gets the next answer.
    OnceFollowedAgain(Response),
}

impl From<Response> for Answer {
    fn from(response: Response) -> Self {
        Self::Give(response)
    }
}

#[derive(Clone)]
struct Script {
    answers: Arc<Mutex<VecDeque<Answer>>>,
    seen: Arc<Mutex<Vec<Seen>>>,
    rendezvous: PathBuf,
    port: u16,
}

pub struct Engine {
    script: Script,
    _directory: TempDir,
}

impl Engine {
    pub async fn start(answers: impl IntoIterator<Item = Answer>) -> Self {
        let directory = private_directory();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let script = Script {
            answers: Arc::new(Mutex::new(answers.into_iter().collect())),
            seen: Arc::default(),
            rendezvous: directory.path().join("rendezvous.json"),
            port: listener.local_addr().unwrap().port(),
        };
        script.publish(INSTANCE);
        let router = Router::new()
            .fallback(answer)
            .with_state(script.clone())
            .into_make_service_with_connect_info::<SocketAddr>();
        tokio::spawn(async move { axum::serve(listener, router).await });
        Self {
            script,
            _directory: directory,
        }
    }

    pub fn rendezvous(&self) -> &PathBuf {
        &self.script.rendezvous
    }

    pub fn client(&self, timing: Timing) -> Client {
        Client::new(&self.script.rendezvous, target())
            .unwrap()
            .with_timing(timing)
    }

    /// The requests so far, as `METHOD path`.
    pub fn requests(&self) -> Vec<String> {
        let seen = self.script.seen.lock().unwrap();
        seen.iter()
            .map(|seen| format!("{} {}", seen.method, seen.path))
            .collect()
    }

    pub fn seen(&self) -> Vec<Seen> {
        std::mem::take(&mut self.script.seen.lock().unwrap())
    }
}

impl Script {
    fn publish(&self, instance: &str) {
        let rendezvous = Rendezvous {
            instance_id: InstanceId::parse(instance).unwrap(),
            port: self.port,
            target: target(),
            token: Token::random(),
        };
        write_private(&self.rendezvous, &rendezvous.document());
    }
}

async fn answer(State(script): State<Script>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let ConnectInfo(from) = parts.extensions.get::<ConnectInfo<SocketAddr>>().unwrap();
    let body = to_bytes(body, usize::MAX).await.unwrap();
    let is_command = parts.method == Method::POST;
    script.seen.lock().unwrap().push(Seen {
        from: from.port(),
        method: parts.method,
        path: parts.uri.path().to_owned(),
        headers: parts.headers,
        body: String::from_utf8(body.to_vec()).unwrap(),
    });
    let answer = {
        let mut answers = script.answers.lock().unwrap();
        let is_for_it = |answer: &Answer| is_command || !matches!(answer, Answer::OnceFollowedAgain(_));
        let place = answers.iter().position(is_for_it);
        place.and_then(|place| answers.remove(place))
    };
    match answer {
        Some(Answer::Give(response)) => response,
        Some(Answer::AsAnotherInstance(response)) => {
            script.publish(NEXT_INSTANCE);
            response
        }
        Some(Answer::Never) => std::future::pending().await,
        Some(Answer::OnceFollowedAgain(response)) => {
            let times = || {
                let seen = script.seen.lock().unwrap();
                seen.iter().filter(|seen| seen.path == "/v1/events").count()
            };
            while times() < 2 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            response
        }
        None => respond(418, "text/plain", "nothing was written down for this request"),
    }
}

pub fn target() -> TargetId {
    TargetId::parse(&"a".repeat(64)).unwrap()
}

/// Links on the way to it are resolved, since a rendezvous file refuses them.
pub fn private_directory() -> TempDir {
    let root = std::env::temp_dir().canonicalize().unwrap();
    let directory = TempDir::new_in(root).unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    directory
}

pub fn write_private(path: &PathBuf, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
}

pub fn respond(status: u16, media_type: &str, body: impl Into<Body>) -> Response {
    let response = Response::builder().status(status).header("content-type", media_type);
    response.body(body.into()).unwrap()
}

pub fn json(document: &Value) -> Answer {
    respond(200, "application/json", document.to_string()).into()
}

pub fn frame(event: &Value) -> String {
    let event_id = event["eventId"].as_str().unwrap();
    format!("id: {event_id}\nevent: usage-engine\ndata: {event}\n\n")
}

/// A stream with these events, which the engine then closes.
pub fn events(events: &[Value]) -> Answer {
    let frames: String = events.iter().map(frame).collect();
    respond(200, "text/event-stream", frames).into()
}

/// A stream with these events, which then says nothing more and stays open.
pub fn open_events(events: &[Value]) -> Answer {
    open_events_after(Duration::ZERO, events)
}

/// The same, whose first event comes this much later than the stream.
pub fn open_events_after(wait: Duration, events: &[Value]) -> Answer {
    let frames: String = events.iter().map(frame).collect();
    let told = futures_util::stream::once(async move {
        tokio::time::sleep(wait).await;
        Ok::<_, std::io::Error>(frames)
    });
    let body = Body::from_stream(told.chain(futures_util::stream::pending()));
    respond(200, "text/event-stream", body).into()
}

pub fn snapshot(instance: &str) -> Value {
    json!({
        "generatedAt": GENERATED_AT,
        "generation": 0,
        "instanceId": instance,
        "publication": {
            "acknowledgedRequestGeneration": 0,
            "dirty": false,
            "dirtyGeneration": 0,
            "lastOutcome": "not-run",
            "pendingDemand": false,
            "publishedGeneration": 0,
            "queued": false,
            "requestedGeneration": 0,
            "rtkCompletedGeneration": 0,
            "rtkRequiredGeneration": 0,
            "running": false,
        },
        "queueDepth": 0,
        "runningCount": 0,
        "sources": ai_usage_config::catalogue::SourceId::ALL.map(|source| {
            let definition = source.definition();
            json!({
                "availability": "not-detected",
                "cadenceMs": definition.cadence.as_millis(),
                "id": source,
                "label": definition.label,
                "lastOutcome": "not-run",
                "lifecycle": "dormant",
                "policy": "enabled",
                "reason": { "code": "input-missing" },
                "warnings": [],
            })
        }),
    })
}

pub fn status_at(instance: &str, generation: u64) -> Value {
    json!({
        "currentPublication": null,
        "degradedReason": null,
        "generatedAt": GENERATED_AT,
        "generation": generation,
        "instanceId": instance,
        "protocolVersion": 5,
        "readiness": "ready",
        "sourceControl": snapshot(instance),
        "storeSchemaVersion": 1,
    })
}

pub fn status() -> Value {
    status_at(INSTANCE, 0)
}

pub fn status_event(event_id: &str, sequence: u64, status: &Value) -> Value {
    json!({
        "event": "status",
        "eventId": event_id,
        "instanceId": status["instanceId"],
        "sequence": sequence,
        "status": status,
    })
}

pub fn published_event(event_id: &str, sequence: u64) -> Value {
    json!({
        "event": "report-published",
        "eventId": event_id,
        "instanceId": INSTANCE,
        "publication": {
            "instanceId": INSTANCE,
            "publishedAt": GENERATED_AT,
            "revision": format!("revision-{sequence}"),
            "sourceControlGeneration": sequence,
        },
        "sequence": sequence,
    })
}

pub fn completed_event(command: &str, command_id: &str, sequence: u64) -> Value {
    json!({
        "completion": {
            "command": command,
            "commandId": command_id,
            "completedAt": GENERATED_AT,
            "output": { "kind": "none" },
            "state": "succeeded",
        },
        "event": "command-completed",
        "eventId": format!("completion:{sequence}"),
        "instanceId": INSTANCE,
        "sequence": sequence,
    })
}

pub fn accepted(command_id: &str) -> Value {
    json!({
        "admission": "accepted",
        "commandId": command_id,
        "instanceId": INSTANCE,
        "ok": true,
        "protocolVersion": 5,
    })
}

pub fn cancelled(command_id: &str) -> Value {
    json!({
        "commandId": command_id,
        "disposition": "cancelled",
        "instanceId": INSTANCE,
        "protocolVersion": 5,
    })
}
