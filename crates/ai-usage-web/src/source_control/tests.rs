//! The routes over real HTTP and the stream by itself, with an engine that answers what each test wrote down.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

use std::collections::VecDeque;
use std::convert::Infallible;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ai_usage_control::client::{Client, Timing};
use ai_usage_control::identity::InstanceId;
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use axum::Router;
use axum::body::{Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::Response;
use futures_util::stream::BoxStream;
use futures_util::{StreamExt as _, future, stream};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use super::events::of;
use super::following::Follower;
use super::{COMMAND, EVENTS};
use crate::tests::{Server, answer_of};

/// The documents of an engine, as the tests of its client have them.
#[path = "../../../ai-usage-control/tests/support/mod.rs"]
pub(crate) mod documents;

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

/// What an engine says when it is asked for its status.
#[derive(Clone)]
enum Answer {
    Status(Value),
    /// The same for as long as nobody follows the engine. What comes after it is then for the probes, however late the
    /// events are asked for.
    Unfollowed(Value),
    /// The connection breaks, as when there is no engine any more.
    Gone,
    /// The client waits for as long as it wants to.
    Nothing,
    /// The address of the engine is gone from then on.
    Leaving(Value),
    /// The next engine is there from then on, and this one still tells its events.
    Last(Value),
    /// The next engine is there already, and this one tells no more events. Its answer comes late.
    Overtaken(Value),
}

impl From<Option<Value>> for Answer {
    fn from(status: Option<Value>) -> Self {
        status.map_or(Self::Gone, Self::Status)
    }
}

/// What an engine says to one who follows it.
enum Events {
    /// These, then the ones that come late, and then nothing.
    Told(Vec<Value>, Vec<Value>),
    Refused(u16),
}

/// An engine that takes every command. Each question for its status gets the next answer of the script, and the last one
/// from then on. Each time it is followed, it tells the next events of the script.
struct Engine {
    script: Script,
    _directory: tempfile::TempDir,
}

#[derive(Clone)]
struct Script {
    statuses: Arc<Mutex<VecDeque<Answer>>>,
    events: Arc<Mutex<VecDeque<Events>>>,
    refusal: Option<&'static str>,
    /// Another engine is there once this one took a command.
    ends_after_command: Arc<Mutex<bool>>,
    instance: Arc<Mutex<&'static str>>,
    /// The end of the events of this instance.
    ended: Arc<Mutex<CancellationToken>>,
    /// Lets come what comes late.
    late: CancellationToken,
    /// How often the engine was followed, and by how many it is now.
    followed: watch::Sender<(usize, usize)>,
    /// How often it was asked for its status, and how many wait for it now.
    asking: watch::Sender<(usize, usize)>,
    port: u16,
    commands: Arc<Mutex<Vec<Value>>>,
    rendezvous: PathBuf,
}

impl Engine {
    async fn start(statuses: impl IntoIterator<Item = impl Into<Answer>>) -> Self {
        Self::telling(statuses, [], None).await
    }

    async fn telling(
        statuses: impl IntoIterator<Item = impl Into<Answer>>,
        events: impl IntoIterator<Item = Events>,
        refusal: Option<&'static str>,
    ) -> Self {
        let directory = documents::private_directory();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let script = Script {
            statuses: Arc::new(Mutex::new(statuses.into_iter().map(Into::into).collect())),
            events: Arc::new(Mutex::new(events.into_iter().collect())),
            refusal,
            ends_after_command: Arc::default(),
            instance: Arc::new(Mutex::new(INSTANCE)),
            ended: Arc::default(),
            late: CancellationToken::new(),
            followed: watch::Sender::default(),
            asking: watch::Sender::default(),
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
        self.client_that_waits(QUICK.request)
    }

    /// It waits for an answer for so long, and never gives up events by itself.
    fn client_that_waits(&self, request: Duration) -> Client {
        let client = Client::new(&self.script.rendezvous, documents::target()).unwrap();
        client.with_timing(Timing {
            request,
            event_idle: NEVER,
            ..QUICK
        })
    }

    /// Nobody asks this engine for its status beside the events.
    fn follower(&self) -> Arc<Follower> {
        Arc::new(Follower::new(self.client(), NEVER))
    }

    fn probed(&self) -> Arc<Follower> {
        Arc::new(Follower::new(self.client(), PROBE))
    }

    fn commands(&self) -> Vec<Value> {
        self.script.commands.lock().unwrap().clone()
    }

    /// Waits until it was followed so often, and is by so many.
    async fn is_followed(&self, times: usize, now: usize) {
        let mut followed = self.script.followed.subscribe();
        let is_so = followed.wait_for(|followed| *followed == (times, now));
        timeout(LONGEST, is_so).await.unwrap().unwrap();
    }
}

/// The connection breaks before there is an answer, as when the engine ends.
fn hang_up() -> Response {
    let broken = stream::iter([Err::<Bytes, _>(std::io::Error::other("the engine ended"))]);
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

    fn next_engine(&self) {
        *self.instance.lock().unwrap() = NEXT_INSTANCE;
        self.publish();
    }

    fn tell(&self, first: Vec<Value>, late: Vec<Value>) -> Response {
        let leaves = Leaves::once_there(&self.followed);
        let is_late = self.late.clone();
        let late =
            stream::once(async move { is_late.cancelled().await }).flat_map(move |()| stream::iter(late.clone()));
        let told = stream::iter(first).chain(late).chain(stream::pending());
        let ended = self.ended.lock().unwrap().clone();
        let told = told.take_until(ended.cancelled_owned()).map(move |event| {
            let _is_kept = &leaves;
            Ok::<_, std::io::Error>(frame(&event))
        });
        respond(200, "text/event-stream", axum::body::Body::from_stream(told))
    }
}

/// Goes with the connection of one who follows the engine, or who waits for its answer.
struct Leaves(watch::Sender<(usize, usize)>);

impl Leaves {
    fn once_there(counted: &watch::Sender<(usize, usize)>) -> Self {
        counted.send_modify(|(times, now)| {
            *times += 1;
            *now += 1;
        });
        Self(counted.clone())
    }
}

impl Drop for Leaves {
    fn drop(&mut self) {
        self.0.send_modify(|(_, now)| *now -= 1);
    }
}

async fn play(State(script): State<Script>, request: Request) -> Response {
    let document = |document: &Value| respond(200, "application/json", document.to_string());
    let path = request.uri().path().to_owned();
    match path.as_str() {
        "/v1/status" => {
            let _leaves = Leaves::once_there(&script.asking);
            let answer = {
                let mut statuses = script.statuses.lock().unwrap();
                let is_followed = script.followed.borrow().0 > 0;
                if is_followed && matches!(statuses[0], Answer::Unfollowed(_)) {
                    statuses.pop_front();
                }
                if statuses.len() > 1 && !matches!(statuses[0], Answer::Unfollowed(_)) {
                    statuses.pop_front().unwrap()
                } else {
                    statuses[0].clone()
                }
            };
            match answer {
                Answer::Status(status) | Answer::Unfollowed(status) => document(&status),
                Answer::Gone => hang_up(),
                Answer::Nothing => future::pending().await,
                Answer::Leaving(status) => {
                    std::fs::remove_file(&script.rendezvous).unwrap();
                    document(&status)
                }
                Answer::Last(status) => {
                    script.next_engine();
                    document(&status)
                }
                Answer::Overtaken(status) => {
                    script.next_engine();
                    std::mem::take(&mut *script.ended.lock().unwrap()).cancel();
                    script.late.cancelled().await;
                    document(&status)
                }
            }
        }
        "/v1/commands" => {
            let body = to_bytes(request.into_body(), usize::MAX).await.unwrap();
            let asked: Value = serde_json::from_slice(&body).unwrap();
            script.commands.lock().unwrap().push(asked["command"].clone());
            let mut answer = documents::accepted(asked["commandId"].as_str().unwrap());
            answer["instanceId"] = json!(*script.instance.lock().unwrap());
            if *script.ends_after_command.lock().unwrap() {
                script.next_engine();
            }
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
            let events = script.events.lock().unwrap().pop_front();
            match events {
                Some(Events::Told(first, late)) => script.tell(first, late),
                Some(Events::Refused(status)) => respond(status, "text/plain", ""),
                None => future::pending().await,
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
        // A text may begin with the mark of its byte order.
        for asked in [asked.to_string(), format!("\u{feff}{asked}")] {
            let engine = Engine::start([Some(live(3)), Some(live(4))]).await;
            let (status, headers, body) = sent(&server(&engine).await, &asked).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(headers["content-type"], "application/json;charset=utf-8");
            // What the engine is once it took the command.
            let expected = json!({"accepted": true, "ok": true, "snapshot": live(4)["sourceControl"]});
            assert_eq!(body, expected);
            assert_eq!(engine.commands(), std::slice::from_ref(&told));
        }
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
            json(server.request(Method::POST, COMMAND))
                .header("origin", "http://elsewhere.example")
                .body(command),
            403,
            "CrossOriginRequest",
            "Requests are only accepted from this application.",
        ),
    ] {
        let (answered, headers, body) = answer_of(request).await;
        assert_eq!(answered.as_u16(), status, "{body}");
        assert_eq!(body["error"]["tag"], tag);
        assert_eq!(body["error"]["message"], message);
        assert_eq!(body["ok"], false);
        assert_eq!(
            headers.contains_key("cache-control"),
            !["CrossOriginRequest", "SourceControlCommandError"].contains(&tag)
        );
    }
    for (method, path, allowed) in [(Method::GET, COMMAND, "POST"), (Method::POST, EVENTS, "GET, HEAD")] {
        let (status, headers, body) = answer_of(server.request(method.clone(), path)).await;
        assert_eq!(
            (status, &headers["allow"]),
            (StatusCode::METHOD_NOT_ALLOWED, &allowed.parse().unwrap())
        );
        assert_eq!(body, json!(format!("{method} method not allowed")));
    }
    let refused = server.request(Method::HEAD, EVENTS).send().await.unwrap();
    assert_eq!(refused.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(refused.headers()["allow"], "GET");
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
        let engine = Engine::telling(statuses, [], refusal).await;
        let (answered, _, body) = sent(&server(&engine).await, r#"{"command":"run-all"}"#).await;
        assert_eq!(answered.as_u16(), status, "{body}");
        let error = json!({"message": message, "reason": reason, "tag": "SourceControlCommandError"});
        assert_eq!(body, json!({"error": error, "ok": false}));
        assert_eq!(engine.commands().len(), commands);
    }
}

#[tokio::test]
async fn a_command_to_an_engine_that_says_nothing_can_be_tried_again() {
    let engine = Engine::start([Answer::Nothing]).await;
    let server = Server::of_engine(engine.client_that_waits(PROBE), CancellationToken::new()).await;
    let (status, _, body) = sent(&server, r#"{"command":"run-all"}"#).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["error"]["reason"], "timeout");
    assert_eq!(body["error"]["message"], "The usage engine did not respond in time.");
}

/// What the page would be told belongs to no engine that it knows.
#[tokio::test]
async fn a_command_is_not_done_when_another_engine_comes_in_between() {
    let next = || Answer::Status(live_as(NEXT_INSTANCE, 0));
    for (first, ends_after_command) in [(Answer::Last(live(0)), false), (Answer::Status(live(0)), true)] {
        let engine = Engine::start([first, next()]).await;
        *engine.script.ends_after_command.lock().unwrap() = ends_after_command;
        let (status, _, body) = sent(&server(&engine).await, r#"{"command":"run-all"}"#).await;
        assert_eq!(status, StatusCode::CONFLICT, "{ends_after_command}: {body}");
        assert_eq!(body["error"]["reason"], "invalid-response", "{ends_after_command}");
        assert_eq!(engine.commands().len(), 1);
    }
}

/// The server asks how the engine is before it sends a command. One whose page left by then is for nobody.
#[tokio::test]
async fn a_command_whose_page_left_before_it_was_sent_is_not_sent() {
    let engine = Engine::start([Answer::Nothing, Answer::Status(live(0))]).await;
    let server = Server::of_engine(engine.client_that_waits(NEVER), CancellationToken::new()).await;
    let asked = server
        .request(Method::POST, COMMAND)
        .header("content-type", "application/json")
        .header("origin", &server.origin)
        .body(r#"{"command":"run-all"}"#);
    let page = tokio::spawn(asked.send());
    let mut asking = engine.script.asking.subscribe();
    timeout(LONGEST, asking.wait_for(|asking| *asking == (1, 1)))
        .await
        .unwrap()
        .unwrap();
    page.abort();
    timeout(LONGEST, asking.wait_for(|asking| *asking == (1, 0)))
        .await
        .unwrap()
        .unwrap();
    let (status, ..) = sent(&server, r#"{"command":"detect-all"}"#).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(engine.commands(), [json!({"command": "detect-all"})]);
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

/// Often enough for a test to see some of them.
const PROBE: Duration = Duration::from_millis(100);

type Told = (String, String, Value);

/// The frames of one page.
struct Page(BoxStream<'static, Result<Bytes, Infallible>>);

/// A page that is told no heartbeat, so that a test sees only what it wrote down.
fn page(follower: &Arc<Follower>) -> Page {
    Page(of(Arc::clone(follower), NEVER, CancellationToken::new()).boxed())
}

impl Page {
    async fn frame(&mut self) -> Option<String> {
        let frame = timeout(LONGEST, self.0.next()).await.unwrap()?.unwrap();
        Some(String::from_utf8(frame.to_vec()).unwrap())
    }

    /// The next event, as `(event, id, data)`.
    async fn next(&mut self) -> Option<Told> {
        loop {
            let frame = self.frame().await?;
            if frame != "retry: 3000\n\n" {
                return Some(read(&frame));
            }
        }
    }

    /// The events up to this one.
    async fn until(&mut self, last: &Told) -> Vec<Told> {
        let mut told = Vec::new();
        while told.last() != Some(last) {
            told.push(self.next().await.unwrap());
        }
        told
    }

    /// The events that are left, up to the end of the stream.
    async fn rest(mut self) -> Vec<Told> {
        let mut told = Vec::new();
        while let Some(event) = self.next().await {
            told.push(event);
        }
        told
    }
}

fn read(frame: &str) -> Told {
    assert!(frame.ends_with("\n\n"), "{frame}");
    let line = |name: &str| frame.lines().find_map(|line| line.strip_prefix(name)).unwrap();
    let data = serde_json::from_str(line("data: ")).unwrap();
    (line("event: ").to_owned(), line("id: ").to_owned(), data)
}

fn snapshot(status: &Value) -> Told {
    let id = format!("{}:{}", status["instanceId"].as_str().unwrap(), status["generation"]);
    ("snapshot".to_owned(), id, status["sourceControl"].clone())
}

fn report(event: &Value) -> Told {
    let publication = &event["publication"];
    let id = format!("{INSTANCE}:report:{}", publication["sourceControlGeneration"]);
    ("report-published".to_owned(), id, publication.clone())
}

fn state(state: &str, id: &str) -> Told {
    ("control-state".to_owned(), id.to_owned(), json!({ "state": state }))
}

/// The page may ask for commands.
fn commanded(status: &Value) -> Told {
    let instance = status["instanceId"].as_str().unwrap();
    state("live", &format!("{instance}:control:{}", status["generation"]))
}

fn degraded_at(generation: u64) -> Value {
    let mut status = degraded();
    status["generation"] = json!(generation);
    status["sourceControl"]["generation"] = json!(generation);
    status
}

/// A state in which this report is the last one that was published.
fn showing(mut status: Value, revision: &str) -> Value {
    let publication = &mut status["sourceControl"]["publication"];
    publication["revision"] = json!(revision);
    publication["lastPublishedAt"] = json!(documents::GENERATED_AT);
    let current = json!({ "publishedAt": documents::GENERATED_AT, "revision": revision });
    with(status, "currentPublication", current)
}

#[tokio::test]
async fn a_page_is_told_the_engine_and_then_what_changes() {
    let published = documents::published_event("event-3", 3);
    let mut again = published.clone();
    again["eventId"] = json!("event-6");
    again["sequence"] = json!(6);
    let first = vec![
        status_event("event-1", 1, &live(0)),
        status_event("event-2", 2, &live(1)),
        published.clone(),
        // The same state again, and one that is older.
        status_event("event-4", 4, &live(1)),
        status_event("event-5", 5, &degraded_at(0)),
    ];
    let late = vec![again, status_event("event-7", 7, &degraded_at(2))];
    let engine = Engine::telling([Some(live(0))], [Events::Told(first, late)], None).await;
    let mut page = page(&engine.follower());
    let mut told = page.until(&report(&published)).await;
    assert_eq!(told[..2], [snapshot(&live(0)), commanded(&live(0))]);
    engine.script.late.cancel();
    told.extend(page.rest().await);
    let reports = told.iter().filter(|(event, ..)| event == "report-published");
    assert_eq!(reports.count(), 1);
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

/// It knows this report from the first snapshot.
#[tokio::test]
async fn a_page_is_told_no_report_that_was_there_before_it() {
    let events = vec![
        status_event("event-1", 1, &showing(live(1), "revision-1")),
        documents::published_event("event-2", 1),
        status_event("event-3", 3, &degraded_at(2)),
    ];
    let engine = Engine::telling(
        [Some(showing(live(1), "revision-1"))],
        [Events::Told(events, Vec::new())],
        None,
    )
    .await;
    let told = page(&engine.follower()).rest().await;
    assert!(told.iter().all(|(event, ..)| event != "report-published"), "{told:?}");
    assert_eq!(
        told.last(),
        Some(&state("disconnected", &format!("{INSTANCE}:control:2")))
    );
}

/// The probe overtakes the events.
#[tokio::test]
async fn a_report_that_is_older_than_the_state_a_page_knows_is_not_told() {
    let first = showing(live(1), "revision-1");
    let probed = showing(live(3), "revision-3");
    let last = showing(degraded_at(4), "revision-3");
    let events = Events::Told(
        vec![status_event("event-1", 1, &first)],
        vec![
            documents::published_event("event-2", 2),
            status_event("event-3", 3, &last),
        ],
    );
    let statuses = [Answer::Unfollowed(first.clone()), Answer::Status(probed.clone())];
    let engine = Engine::telling(statuses, [events], None).await;
    let mut page = page(&engine.probed());
    assert_eq!(
        page.until(&snapshot(&probed)).await,
        [snapshot(&first), commanded(&first), snapshot(&probed)]
    );
    engine.script.late.cancel();
    let ending = state("disconnected", &format!("{INSTANCE}:control:4"));
    assert_eq!(page.rest().await, [snapshot(&last), ending]);
}

/// The engine is asked for its status, and another one takes its place before it answers.
#[tokio::test]
async fn a_late_answer_does_not_bring_an_engine_back() {
    let next = |generation| live_as(NEXT_INSTANCE, generation);
    let statuses = [
        Answer::Unfollowed(live(8)),
        Answer::Overtaken(live(9)),
        Answer::Status(next(1)),
        Answer::Status(next(1)),
        Answer::Status(next(2)),
    ];
    let events = [live(8), next(1)].map(|status| Events::Told(vec![status_event("event-1", 1, &status)], Vec::new()));
    let engine = Engine::telling(statuses, events, None).await;
    let mut page = page(&engine.probed());
    assert_eq!(
        page.until(&snapshot(&next(1))).await,
        [snapshot(&live(8)), commanded(&live(8)), snapshot(&next(1))]
    );
    engine.script.late.cancel();
    assert_eq!(page.next().await, Some(snapshot(&next(2))));
}

/// The probe is the first to find the next engine, while the one before still tells its events.
#[tokio::test]
async fn a_late_event_does_not_bring_an_engine_back() {
    let next = |generation| live_as(NEXT_INSTANCE, generation);
    let statuses = [
        Answer::Unfollowed(live(8)),
        Answer::Last(live(8)),
        Answer::Status(next(1)),
    ];
    let events = [
        Events::Told(
            vec![status_event("event-1", 1, &live(8))],
            vec![status_event("event-2", 2, &live(9))],
        ),
        Events::Told(
            vec![status_event("event-1", 1, &next(1))],
            vec![status_event("event-2", 2, &next(2))],
        ),
    ];
    let engine = Engine::telling(statuses, events, None).await;
    let mut page = page(&engine.probed());
    assert_eq!(
        page.until(&snapshot(&next(1))).await,
        [snapshot(&live(8)), commanded(&live(8)), snapshot(&next(1))]
    );
    engine.script.late.cancel();
    assert_eq!(page.next().await, Some(snapshot(&next(2))));
    // The one before was left, and the next one is followed.
    engine.is_followed(2, 1).await;
}

/// An engine lets 64 clients follow it.
#[tokio::test]
async fn all_pages_follow_the_engine_together_and_leave_it_with_the_last_one() {
    let mut change = json!({"event": "source-control", "eventId": "event-2", "instanceId": INSTANCE, "sequence": 2});
    change["snapshot"] = live(1)["sourceControl"].clone();
    let events = [
        Events::Told(vec![status_event("event-1", 1, &live(0))], vec![change]),
        Events::Told(vec![status_event("event-1", 1, &live(2))], Vec::new()),
    ];
    // One question for each page and one for the events, then the ones of the two pages that come later.
    let mut statuses = vec![Some(live(0)); 101];
    statuses.extend([Some(live(1)), Some(live(2))]);
    let engine = Engine::telling(statuses, events, None).await;
    let follower = engine.follower();
    let mut pages: Vec<_> = (0..100).map(|_| page(&follower)).collect();
    for page in &mut pages {
        assert_eq!(page.next().await, Some(snapshot(&live(0))));
        assert_eq!(page.next().await, Some(commanded(&live(0))));
    }
    engine.is_followed(1, 1).await;
    engine.script.late.cancel();
    for page in &mut pages {
        assert_eq!(page.next().await, Some(snapshot(&live(1))));
    }
    // One that comes later is told what the others know.
    let mut late = page(&follower);
    assert_eq!(late.next().await, Some(snapshot(&live(1))));
    assert_eq!(late.next().await, Some(commanded(&live(0))));

    drop(pages);
    engine.is_followed(1, 1).await;
    drop(late);
    engine.is_followed(1, 0).await;
    // The next one asks the engine anew.
    assert_eq!(page(&follower).next().await, Some(snapshot(&live(2))));
}

#[tokio::test]
async fn a_page_that_reads_nothing_leaves_the_engine_when_the_server_stops() {
    let events = Events::Told(vec![status_event("event-1", 1, &live(0))], Vec::new());
    let engine = Engine::telling([Some(live(0))], [events], None).await;
    let stopping = CancellationToken::new();
    let _unread = of(engine.follower(), NEVER, stopping.clone());
    engine.is_followed(1, 1).await;
    stopping.cancel();
    engine.is_followed(1, 0).await;
}

#[tokio::test]
async fn a_page_that_finds_no_engine_is_told_so_and_the_stream_ends() {
    let gone = Engine::start([None]).await;
    assert_eq!(
        page(&gone.follower()).rest().await,
        [state("disconnected", "usage-engine:initial-status-failed")]
    );

    let other = with(live(7), "storeSchemaVersion", json!(6));
    let engine = Engine::start([Some(other.clone())]).await;
    let ending = state("protocol-mismatch", &format!("{INSTANCE}:control:7"));
    assert_eq!(page(&engine.follower()).rest().await, [snapshot(&other), ending]);
}

/// The page beside it still waits for the engine to come back.
#[tokio::test]
async fn a_page_that_opens_after_a_crash_is_not_told_what_the_others_know() {
    let events = Events::Told(
        vec![status_event("event-1", 1, &live(0))],
        vec![status_event("event-2", 2, &live(1))],
    );
    let engine = Engine::telling([Some(live(0)), Some(live(0)), None], [events], None).await;
    let follower = engine.follower();
    let mut first = page(&follower);
    first.until(&commanded(&live(0))).await;
    engine.is_followed(1, 1).await;
    assert_eq!(
        page(&follower).rest().await,
        [state("disconnected", "usage-engine:initial-status-failed")]
    );
    engine.script.late.cancel();
    assert_eq!(first.next().await, Some(snapshot(&live(1))));
}

#[tokio::test]
async fn a_page_that_opens_after_an_ending_follows_the_engine_anew() {
    let events = [
        Events::Told(
            vec![status_event("event-1", 1, &live(0))],
            vec![status_event("event-2", 2, &degraded_at(1))],
        ),
        Events::Told(vec![status_event("event-1", 1, &live(2))], Vec::new()),
    ];
    let statuses = [Some(live(0)), Some(live(0)), Some(live(0)), Some(live(2))];
    let engine = Engine::telling(statuses, events, None).await;
    let follower = engine.follower();
    // It was not told the ending yet.
    let _unread = page(&follower);
    engine.is_followed(1, 1).await;
    let mut other = page(&follower);
    other.until(&commanded(&live(0))).await;
    engine.script.late.cancel();
    let ending = state("disconnected", &format!("{INSTANCE}:control:1"));
    assert_eq!(other.rest().await.last(), Some(&ending));

    let mut next = page(&follower);
    assert_eq!(next.next().await, Some(snapshot(&live(2))));
    assert_eq!(next.next().await, Some(commanded(&live(2))));
}

#[tokio::test]
async fn an_engine_that_speaks_another_protocol_by_now_is_told_as_such() {
    let engine = Engine::telling([Some(live(0))], [Events::Refused(426)], None).await;
    let ending = state("protocol-mismatch", "usage-engine:events-failed");
    let told = page(&engine.follower()).rest().await;
    assert_eq!(told.first(), Some(&snapshot(&live(0))));
    assert_eq!(told.last(), Some(&ending));
}

/// The events say nothing after the first one.
#[tokio::test]
async fn one_probe_without_an_engine_is_forgiven_and_two_in_a_row_are_not() {
    let events = Events::Told(vec![status_event("event-1", 1, &live(1))], Vec::new());
    // The first probe is answered with what was so before the event that the page has already.
    let probed = [Some(0), None, Some(2), None, Some(3), None, None];
    let probed = probed.map(|status| Answer::from(status.map(live)));
    let statuses = [Answer::Unfollowed(live(0))].into_iter().chain(probed);
    let engine = Engine::telling(statuses, [events], None).await;
    assert_eq!(
        page(&engine.probed()).rest().await,
        [
            snapshot(&live(0)),
            commanded(&live(0)),
            snapshot(&live(1)),
            snapshot(&live(2)),
            snapshot(&live(3)),
            state("disconnected", "usage-engine:control-error"),
        ]
    );
}

#[tokio::test]
async fn an_engine_without_an_address_is_none_and_one_that_says_nothing_is_not_forgiven() {
    let ending = state("disconnected", "usage-engine:control-error");
    let all = [snapshot(&live(0)), commanded(&live(0)), ending];

    let engine = Engine::start([Some(live(0)).into(), Some(live(0)).into(), Answer::Leaving(live(0))]).await;
    let begun = Instant::now();
    assert_eq!(page(&engine.probed()).rest().await, all);
    // The one that found the engine, and two that did not.
    assert!(begun.elapsed() >= 3 * PROBE);

    let events = Events::Told(vec![status_event("event-1", 1, &live(0))], Vec::new());
    let statuses = [
        Answer::Unfollowed(live(0)),
        Answer::Nothing,
        Some(live(2)).into(),
        Answer::Gone,
    ];
    let engine = Engine::telling(statuses, [events], None).await;
    let follower = Arc::new(Follower::new(engine.client_that_waits(Duration::from_secs(1)), PROBE));
    assert_eq!(page(&follower).rest().await, all);
}

#[tokio::test]
async fn the_stream_lives_on_while_nothing_happens_and_ends_with_the_server() {
    let engine = Engine::start([Some(live(0))]).await;
    let often = Duration::from_millis(5);
    let mut page = Page(of(engine.follower(), often, CancellationToken::new()).boxed());
    assert_eq!(page.frame().await.unwrap(), "retry: 3000\n\n");
    // One may come before the engine has answered.
    while !page.frame().await.unwrap().contains(r#"{"state":"live"}"#) {}
    for _ in 0..2 {
        assert_eq!(page.frame().await.unwrap(), ": heartbeat\n\n");
    }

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
