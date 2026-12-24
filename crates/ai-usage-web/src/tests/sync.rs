//! The machines and the name of this one. `tests/golden/machine-fleet.js` says how the TypeScript application answered
//! about them.

use std::convert::Infallible;
use std::time::Duration;

use ai_usage_control::client::Client;
use ai_usage_control::identity::InstanceId;
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::{Method, StatusCode};
use axum::response::Response;
use futures_util::{StreamExt as _, stream};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use super::{Server, Store, answer_of, code_of};
use crate::announcements::tests::reader;
use crate::source_control::tests::documents::{
    INSTANCE, QUICK, accepted, completed_event, frame, private_directory, respond, status_at, status_event, target,
    write_private,
};

const FLEET: &str = "/api/v1/sync/fleet";
const LABEL: &str = "/api/v1/sync/setMachineLabel";
/// How long a server of these tests keeps a connection that is idle.
const SHORT: Duration = Duration::from_millis(500);

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/machine-fleet.json")).unwrap()
}

/// A store with the machines that the TypeScript application wrote. It forgets the machine of each Session that is added,
/// until a writer names it.
fn store_of(golden: &Value, name: &str) -> Store {
    let store = Store::new(golden, name);
    let mut connection = Connection::open(store.path()).unwrap();
    let all = connection.transaction().unwrap();
    for row in golden["rows"].as_array().unwrap() {
        if row["store"] != name || row["table"] != "usage_rows" {
            continue;
        }
        let of = |column: &str| {
            let place = row["columns"]
                .as_array()
                .unwrap()
                .iter()
                .position(|name| name == column);
            &row["row"][place.unwrap()]
        };
        all.execute(
            "UPDATE usage_rows SET machine_label = ?, fleet_metadata_valid = ? WHERE row_key = ?",
            params![
                of("machine_label").as_str(),
                of("fleet_metadata_valid").as_i64(),
                of("row_key").as_str(),
            ],
        )
        .unwrap();
    }
    all.commit().unwrap();
    drop(connection);
    store
}

#[tokio::test]
async fn machines_are_those_of_the_typescript_application() {
    let golden = golden();
    for exchange in golden["exchanges"].as_array().unwrap() {
        let server = match exchange["store"].as_str() {
            None => Server::start("/no-store.sqlite".into(), reader("http://127.0.0.1:1/", || 0)).await,
            Some(name) => {
                let store = store_of(&golden, name);
                let changes = golden["changes"].as_array().unwrap();
                let change = changes.iter().find(|change| change["name"] == exchange["change"]);
                Server::of(match change {
                    Some(change) => store.change(change["statement"].as_str().unwrap()),
                    None => store,
                })
                .await
            }
        };
        let (status, _, body) = answer_of(server.post(FLEET, "{}")).await;
        let name = format!("{} with {}", exchange["store"], exchange["change"]);
        assert_eq!(
            (json!(status.as_u16()), &body),
            (exchange["status"].clone(), &exchange["answer"]),
            "{name}"
        );
    }
}

/// An engine that follows a script for each command that it is sent.
#[derive(Clone)]
struct Engine {
    status: Value,
    /// How long it is at something else before it takes a command.
    busy: Duration,
    refusal: Option<&'static str>,
    /// What the event says of the end of the command. A command without one stays under way.
    end: Option<Value>,
    ended: watch::Sender<Option<Value>>,
    /// The method and the path of each request that is none of a status or of events, with its command.
    asked: watch::Sender<Vec<(Method, String, Value)>>,
    /// The command that is under way, and the one that was taken back.
    under_way: watch::Sender<Option<String>>,
    taken_back: watch::Sender<Option<String>>,
}

impl Engine {
    fn ending(end: Option<Value>) -> Self {
        let mut status = status_at(INSTANCE, 0);
        status["storeSchemaVersion"] = json!(5);
        Self {
            status,
            busy: Duration::ZERO,
            refusal: None,
            end,
            ended: watch::Sender::default(),
            asked: watch::Sender::default(),
            under_way: watch::Sender::default(),
            taken_back: watch::Sender::default(),
        }
    }

    fn with_status(mut self, member: &str, value: Value) -> Self {
        self.status[member] = value;
        self
    }

    /// A server of pages beside this engine.
    async fn server(&self) -> (Server, TempDir) {
        let directory = private_directory();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let rendezvous = Rendezvous {
            instance_id: InstanceId::parse(INSTANCE).unwrap(),
            port: listener.local_addr().unwrap().port(),
            target: target(),
            token: Token::random(),
        };
        let file = directory.path().join("rendezvous.json");
        write_private(&file, &rendezvous.document());
        let router = Router::new().fallback(play).with_state(self.clone());
        tokio::spawn(axum::serve(listener, router).into_future());
        let client = Client::new(&file, target()).unwrap().with_timing(QUICK);
        let server = Server::of_engine_for(SHORT, client, CancellationToken::new()).await;
        (server, directory)
    }

    fn asked(&self) -> Vec<(Method, String, Value)> {
        self.asked.borrow().clone()
    }
}

async fn play(State(engine): State<Engine>, request: Request) -> Response {
    let document = |document: &Value| respond(200, "application/json", document.to_string());
    let (method, path) = (request.method().clone(), request.uri().path().to_owned());
    let body = to_bytes(request.into_body(), usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap_or_default();
    match path.as_str() {
        "/v1/status" => return document(&engine.status),
        "/v1/events" => {
            let mut ended = engine.ended.subscribe();
            let end = async move { ended.wait_for(Option::is_some).await.unwrap().clone().unwrap() };
            let told = stream::iter([status_event("status:0", 0, &engine.status)])
                .chain(stream::once(end))
                .chain(stream::pending())
                .map(|event| Ok::<_, Infallible>(Bytes::from(frame(&event))));
            return respond(200, "text/event-stream", Body::from_stream(told));
        }
        _ => {}
    }
    let command = body["command"].clone();
    engine
        .asked
        .send_modify(|asked| asked.push((method.clone(), path.clone(), command)));
    if method == Method::DELETE {
        let command_id = path.trim_start_matches("/v1/commands/").to_owned();
        let mut answer = accepted(&command_id);
        let members = answer.as_object_mut().unwrap();
        members.retain(|name, _| ["commandId", "instanceId", "protocolVersion"].contains(&name.as_str()));
        members.insert("disposition".to_owned(), json!("cancelled"));
        engine.taken_back.send_replace(Some(command_id));
        return document(&answer);
    }
    let command_id = body["commandId"].as_str().unwrap();
    engine.under_way.send_replace(Some(command_id.to_owned()));
    sleep(engine.busy).await;
    let mut answer = accepted(command_id);
    if let Some(code) = engine.refusal {
        let members = answer.as_object_mut().unwrap();
        members.remove("admission");
        members.insert("ok".to_owned(), json!(false));
        let error = json!({ "code": code, "message": "in /home/somebody" });
        members.insert("error".to_owned(), error);
    }
    if let Some(end) = &engine.end {
        let mut event = completed_event("set-machine-label", command_id, 1);
        let completion = event["completion"].as_object_mut().unwrap();
        completion.remove("output");
        completion.extend(end.as_object().unwrap().clone());
        engine.ended.send_replace(Some(event));
    }
    document(&answer)
}

fn succeeded(output: &Value) -> Option<Value> {
    Some(json!({ "output": output, "state": "succeeded" }))
}

fn named(id: &str, label: &str) -> Option<Value> {
    succeeded(&json!({ "kind": "machine", "machine": { "id": id, "label": label } }))
}

/// As a page of this server sends it.
fn renaming(server: &Server, body: &Value) -> reqwest::RequestBuilder {
    server.post(LABEL, body.to_string()).header("origin", &server.origin)
}

#[tokio::test]
async fn a_machine_has_the_name_that_the_engine_tells() {
    let engine = Engine::ending(named("machine-one", "As the engine keeps it"));
    let (server, _directory) = engine.server().await;
    let (status, _, body) = answer_of(renaming(&server, &json!({ "label": "\u{feff}  Study desk\n" }))).await;
    assert_eq!(
        (status, body),
        (
            StatusCode::OK,
            json!({ "machine": { "id": "machine-one", "label": "As the engine keeps it" } })
        )
    );
    let command = json!({ "command": "set-machine-label", "label": "Study desk" });
    assert_eq!(engine.asked(), [(Method::POST, "/v1/commands".to_owned(), command)]);
}

#[tokio::test]
async fn a_name_that_the_engine_did_not_give_is_told_as_one() {
    let done = || named("machine-one", "Study desk");
    let failed = json!({ "error": { "code": "command-failed", "message": "in /home/somebody" }, "state": "failed" });
    for (engine, is_asked) in [
        (Engine::ending(Some(failed)), true),
        (Engine::ending(succeeded(&json!({ "kind": "none" }))), true),
        (Engine::ending(named("machine-one", &"a".repeat(513))), true),
        (
            Engine {
                refusal: Some("engine-busy"),
                ..Engine::ending(None)
            },
            true,
        ),
        (
            Engine::ending(done()).with_status("readiness", json!("stopping")),
            false,
        ),
        (
            Engine::ending(done()).with_status("storeSchemaVersion", json!(6)),
            false,
        ),
    ] {
        let (server, _directory) = engine.server().await;
        let (status, _, body) = answer_of(renaming(&server, &json!({ "label": "Study desk" }))).await;
        let refusal = json!({ "error": {
            "code": "EngineUnavailable",
            "message": "The machine could not be renamed.",
            "data": { "reason": "machine-label-unavailable" },
        } });
        assert_eq!(
            (status, body),
            (StatusCode::INTERNAL_SERVER_ERROR, refusal),
            "{}",
            engine.status
        );
        assert_eq!(!engine.asked().is_empty(), is_asked, "{}", engine.status);
    }
}

#[tokio::test]
async fn a_name_comes_from_an_engine_that_is_busy_for_longer_than_a_connection_may_be_idle() {
    let engine = Engine {
        busy: SHORT * 4,
        ..Engine::ending(named("machine-one", "Study desk"))
    };
    let (server, _directory) = engine.server().await;
    let (status, _, body) = answer_of(renaming(&server, &json!({ "label": "Study desk" }))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

#[tokio::test]
async fn a_name_that_nobody_waits_for_is_taken_back() {
    let engine = Engine::ending(None);
    let (server, _directory) = engine.server().await;
    let page = tokio::spawn(renaming(&server, &json!({ "label": "Study desk" })).send());
    let known = async |command: &watch::Sender<Option<String>>| {
        let mut command = command.subscribe();
        let known = timeout(Duration::from_secs(20), command.wait_for(Option::is_some)).await;
        known.unwrap().unwrap().clone()
    };
    let under_way = known(&engine.under_way).await;
    page.abort();
    assert_eq!(known(&engine.taken_back).await, under_way);
}

#[tokio::test]
async fn only_a_whole_rename_is_waited_for_on_a_connection_that_is_idle() {
    // Longer than it takes to see that a connection stays open, and shorter than any other limit of the server.
    const LATER: Duration = Duration::from_secs(3);
    let engine = Engine::ending(named("machine-one", "Study desk"));
    let (server, _directory) = engine.server().await;
    let address = server.origin.trim_start_matches("http://");
    let mut connection = TcpStream::connect(address).await.unwrap();
    let half = format!(
        "POST {LABEL} HTTP/1.1\r\nhost: {address}\r\norigin: {}\r\ncontent-type: application/json\r\n\
         content-length: 22\r\n\r\n{{\"label\":",
        server.origin
    );
    connection.write_all(half.as_bytes()).await.unwrap();
    let mut said = Vec::new();
    // The close of a connection with bytes left to read is a reset.
    let _closed = timeout(LATER, connection.read_to_end(&mut said))
        .await
        .expect("half a rename keeps it open");
    assert!(said.starts_with(b"HTTP/1.1 400 "));
    assert_eq!(engine.asked(), []);

    let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let feed = format!("http://{}/", silent.local_addr().unwrap());
    let server = Server::of_feed_for(SHORT, &feed).await;
    let late = timeout(LATER, server.post("/api/v1/quota/announcements", "{}").send()).await;
    assert!(late.expect("a question keeps it open").is_err());
}

#[tokio::test]
async fn a_request_that_names_no_machine_never_reaches_the_engine() {
    let engine = Engine::ending(named("machine-one", "Study desk"));
    let (server, _directory) = engine.server().await;
    let body = json!({ "label": "Study desk" });
    let without_origin = || server.post(LABEL, body.to_string());
    for (request, status, code) in [
        (server.request(Method::GET, LABEL), 405, "MethodNotAllowed"),
        (server.request(Method::DELETE, LABEL), 405, "MethodNotAllowed"),
        (
            server.request(Method::GET, "/api/v1/sync/setMachineLabels"),
            404,
            "NotFound",
        ),
        (
            server
                .request(Method::GET, LABEL)
                .header("sec-fetch-site", "cross-site"),
            403,
            "CrossOriginRequest",
        ),
        (without_origin(), 403, "CsrfRejected"),
        (without_origin().header("sec-fetch-site", "none"), 403, "CsrfRejected"),
        (
            without_origin().header("sec-fetch-site", "same-site"),
            403,
            "CrossOriginRequest",
        ),
        (
            without_origin().header("origin", "http://127.0.0.1:1"),
            403,
            "CrossOriginRequest",
        ),
        (renaming(&server, &json!({ "label": 7 })), 400, "BAD_REQUEST"),
        (renaming(&server, &json!({ "label": " " })), 400, "BAD_REQUEST"),
    ] {
        let (answered, headers, body) = answer_of(request).await;
        assert_eq!((answered.as_u16(), code_of(&body)), (status, code), "{body}");
        assert_eq!(
            headers.get("allow").is_some_and(|allowed| allowed == "POST"),
            status == 405
        );
    }
    assert_eq!(engine.asked(), []);
    let of_own_page = without_origin().header("sec-fetch-site", "same-origin");
    assert_eq!(answer_of(of_own_page).await.0, StatusCode::OK);
}
