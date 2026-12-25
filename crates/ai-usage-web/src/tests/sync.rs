//! The machines and the name of this one. `tests/golden/machine-fleet.js` says how the TypeScript application answered
//! about them.

use std::time::Duration;

use axum::http::{Method, StatusCode};
use jiff::Timestamp;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::time::timeout;

use super::engine::{Engine, SHORT, succeeded};
use super::{Server, Store, answer_of, code_of};
use crate::announcements::tests::reader;

const FLEET: &str = "/api/v1/sync/fleet";
const LABEL: &str = "/api/v1/sync/setMachineLabel";
const ANNOUNCEMENTS: &str = "/api/v1/quota/announcements";

/// What the TypeScript application says when the engine or the page of the announcements fails it.
fn failures() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/failures.json")).unwrap()
}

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
        server.told.assert(FLEET, exchange, &name);
    }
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
async fn a_name_that_the_engine_did_not_give_is_told_as_by_the_typescript_application() {
    for exchange in failures()["renames"].as_array().unwrap() {
        let engine = Engine::of(exchange);
        let (server, _directory) = engine.server().await;
        let (status, _, body) = answer_of(renaming(&server, &json!({ "label": "Study desk" }))).await;
        let name = exchange["name"].as_str().unwrap();
        assert_eq!(
            (json!(status.as_u16()), &body),
            (exchange["status"].clone(), &exchange["answer"]),
            "{name}"
        );
        server.told.assert(LABEL, exchange, name);
        let is_command = |(method, _, _): &(Method, String, Value)| method == Method::POST;
        let asked = engine.asked().into_iter().filter(is_command);
        let asked: Vec<Value> = asked.map(|(_, _, command)| command).collect();
        assert_eq!(json!(asked), exchange["commands"], "{name}");
    }
}

/// A name that is no name, of a machine that the engine did rename.
#[tokio::test]
async fn a_name_that_no_answer_can_tell_is_none() {
    let engine = Engine::ending(named("machine-one", &"a".repeat(513)));
    let (server, _directory) = engine.server().await;
    let (_, _, body) = answer_of(renaming(&server, &json!({ "label": "Study desk" }))).await;
    assert_eq!(code_of(&body), "EngineUnavailable");
}

#[tokio::test]
async fn a_page_of_announcements_that_is_of_no_use_is_told_as_by_the_typescript_application() {
    for exchange in failures()["pages"].as_array().unwrap() {
        let page = &exchange["page"];
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let feed = format!("http://{}/", listener.local_addr().unwrap());
        if page["isMissing"] == true {
            drop(listener);
        } else {
            tokio::spawn(serve_once(listener, page.clone()));
        }
        let server = Server::start("/no-store.sqlite".into(), reader(&feed, now)).await;
        let (status, _, body) = answer_of(server.post(ANNOUNCEMENTS, "{}")).await;
        let name = exchange["name"].as_str().unwrap();
        assert_eq!(
            (json!(status.as_u16()), &body),
            (exchange["status"].clone(), &exchange["answer"]),
            "{name}"
        );
        server.told.assert(ANNOUNCEMENTS, exchange, name);
    }
}

fn now() -> i64 {
    "2026-07-15T10:00:00Z".parse::<Timestamp>().unwrap().as_millisecond()
}

/// Answers one request as the page of `tests/golden/failures.js` does.
async fn serve_once(listener: TcpListener, page: Value) {
    let (mut connection, _) = listener.accept().await.unwrap();
    let mut request = Vec::new();
    while !request.ends_with(b"\r\n\r\n") {
        assert_ne!(connection.read_buf(&mut request).await.unwrap(), 0);
    }
    if page["isSilent"] == true {
        return std::future::pending().await;
    }
    let text = match page["repeated"].as_u64() {
        Some(count) => " ".repeat(count.try_into().unwrap()),
        None => page["text"].as_str().unwrap().to_owned(),
    };
    let location = page["location"]
        .as_str()
        .map(|location| format!("location: {location}\r\n"));
    let head = format!(
        "HTTP/1.1 {} OK\r\n{}content-length: {}\r\nconnection: close\r\n\r\n",
        page["status"].as_u64().unwrap_or(200),
        location.unwrap_or_default(),
        text.len() + usize::from(page["isCut"] == true),
    );
    connection.write_all(head.as_bytes()).await.unwrap();
    // Whoever has read enough leaves.
    drop(connection.write_all(text.as_bytes()).await);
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
    let late = timeout(LATER, server.post(ANNOUNCEMENTS, "{}").send()).await;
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
