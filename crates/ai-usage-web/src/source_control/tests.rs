//! The routes over real HTTP and the stream by itself, with an engine that answers what each test wrote down.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ai_usage_control::client::Client;
use ai_usage_control::identity::InstanceId;
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use axum::Router;
use axum::body::{Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use futures_util::{Stream, StreamExt as _};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use super::events::{Pace, of};
use super::{COMMAND, EVENTS};
use crate::tests::{Server, answer_of};

/// The documents of an engine, as the tests of its client have them.
#[path = "../../../ai-usage-control/tests/support/mod.rs"]
mod documents;

use documents::{INSTANCE, NEXT_INSTANCE, QUICK, frame, respond, status_event};

/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(20);
const NEVER: Duration = Duration::from_secs(3600);

/// An engine that is there and writes the store this program reads.
fn live(generation: u64) -> Value {
    live_as(INSTANCE, generation)
}

fn live_as(instance: &str, generation: u64) -> Value {
    let mut status = documents::status_at(instance, generation);
    status["storeSchemaVersion"] = json!(5);
    status["sourceControl"]["generation"] = json!(generation);
    status
}

fn with(mut status: Value, member: &str, value: Value) -> Value {
    status[member] = value;
    status
}

fn degraded() -> Value {
    let reason = json!({ "code": "store-failed", "message": "in /home/somebody" });
    with(with(live(0), "readiness", json!("degraded")), "degradedReason", reason)
}

/// An engine that takes every command. Each question for its status gets the next one of the script, and the last one
/// from then on. `None` stands for no engine. It tells its events once.
struct Engine {
    script: Script,
    _directory: tempfile::TempDir,
}

#[derive(Clone)]
struct Script {
    statuses: Arc<Mutex<VecDeque<Option<Value>>>>,
    events: Arc<Mutex<Option<Vec<Value>>>>,
    refusal: Option<&'static str>,
    /// The path after which another engine is there, at the same port.
    ends_after: Arc<Mutex<Option<&'static str>>>,
    instance: Arc<Mutex<&'static str>>,
    port: u16,
    commands: Arc<Mutex<Vec<Value>>>,
    rendezvous: PathBuf,
}

impl Engine {
    async fn start(statuses: impl IntoIterator<Item = Option<Value>>) -> Self {
        Self::telling(statuses, None, None).await
    }

    async fn telling(
        statuses: impl IntoIterator<Item = Option<Value>>,
        events: Option<Vec<Value>>,
        refusal: Option<&'static str>,
    ) -> Self {
        let directory = documents::private_directory();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let script = Script {
            statuses: Arc::new(Mutex::new(statuses.into_iter().collect())),
            events: Arc::new(Mutex::new(events)),
            refusal,
            ends_after: Arc::default(),
            instance: Arc::new(Mutex::new(INSTANCE)),
            port: listener.local_addr().unwrap().port(),
            commands: Arc::default(),
            rendezvous: directory.path().join("rendezvous.json"),
        };
        script.publish();
        let router = Router::new().fallback(play).with_state(script.clone());
        tokio::spawn(axum::serve(listener, router).into_future());
        Self {
            script,
            _directory: directory,
        }
    }

    fn client(&self) -> Client {
        Client::new(&self.script.rendezvous, documents::target())
            .unwrap()
            .with_timing(QUICK)
    }

    fn commands(&self) -> Vec<Value> {
        self.script.commands.lock().unwrap().clone()
    }
}

/// The connection breaks before there is an answer, as when the engine ends.
fn hang_up() -> Response {
    let broken = futures_util::stream::iter([Err::<Bytes, _>(std::io::Error::other("the engine ended"))]);
    respond(200, "application/json", axum::body::Body::from_stream(broken))
}

impl Script {
    fn publish(&self) {
        let rendezvous = Rendezvous {
            instance_id: InstanceId::parse(&self.instance.lock().unwrap()).unwrap(),
            port: self.port,
            target: documents::target(),
            token: Token::random(),
        };
        documents::write_private(&self.rendezvous, &rendezvous.document());
    }

    fn end_after(&self, path: &str) {
        let mut ends_after = self.ends_after.lock().unwrap();
        if ends_after.is_some_and(|last| last == path) {
            *ends_after = None;
            *self.instance.lock().unwrap() = NEXT_INSTANCE;
            self.publish();
        }
    }
}

async fn play(State(script): State<Script>, request: Request) -> Response {
    let document = |document: &Value| respond(200, "application/json", document.to_string());
    let path = request.uri().path().to_owned();
    match path.as_str() {
        "/v1/status" => {
            let mut statuses = script.statuses.lock().unwrap();
            let status = if statuses.len() > 1 {
                statuses.pop_front().unwrap()
            } else {
                statuses[0].clone()
            };
            drop(statuses);
            script.end_after(&path);
            status.map_or_else(hang_up, |status| document(&status))
        }
        "/v1/commands" => {
            let body = to_bytes(request.into_body(), usize::MAX).await.unwrap();
            let asked: Value = serde_json::from_slice(&body).unwrap();
            script.commands.lock().unwrap().push(asked["command"].clone());
            let mut answer = documents::accepted(asked["commandId"].as_str().unwrap());
            answer["instanceId"] = json!(*script.instance.lock().unwrap());
            script.end_after(&path);
            if let Some(code) = script.refusal {
                let members = answer.as_object_mut().unwrap();
                members.remove("admission");
                members.insert("ok".to_owned(), json!(false));
                let error = json!({ "code": code, "message": "in /home/somebody" });
                members.insert("error".to_owned(), error);
            }
            document(&answer)
        }
        "/v1/events" => {
            let events = script.events.lock().unwrap().take();
            match events {
                Some(events) => {
                    let told = futures_util::stream::iter(events).map(|event| Ok::<_, std::io::Error>(frame(&event)));
                    let told = told.chain(futures_util::stream::pending());
                    respond(200, "text/event-stream", axum::body::Body::from_stream(told))
                }
                None => std::future::pending().await,
            }
        }
        path => panic!("{path} is no path of an engine"),
    }
}

async fn server(engine: &Engine) -> Server {
    Server::of_engine(engine.client(), CancellationToken::new()).await
}

async fn sent(server: &Server, body: &str) -> (StatusCode, HeaderMap, Value) {
    let request = server.request(Method::POST, COMMAND);
    answer_of(
        request
            .header("content-type", "application/json")
            .header("origin", &server.origin)
            .body(body.to_owned()),
    )
    .await
}

#[tokio::test]
async fn each_command_of_a_page_becomes_the_one_of_the_engine() {
    for (asked, told) in [
        (json!({"command": "detect-all"}), json!({"command": "detect-all"})),
        (json!({"command": "run-all"}), json!({"command": "run-all-enabled"})),
        (
            json!({"command": "run-now", "sourceId": "codex.usage-limits"}),
            json!({"command": "run-source", "sourceId": "codex.usage-limits"}),
        ),
        (
            json!({"command": "set-enabled", "enabled": false, "sourceId": "claude.sessions"}),
            json!({"command": "set-source-enabled", "enabled": false, "sourceId": "claude.sessions"}),
        ),
    ] {
        let engine = Engine::start([Some(live(3)), Some(live(4))]).await;
        let (status, headers, body) = sent(&server(&engine).await, &asked.to_string()).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(headers["content-type"], "application/json;charset=utf-8");
        // What the engine is once it took the command.
        let expected = json!({"accepted": true, "ok": true, "snapshot": live(4)["sourceControl"]});
        assert_eq!(body, expected);
        assert_eq!(engine.commands(), [told]);
    }
}

#[tokio::test]
async fn a_request_that_is_no_command_never_reaches_the_engine() {
    let engine = Engine::start([Some(live(0))]).await;
    let server = server(&engine).await;
    let invalid = "Source control command is invalid.";
    for (body, message) in [
        ("", "Source control command body is required."),
        ("{", invalid),
        ("[]", invalid),
        ("{}", invalid),
        (r#"{"command":"publish"}"#, invalid),
        (r#"{"command":"run-all-enabled"}"#, invalid),
        (r#"{"command":"run-all","unexpected":true}"#, invalid),
        (r#"{"command":"run-now"}"#, invalid),
        (r#"{"command":"run-now","sourceId":"nobody.sessions"}"#, invalid),
        (
            r#"{"command":"set-enabled","enabled":"no","sourceId":"claude.sessions"}"#,
            invalid,
        ),
    ] {
        let (status, _, answer) = sent(&server, body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        let error = json!({"message": message, "reason": "invalid-command", "tag": "SourceControlCommandError"});
        assert_eq!(answer, json!({"error": error, "ok": false}), "{body}");
    }
    let post = || {
        let request = server.request(Method::POST, COMMAND);
        request.header("origin", &server.origin)
    };
    let json = |request: reqwest::RequestBuilder| request.header("content-type", "application/json");
    let command = r#"{"command":"detect-all"}"#;
    let long = format!("{COMMAND}?{}", "a".repeat(16 * 1024));
    for (request, status, tag, message) in [
        (
            json(post()).body(b"\"\xff\"".to_vec()),
            400,
            "SourceControlCommandError",
            "Source control command must be valid UTF-8 JSON.",
        ),
        (
            post().header("content-type", "text/plain").body(command),
            415,
            "SourceControlCommandError",
            "Source control commands require JSON.",
        ),
        (
            json(post()).body(" ".repeat(4097)),
            413,
            "RequestTooLarge",
            "The request exceeded its byte limit.",
        ),
        (
            json(server.request(Method::POST, &long).header("origin", &server.origin)).body(command),
            414,
            "RequestTooLarge",
            "The request URL exceeded its byte limit.",
        ),
        // Nothing says which page it comes from.
        (
            json(server.request(Method::POST, COMMAND)).body(command),
            403,
            "CsrfRejected",
            "The request origin could not be verified.",
        ),
        (
            server.request(Method::GET, COMMAND),
            405,
            "MethodNotAllowed",
            "This operation requires POST.",
        ),
        (
            server.request(Method::POST, EVENTS),
            405,
            "MethodNotAllowed",
            "This operation requires GET.",
        ),
    ] {
        let (answered, headers, body) = answer_of(request).await;
        assert_eq!(answered.as_u16(), status, "{body}");
        assert_eq!(body["error"]["tag"], tag);
        assert_eq!(body["error"]["message"], message);
        assert_eq!(body["ok"], false);
        assert_eq!(
            headers.contains_key("cache-control"),
            tag != "SourceControlCommandError"
        );
        assert_eq!(headers.contains_key("allow"), status == 405);
    }
    let foreign = json(server.request(Method::POST, COMMAND)).header("origin", "http://elsewhere.example");
    assert_eq!(answer_of(foreign.body(command)).await.0, StatusCode::FORBIDDEN);
    assert!(engine.commands().is_empty());
}

#[tokio::test]
async fn a_command_that_did_not_go_through_says_why_in_fixed_words() {
    let unavailable = "The usage engine is unavailable.";
    let incompatible = "The usage engine is incompatible with this web application.";
    let busy = "The usage engine is busy.";
    let other = |member, value| vec![Some(with(live(0), member, value))];
    // How many commands reach the engine in each case.
    for (statuses, refusal, commands, status, reason, message) in [
        (vec![None], None, 0, 503, "transport-failed", unavailable),
        (vec![Some(degraded())], None, 0, 503, "engine-unavailable", unavailable),
        (
            other("storeSchemaVersion", json!(6)),
            None,
            0,
            409,
            "protocol-mismatch",
            incompatible,
        ),
        (
            other("protocolVersion", json!(4)),
            None,
            0,
            409,
            "protocol-mismatch",
            incompatible,
        ),
        (vec![Some(live(0))], Some("engine-busy"), 1, 409, "engine-busy", busy),
        // The engine failed in between.
        (
            vec![Some(live(0)), Some(degraded())],
            None,
            1,
            503,
            "engine-unavailable",
            unavailable,
        ),
    ] {
        let engine = Engine::telling(statuses, None, refusal).await;
        let (answered, _, body) = sent(&server(&engine).await, r#"{"command":"run-all"}"#).await;
        assert_eq!(answered.as_u16(), status, "{body}");
        let error = json!({"message": message, "reason": reason, "tag": "SourceControlCommandError"});
        assert_eq!(body, json!({"error": error, "ok": false}));
        assert_eq!(engine.commands().len(), commands);
    }
}

/// What the page would be told belongs to no engine that it knows.
#[tokio::test]
async fn a_command_is_not_done_when_another_engine_comes_in_between() {
    for last in ["/v1/status", "/v1/commands"] {
        let engine = Engine::start([Some(live(0)), Some(live_as(NEXT_INSTANCE, 0))]).await;
        *engine.script.ends_after.lock().unwrap() = Some(last);
        let (status, _, body) = sent(&server(&engine).await, r#"{"command":"run-all"}"#).await;
        assert_eq!(status, StatusCode::CONFLICT, "{last}: {body}");
        assert_eq!(body["error"]["reason"], "invalid-response", "{last}");
        assert_eq!(engine.commands().len(), 1);
    }
}

#[tokio::test]
async fn a_demo_has_no_engine() {
    let server = Server::of_demo().await;
    for (method, path) in [(Method::GET, EVENTS), (Method::POST, COMMAND), (Method::GET, COMMAND)] {
        let (status, headers, body) = answer_of(server.request(method, path)).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(headers["cache-control"], "no-store");
        assert_eq!(body, json!(""));
    }
}

/// The events of a stream, as `(event, id, data)`. Heartbeats and the delay are left out.
async fn told(stream: impl Stream<Item = Result<Bytes, std::convert::Infallible>>) -> Vec<Told> {
    let frames = timeout(LONGEST, stream.collect::<Vec<_>>()).await.unwrap();
    let frames = frames
        .into_iter()
        .map(|frame| String::from_utf8(frame.unwrap().to_vec()).unwrap());
    frames.filter_map(|frame| read(&frame)).collect()
}

type Told = (String, String, Value);

fn read(frame: &str) -> Option<Told> {
    assert!(frame.ends_with("\n\n"), "{frame}");
    let line = |name: &str| frame.lines().find_map(|line| line.strip_prefix(name));
    let data = serde_json::from_str(line("data: ")?).unwrap();
    Some((line("event: ")?.to_owned(), line("id: ")?.to_owned(), data))
}

fn snapshot(status: &Value) -> Told {
    let id = format!("{}:{}", status["instanceId"].as_str().unwrap(), status["generation"]);
    ("snapshot".to_owned(), id, status["sourceControl"].clone())
}

fn state(state: &str, id: &str) -> Told {
    ("control-state".to_owned(), id.to_owned(), json!({ "state": state }))
}

/// The page is told nothing on its own, so that a test sees only what it wrote down.
const QUIET: Pace = Pace {
    heartbeat: NEVER,
    probe: NEVER,
};
const PROBING: Pace = Pace {
    heartbeat: NEVER,
    probe: Duration::from_millis(100),
};

#[tokio::test]
async fn a_page_is_told_the_engine_and_then_what_changes() {
    let published = documents::published_event("event-3", 3);
    let events = vec![
        status_event("event-1", 1, &live(0)),
        status_event("event-2", 2, &live(1)),
        published.clone(),
        // The same state again, and one that is older.
        status_event("event-4", 4, &live(1)),
        status_event("event-5", 5, &live(0)),
        status_event("event-6", 6, &degraded_at(2)),
    ];
    let engine = Engine::telling([Some(live(0))], Some(events), None).await;
    let told = told(of(engine.client(), QUIET)).await;
    let live_id = format!("{INSTANCE}:control:0");
    assert_eq!(told[..2], [snapshot(&live(0)), state("live", &live_id)]);
    let published = &published["publication"];
    let report = told.iter().find(|(event, ..)| event == "report-published").unwrap();
    assert_eq!(report.2, *published);
    assert_eq!(
        report.1,
        format!("{INSTANCE}:report:{}", published["sourceControlGeneration"])
    );
    // The states before may be skipped, and the last one never is.
    let generations: Vec<u64> = told
        .iter()
        .filter(|(event, ..)| event == "snapshot")
        .map(|(.., data)| data["generation"].as_u64().unwrap())
        .collect();
    assert!(generations.is_sorted_by(|one, next| one < next), "{generations:?}");
    assert_eq!(generations.last(), Some(&2));
    let last = state("disconnected", &format!("{INSTANCE}:control:2"));
    assert_eq!(told.last(), Some(&last));
}

fn degraded_at(generation: u64) -> Value {
    let mut status = degraded();
    status["generation"] = json!(generation);
    status["sourceControl"]["generation"] = json!(generation);
    status
}

#[tokio::test]
async fn a_page_that_finds_no_engine_is_told_so_and_the_stream_ends() {
    let gone = Engine::start([None]).await;
    assert_eq!(
        told(of(gone.client(), QUIET)).await,
        [state("disconnected", "usage-engine:initial-status-failed")]
    );

    let other = with(live(7), "storeSchemaVersion", json!(6));
    let engine = Engine::start([Some(other.clone())]).await;
    let ending = state("protocol-mismatch", &format!("{INSTANCE}:control:7"));
    assert_eq!(told(of(engine.client(), QUIET)).await, [snapshot(&other), ending]);
}

/// The first answer is for the page, the second for the events, which then say nothing, and the others for the probes.
#[tokio::test]
async fn one_probe_without_an_engine_is_forgiven_and_two_in_a_row_are_not() {
    let events = status_event("event-1", 1, &live(1));
    // The third one was made before the event that the page has already.
    let statuses = [Some(0), Some(1), Some(0), None, Some(2), None, Some(3), None, None];
    let engine = Engine::telling(statuses.map(|status| status.map(live)), Some(vec![events]), None).await;
    assert_eq!(
        told(of(engine.client(), PROBING)).await,
        [
            snapshot(&live(0)),
            state("live", &format!("{INSTANCE}:control:0")),
            snapshot(&live(1)),
            snapshot(&live(2)),
            snapshot(&live(3)),
            state("disconnected", "usage-engine:control-error"),
        ]
    );
}

#[tokio::test]
async fn the_stream_lives_on_while_nothing_happens_and_ends_with_the_server_or_the_page() {
    let engine = Engine::start([Some(live(0))]).await;
    let often = Pace {
        heartbeat: Duration::from_millis(5),
        probe: NEVER,
    };
    let mut stream = Box::pin(of(engine.client(), often));
    let mut frames = Vec::new();
    while frames.len() < 6 {
        let frame = timeout(LONGEST, stream.next()).await.unwrap().unwrap().unwrap();
        frames.push(String::from_utf8(frame.to_vec()).unwrap());
    }
    assert_eq!(frames[0], "retry: 3000\n\n");
    assert_eq!(frames[4..], [": heartbeat\n\n", ": heartbeat\n\n"]);

    let engine = Engine::start([Some(live(0))]).await;
    let stopping = CancellationToken::new();
    let server = Server::of_engine(engine.client(), stopping.clone()).await;
    let response = server.request(Method::GET, EVENTS).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let headers = response.headers().clone();
    assert_eq!(headers["content-type"], "text/event-stream; charset=utf-8");
    assert_eq!(headers["cache-control"], "no-cache, no-store, must-revalidate");
    assert_eq!(headers["x-accel-buffering"], "no");
    assert!(!headers.contains_key("content-encoding"));
    let mut body = response.bytes_stream();
    let mut read = Vec::new();
    while !String::from_utf8_lossy(&read).contains(r#"{"state":"live"}"#) {
        read.extend(timeout(LONGEST, body.next()).await.unwrap().unwrap().unwrap());
    }
    stopping.cancel();
    let rest = timeout(LONGEST, body.collect::<Vec<_>>()).await.unwrap();
    assert!(rest.iter().all(Result::is_ok));
}
