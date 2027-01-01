//! What the control server answers, over the wire: a client that behaves, and every one that does not.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "helpers of the tests below, and an answer nobody expects fails its test"
)]

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::sections::source_policies::SourcePolicies;
use ai_usage_control::output::Output;
use ai_usage_control::status::Readiness;
use ai_usage_platform::clock::Clock;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;

use super::*;
use crate::commands::Queue;
use crate::handed_files::tests::no_files;
use crate::publication::demand::Publications;
use crate::schedule::state::State as ScheduleState;

/// Longer than any answer takes, so that a server that says nothing fails its test.
const LONGEST: Duration = Duration::from_secs(20);

/// An engine that is ready and runs no command by itself.
struct Ready {
    board: Arc<Board>,
    commands: Arc<Commands>,
    token: Token,
}

impl Ready {
    fn new() -> Self {
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let instance_id = InstanceId::parse("engine-one").unwrap();
        let state = ScheduleState::new(
            instance_id.clone(),
            &SourcePolicies::default(),
            Publications::after_a_start(),
            clock.now(),
        );
        let board = Arc::new(Board::new(clock, state.snapshot(), 5));
        let commands = Arc::new(Commands::new(Arc::clone(&board), clock, no_files()));
        board.is_now(Readiness::Ready);
        Self {
            board,
            commands,
            token: Token::random(),
        }
    }

    fn control(&self) -> Control {
        let instance_id = InstanceId::parse("engine-one").unwrap();
        let (board, commands) = (Arc::clone(&self.board), Arc::clone(&self.commands));
        Control::new(self.token.clone(), instance_id, board, commands)
    }

    fn headers(&self, port: u16) -> Vec<(String, String)> {
        [
            ("host", format!("127.0.0.1:{port}")),
            (PROTOCOL_HEADER, ai_usage_control::PROTOCOL_VERSION.to_string()),
            ("authorization", format!("Bearer {}", document_of(&self.token))),
        ]
        .map(|(name, value)| (name.to_owned(), value))
        .to_vec()
    }
}

struct Served {
    board: Arc<Board>,
    commands: Arc<Commands>,
    ready: Ready,
    server: ControlServer,
}

impl Served {
    async fn new() -> Self {
        let ready = Ready::new();
        Self {
            board: Arc::clone(&ready.board),
            commands: Arc::clone(&ready.commands),
            server: ControlServer::start(0, ready.control()).await.unwrap(),
            ready,
        }
    }

    fn headers(&self) -> Vec<(String, String)> {
        self.ready.headers(self.server.port())
    }

    /// What one request gets, sent as it is and with nothing added.
    async fn send(&self, method: &str, path: &str, headers: &[(String, String)], body: &[u8]) -> Answer {
        let mut connection = self.open(method, path, headers, body).await;
        let mut read = Vec::new();
        tokio::time::timeout(LONGEST, connection.read_to_end(&mut read))
            .await
            .unwrap()
            .unwrap();
        Answer::of(&read)
    }

    async fn open(&self, method: &str, path: &str, headers: &[(String, String)], body: &[u8]) -> TcpStream {
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, self.server.port()))
            .await
            .unwrap();
        let head = head_of(method, path, headers);
        connection.write_all(head.as_bytes()).await.unwrap();
        connection.write_all(body).await.unwrap();
        connection
    }

    async fn ask(&self, method: &str, path: &str) -> Answer {
        self.send(method, path, &self.headers(), b"").await
    }

    async fn command(&self, body: &[u8]) -> Answer {
        let mut headers = self.headers();
        headers.push(("content-type".to_owned(), "application/json; charset=utf-8".to_owned()));
        headers.push(("content-length".to_owned(), body.len().to_string()));
        self.send("POST", COMMANDS, &headers, body).await
    }

    async fn follow(&self, last_seen: Option<&str>) -> Followed {
        let mut headers = self.headers();
        headers.push(("accept".to_owned(), "text/event-stream".to_owned()));
        if let Some(last_seen) = last_seen {
            headers.push(("last-event-id".to_owned(), last_seen.to_owned()));
        }
        Followed {
            connection: self.open("GET", "/v1/events", &headers, b"").await,
            read: String::new(),
        }
    }

    /// Runs the next command to its end.
    async fn complete_one(&self) {
        let turn = self.commands.next(Queue::Ordinary).await.unwrap();
        self.commands.finish(Queue::Ordinary, turn, Ok(Output::None), |_| ());
    }
}

fn head_of(method: &str, path: &str, headers: &[(String, String)]) -> String {
    let mut head = format!("{method} {path} HTTP/1.1\r\nconnection: close\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    head
}

/// The token as a client reads it from the rendezvous file.
fn document_of(token: &Token) -> String {
    let environment = ai_usage_config::paths::Environment {
        variable: &|_| None,
        system_home: Some("/nowhere".into()),
        working_directory: Some("/nowhere".into()),
    };
    let paths = ai_usage_config::paths::RuntimePaths::resolve(&environment, None).unwrap();
    let rendezvous = ai_usage_control::rendezvous::Rendezvous {
        instance_id: InstanceId::parse("engine-one").unwrap(),
        port: 1,
        target: ai_usage_control::identity::TargetId::of(&paths),
        token: token.clone(),
    };
    let document: Value = serde_json::from_str(&rendezvous.document()).unwrap();
    document["token"].as_str().unwrap().to_owned()
}

struct Answer {
    status: u16,
    head: String,
    body: String,
}

impl Answer {
    fn of(read: &[u8]) -> Self {
        let text = std::str::from_utf8(read).unwrap();
        let (head, body) = text
            .split_once("\r\n\r\n")
            .unwrap_or_else(|| panic!("{text:?} is no answer"));
        let status = head.split(' ').nth(1).unwrap().parse().unwrap();
        Self {
            status,
            head: head.to_ascii_lowercase(),
            body: body.to_owned(),
        }
    }

    fn json(&self) -> Value {
        assert!(
            self.head.contains("\r\ncontent-type: application/json"),
            "{}",
            self.head
        );
        assert!(self.head.contains("\r\ncache-control: no-store"), "{}", self.head);
        serde_json::from_str(&self.body).unwrap()
    }

    fn refusal(&self) -> (u16, String, String) {
        let answer = self.json();
        assert_eq!(answer["ok"], false);
        assert_eq!(answer["protocolVersion"], 5);
        assert_eq!(answer.get("instanceId"), None);
        let word = |name: &str| answer["error"][name].as_str().unwrap().to_owned();
        (self.status, word("code"), word("message"))
    }
}

struct Followed {
    connection: TcpStream,
    read: String,
}

impl Followed {
    /// Reads until `count` events came, and gives their identifiers and names.
    async fn events(&mut self, count: usize) -> Vec<(String, String)> {
        loop {
            let events: Vec<_> = self.read.split("\n\n").filter_map(told_in).collect();
            if events.len() >= count {
                return events;
            }
            assert!(self.read_more().await, "the stream ended after {events:?}");
        }
    }

    /// `false` once the stream has ended.
    async fn read_more(&mut self) -> bool {
        let mut chunk = vec![0; 16 * 1024];
        let read = tokio::time::timeout(LONGEST, self.connection.read(&mut chunk));
        let read = read.await.unwrap().unwrap();
        let text = chunk.get(..read).unwrap();
        self.read.push_str(std::str::from_utf8(text).unwrap());
        read > 0
    }
}

/// The identifier and the name of an event, if this is a whole one.
fn told_in(frame: &str) -> Option<(String, String)> {
    let (_, frame) = frame.split_once("id: ")?;
    let (id, data) = frame.split_once("\nevent: usage-engine\ndata: ")?;
    let data: Value = serde_json::from_str(data.trim_end()).ok()?;
    assert_eq!(data["eventId"], id);
    Some((id.to_owned(), data["event"].as_str()?.to_owned()))
}

fn run_source(command_id: &str) -> Vec<u8> {
    let command = json!({
        "command": { "command": "run-source", "sourceId": SourceId::ClaudeUsageLimits.as_str() },
        "commandId": command_id,
        "protocolVersion": 5,
    });
    command.to_string().into_bytes()
}

#[tokio::test]
async fn a_request_without_the_right_address_version_and_token_is_refused() {
    let served = Served::new().await;
    let port = served.server.port();
    let origin = (
        403,
        "authentication-failed",
        "Usage engine request origin is not permitted.",
    );
    let version = (426, "protocol-mismatch", "Usage engine protocol version mismatch.");
    let token = (401, "authentication-failed", "Usage engine authentication failed.");
    let localhost = format!("localhost:{port}");
    let short = served.headers().pop().map(|(_, value)| value).unwrap();
    let short = short.split_at(short.len() - 1).0.to_owned();
    for (name, value, expected) in [
        ("host", Some(localhost.as_str()), origin),
        ("host", Some("attacker.test"), origin),
        (PROTOCOL_HEADER, None, version),
        (PROTOCOL_HEADER, Some("4"), version),
        ("authorization", None, token),
        ("authorization", Some("Bearer "), token),
        ("authorization", Some("Basic abc"), token),
        ("authorization", Some(short.as_str()), token),
    ] {
        let mut headers = served.headers();
        headers.retain(|(known, _)| known != name);
        headers.extend(value.map(|value| (name.to_owned(), value.to_owned())));
        for (method, path) in [
            ("GET", "/v1/status"),
            ("GET", "/v1/events"),
            ("POST", COMMANDS),
            ("GET", "/x"),
        ] {
            let answer = served.send(method, path, &headers, b"").await;
            let expected = (expected.0, expected.1.to_owned(), expected.2.to_owned());
            assert_eq!(answer.refusal(), expected, "{name}: {value:?}, {method} {path}");
        }
    }
    // A client of a proxy names the whole address.
    for (place, host, expected) in [
        ("http://127.0.0.1", "127.0.0.1", 200),
        ("https://127.0.0.1", "127.0.0.1", 403),
        ("ftp://127.0.0.1", "127.0.0.1", 403),
        ("http://127.0.0.1", "attacker.test", 403),
        ("http://attacker.test", "127.0.0.1", 403),
        ("http://127.0.0.1:1", "127.0.0.1", 403),
    ] {
        let mut headers = served.headers();
        headers.retain(|(name, _)| name != "host");
        headers.push(("host".to_owned(), format!("{host}:{port}")));
        let port = if place.ends_with(":1") {
            String::new()
        } else {
            format!(":{port}")
        };
        let target = format!("{place}{port}/v1/status");
        let answer = served.send("GET", &target, &headers, b"").await;
        assert_eq!(answer.status, expected, "{target}, {host}");
    }
    // Two of them are as good as none.
    for (name, expected) in [(PROTOCOL_HEADER, 426), ("authorization", 401)] {
        let mut headers = served.headers();
        let twice = headers.iter().find(|(known, _)| known == name).unwrap().clone();
        headers.push(twice);
        assert_eq!(served.send("GET", "/v1/status", &headers, b"").await.status, expected);
    }
}

#[tokio::test]
async fn a_path_or_a_method_that_is_not_there_gets_an_empty_answer() {
    let served = Served::new().await;
    for (method, path, expected) in [
        ("POST", "/v1/status", 405),
        ("GET", COMMANDS, 405),
        ("PUT", "/v1/commands/command-1", 405),
        ("GET", "/v1/events", 406),
        ("GET", "/", 404),
        ("GET", "/v1/status/", 404),
        ("DELETE", "/v1/commands/", 404),
        ("DELETE", "/v1/commands/a/b", 404),
    ] {
        let answer = served.ask(method, path).await;
        assert_eq!((answer.status, answer.body.as_str()), (expected, ""), "{method} {path}");
    }
}

#[tokio::test]
async fn a_command_that_cannot_be_read_is_refused() {
    let served = Served::new().await;
    let invalid = (400, "command-rejected", "Usage engine command is invalid.");
    let too_large = (413, "request-too-large", "Usage engine command exceeds its byte limit.");
    let padded = |length: usize| {
        let mut command = run_source("padded");
        command.resize(length, b' ');
        command
    };
    let other_version = String::from_utf8(run_source("command-1"))
        .unwrap()
        .replace(":5}", ":4}");
    for (name, body, expected) in [
        ("nothing", Vec::new(), invalid),
        ("no JSON", b"{".to_vec(), invalid),
        ("no UTF-8", vec![b'"', 0xff, b'"'], invalid),
        ("no command", b"{}".to_vec(), invalid),
        ("another version", other_version.into_bytes(), invalid),
        ("one byte too many", padded(bounds::COMMAND + 1), too_large),
        ("much too large", padded(900 * 1024), too_large),
    ] {
        let expected = (expected.0, expected.1.to_owned(), expected.2.to_owned());
        assert_eq!(served.command(&body).await.refusal(), expected, "{name}");
    }
    assert_eq!(served.command(&padded(bounds::COMMAND)).await.status, 200);

    // The length alone is enough: none of these bytes ever comes.
    let mut headers = served.headers();
    headers.push(("content-type".to_owned(), "application/json".to_owned()));
    headers.push(("content-length".to_owned(), (bounds::COMMAND + 1).to_string()));
    let mut connection = served.open("POST", COMMANDS, &headers, b"").await;
    let mut said = vec![0; 1024];
    let read = tokio::time::timeout(REQUEST / 2, connection.read(&mut said)).await;
    let read = read.unwrap().unwrap();
    assert!(said.get(..read).unwrap().starts_with(b"HTTP/1.1 413 "));

    let answer = served.send("POST", COMMANDS, &served.headers(), b"").await;
    let expected = "Usage engine commands require JSON.".to_owned();
    assert_eq!(answer.refusal(), (415, "command-rejected".to_owned(), expected));
}

#[tokio::test]
async fn a_command_runs_once_under_its_identifier() {
    let served = Served::new().await;
    let accepted = served.command(&run_source("command-1")).await;
    assert_eq!(accepted.status, 200);
    assert_eq!(accepted.json()["admission"], "accepted");
    let mut marked = "\u{feff}".as_bytes().to_vec();
    marked.extend(run_source("command-1"));
    assert_eq!(served.command(&marked).await.json()["admission"], "coalesced");

    let other = json!({ "command": { "command": "detect-all" }, "commandId": "command-1", "protocolVersion": 5 });
    let other = served.command(other.to_string().as_bytes()).await;
    assert_eq!(other.status, 200);
    assert_eq!(other.json()["error"]["code"], "command-rejected");
}

#[tokio::test]
async fn a_command_that_waits_can_be_cancelled() {
    let served = Served::new().await;
    served.command(&run_source("command-1")).await;
    let cancelled = served.ask("DELETE", "/v1/commands/command-1").await;
    assert_eq!(
        (cancelled.status, cancelled.json()["disposition"].as_str()),
        (200, Some("cancelled"))
    );
    let again = served.ask("DELETE", "/v1/commands/command-1").await;
    assert_eq!(again.json()["disposition"], "already-completed");
    // One that comes after its cancellation does not run.
    served.ask("DELETE", "/v1/commands/command-2").await;
    let late = served.command(&run_source("command-2")).await;
    assert_eq!(late.json()["error"]["code"], "aborted");

    let invalid = served.ask("DELETE", "/v1/commands/not%20an%20id").await;
    let message = "Usage engine cancellation is invalid.".to_owned();
    assert_eq!(invalid.refusal(), (400, "command-rejected".to_owned(), message));
    let mut headers = served.headers();
    headers.push(("content-length".to_owned(), "2".to_owned()));
    let with_a_body = served.send("DELETE", "/v1/commands/command-1", &headers, b"{}").await;
    let message = "Usage engine cancellation must not include a body.".to_owned();
    assert_eq!(with_a_body.refusal(), (400, "command-rejected".to_owned(), message));
}

#[tokio::test]
async fn a_client_that_comes_back_misses_no_event() {
    let served = Served::new().await;
    let mut first = served.follow(None).await;
    assert_eq!(first.events(1).await, [("snapshot:1".to_owned(), "status".to_owned())]);
    let lowercase = first.read.to_ascii_lowercase();
    for header in [
        "content-type: text/event-stream",
        "cache-control: no-cache, no-store",
        "x-accel-buffering: no",
    ] {
        assert!(lowercase.contains(header), "{lowercase}");
    }

    for id in ["command-1", "command-2"] {
        served.command(&run_source(id)).await;
        served.complete_one().await;
    }
    let completed = |sequence: u64| (format!("engine:{sequence}"), "command-completed".to_owned());
    let events = first.events(3).await;
    assert_eq!(events.get(1..), Some([completed(2), completed(3)].as_slice()));

    let opening = ("snapshot:3".to_owned(), "status".to_owned());
    for (last_seen, missed) in [
        (None, vec![completed(2), completed(3)]),
        (Some("engine:2"), vec![completed(3)]),
        (Some("snapshot:2"), vec![completed(3)]),
        (Some("engine:3"), vec![]),
        // Of another engine.
        (Some("engine:40"), vec![]),
        (Some("nonsense"), vec![]),
    ] {
        let mut follower = served.follow(last_seen).await;
        let expected: Vec<_> = std::iter::once(opening.clone()).chain(missed).collect();
        assert_eq!(follower.events(expected.len()).await, expected, "{last_seen:?}");
    }
}

#[tokio::test]
async fn no_more_clients_follow_than_there_is_room_for() {
    let served = Served::new().await;
    let mut followers = Vec::new();
    for _ in 0..FOLLOWERS {
        let mut follower = served.follow(None).await;
        follower.events(1).await;
        followers.push(follower);
    }
    let mut headers = served.headers();
    headers.push(("accept".to_owned(), "text/event-stream".to_owned()));
    let refused = served.send("GET", "/v1/events", &headers, b"").await;
    let message = "Usage engine event subscriber capacity is full.".to_owned();
    assert_eq!(refused.refusal(), (503, "engine-busy".to_owned(), message));

    // The place of one that left is free again.
    followers.pop();
    let deadline = tokio::time::Instant::now() + LONGEST;
    loop {
        let mut follower = served.follow(None).await;
        follower.read_more().await;
        if follower.read.starts_with("HTTP/1.1 200") {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "the place was not given back");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn an_engine_that_stops_ends_the_streams_and_refuses_what_comes() {
    let served = Served::new().await;
    let mut follower = served.follow(None).await;
    follower.events(1).await;
    served.commands.close();
    served.board.is_now(Readiness::Stopping);
    served.board.close();
    assert_eq!(follower.events(2).await.len(), 2);
    while follower.read_more().await {}

    let mut headers = served.headers();
    headers.push(("accept".to_owned(), "text/event-stream".to_owned()));
    let refused = served.send("GET", "/v1/events", &headers, b"").await;
    let message = "Usage engine is stopping.".to_owned();
    assert_eq!(refused.refusal(), (503, "engine-unavailable".to_owned(), message));
    let busy = served.command(&run_source("command-1")).await;
    assert_eq!(busy.json()["error"]["code"], "engine-busy");
    let port = served.server.port();
    served.server.stop().await.unwrap();
    // The port is free then, and another test can have been given it meanwhile.
    let deadline = tokio::time::Instant::now() + LONGEST;
    while TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.is_ok() {
        assert!(tokio::time::Instant::now() < deadline, "the engine still listens");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn a_client_that_reads_nothing_does_not_hold_the_end_up() {
    let served = Served::new().await;
    let idle = TcpStream::connect((Ipv4Addr::LOCALHOST, served.server.port()))
        .await
        .unwrap();
    let half = served
        .open("POST", COMMANDS, &[("host".to_owned(), "127".to_owned())], b"")
        .await;
    tokio::time::timeout(LONGEST, served.server.stop())
        .await
        .unwrap()
        .unwrap();
    drop((idle, half));
}

/// What a server says on one connection until it closes it, and when that was. The time is the one of the test.
async fn alone(ready: &Ready, sent: &[u8], reads: bool) -> (String, Duration) {
    let (mut client, server) = tokio::io::duplex(64 * 1024);
    let begun = tokio::time::Instant::now();
    let peer = Ipv4Addr::LOCALHOST.into();
    let answered = connections::answer_on(server, peer, Arc::new(ready.control()), CancellationToken::new());
    let answered = tokio::spawn(answered);
    client.write_all(sent).await.unwrap();
    let mut said = String::new();
    if reads {
        client.read_to_string(&mut said).await.unwrap();
    }
    answered.await.unwrap();
    (said, begun.elapsed())
}

#[tokio::test(start_paused = true)]
async fn a_client_that_asks_nothing_loses_its_connection() {
    let ready = Ready::new();
    for sent in ["", "GET /v1/status HTTP/1.1\r\nhost: 127"] {
        let (said, after) = alone(&ready, sent.as_bytes(), true).await;
        assert!(!said.contains("200 OK"), "{said}");
        assert!((9..=11).contains(&after.as_secs()), "{after:?}");
    }
    // One that asked, and may ask again, keeps it as long.
    let asked = head_of("GET", "/v1/status", &ready.headers(1)).replace("close", "keep-alive");
    let (said, after) = alone(&ready, asked.as_bytes(), true).await;
    assert!(said.starts_with("HTTP/1.1 200 OK"), "{said}");
    assert!((9..=11).contains(&after.as_secs()), "{after:?}");
}

#[tokio::test(start_paused = true)]
async fn a_follower_that_reads_nothing_loses_its_place() {
    let ready = Ready::new();
    let mut headers = ready.headers(1);
    headers.push(("accept".to_owned(), "text/event-stream".to_owned()));
    let asked = head_of("GET", "/v1/events", &headers);
    let board = Arc::clone(&ready.board);
    let telling = tokio::spawn(async move {
        loop {
            for readiness in [Readiness::Stopping, Readiness::Ready] {
                board.is_now(readiness);
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    });
    let ended = tokio::time::timeout(Duration::from_secs(120), alone(&ready, asked.as_bytes(), false)).await;
    telling.abort();
    assert!(ended.is_ok(), "the follower keeps its place");
}

#[tokio::test]
async fn one_connection_too_many_is_closed_and_the_others_go_on() {
    let served = Served::new().await;
    let connect = async || {
        TcpStream::connect((Ipv4Addr::LOCALHOST, served.server.port()))
            .await
            .unwrap()
    };
    let mut follower = served.follow(None).await;
    follower.events(1).await;
    let mut idle = Vec::new();
    for _ in 1..connections::CONNECTIONS {
        idle.push(connect().await);
    }
    let mut one_more = connect().await;
    let closed = tokio::time::timeout(LONGEST, one_more.read(&mut [0; 1])).await;
    assert!(matches!(closed, Ok(Ok(0) | Err(_))), "{closed:?}");

    served.board.is_now(Readiness::Stopping);
    follower.events(2).await;
    idle.pop();
    let deadline = tokio::time::Instant::now() + LONGEST;
    loop {
        let mut connection = connect().await;
        let head = head_of("GET", "/v1/status", &served.headers());
        let mut said = String::new();
        let sent = connection.write_all(head.as_bytes()).await;
        if sent.is_ok() && connection.read_to_string(&mut said).await.is_ok() && said.starts_with("HTTP/1.1 200") {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "the place was not given back");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}
