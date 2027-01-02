//! A file of another machine that a page brings. `tests/golden/merge-upload.js` says how the TypeScript application
//! answers one.

use std::fs::Permissions;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::time::Duration;

use reqwest::RequestBuilder;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio::time::timeout;

use super::engine::{Engine, INBOX, SHORT, succeeded};
use super::{Method, Server, StatusCode, answer_of};

const UPLOAD: &str = "/api/manual-merge/upload";
const MAX_BYTES: usize = 64 * 1024 * 1024;
/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(20);

fn golden() -> Vec<Value> {
    serde_json::from_str(include_str!("../../tests/golden/merge-upload.json")).unwrap()
}

/// One of the requests of the golden file, by its name.
fn exchange(name: &str) -> Value {
    golden().into_iter().find(|exchange| exchange["name"] == name).unwrap()
}

fn body_of(exchange: &Value) -> Vec<u8> {
    let body = &exchange["body"];
    match body["bytes"].as_array() {
        Some(bytes) => bytes
            .iter()
            .map(|byte| byte.as_u64().unwrap().try_into().unwrap())
            .collect(),
        None => body.as_str().unwrap_or_default().into(),
    }
}

/// The request of the exchange, as a page of this server sends it.
fn sent(server: &Server, exchange: &Value) -> RequestBuilder {
    let method = Method::from_bytes(exchange["method"].as_str().unwrap().as_bytes()).unwrap();
    let path = format!("{UPLOAD}{}", exchange["query"].as_str().unwrap_or_default());
    let mut request = server.request(method, &path).body(body_of(exchange));
    for (name, value) in exchange["headers"].as_object().unwrap() {
        request = request.header(name, value.as_str().unwrap().replace("<own>", &server.origin));
    }
    request
}

fn waiting(directory: &Path) -> usize {
    std::fs::read_dir(directory.join(INBOX)).unwrap().count()
}

#[tokio::test]
async fn a_file_is_answered_as_by_the_typescript_application() {
    for exchange in golden() {
        let name = &exchange["name"];
        let engine = Engine::of(&exchange);
        let (server, directory) = engine.server().await;
        let (status, headers, body) = answer_of(sent(&server, &exchange)).await;
        assert_eq!(
            (json!(status.as_u16()), &body),
            (exchange["status"].clone(), &exchange["answer"]),
            "{name}"
        );
        assert_eq!(headers["content-type"], "application/json;charset=utf-8", "{name}");
        let asked: Vec<_> = engine
            .asked()
            .into_iter()
            // One whose answer is none is taken back.
            .filter(|(method, ..)| method != Method::DELETE)
            .map(|(method, path, mut command)| {
                assert_eq!((method, path.as_str()), (Method::POST, "/v1/commands"), "{name}");
                command["input"]["handoffId"] = json!("00000000-0000-4000-8000-000000000001");
                command
            })
            .collect();
        let expected: Vec<_> = Some(exchange["command"].clone())
            .filter(|command| !command.is_null())
            .into_iter()
            .collect();
        assert_eq!(asked, expected, "{name}");
        let brought = if asked.is_empty() {
            vec![]
        } else {
            vec![body_of(&exchange)]
        };
        assert_eq!(*engine.files.borrow(), brought, "{name}");
        assert_eq!(waiting(directory.path()), 0, "{name}");
        assert_eq!(
            server.told.take(),
            [Value::Null; 0],
            "the log says nothing of a file: {name}"
        );
    }
}

#[tokio::test]
async fn a_file_is_brought_with_one_method() {
    let engine = Engine::ending(None);
    let (server, _directory) = engine.server().await;
    for method in [Method::GET, Method::PUT] {
        let request = server.request(method.clone(), UPLOAD).header("origin", &server.origin);
        let (status, headers, body) = answer_of(request).await;
        assert_eq!(
            (status, headers["allow"].as_bytes()),
            (StatusCode::METHOD_NOT_ALLOWED, &b"POST"[..])
        );
        assert_eq!(headers["content-type"], "application/octet-stream");
        assert_eq!(body, json!(format!("{method} method not allowed")));
    }
}

#[tokio::test]
async fn a_file_that_the_engine_left_is_taken_back() {
    for end in [
        succeeded(&json!({ "kind": "none" })),
        Some(json!({ "error": { "code": "command-failed", "message": "m" }, "state": "failed" })),
    ] {
        let engine = Engine {
            takes_files: false,
            ..Engine::ending(end)
        };
        let (server, directory) = engine.server().await;
        let (status, ..) = answer_of(sent(&server, &exchange("a file to look at"))).await;
        assert_ne!(status, StatusCode::OK);
        assert_eq!(engine.files.borrow().len(), 1);
        assert_eq!(waiting(directory.path()), 0);
    }
}

/// What the engine did is not told then: its file is still there, and the page has to know of that. The place is for the
/// server alone.
#[tokio::test]
async fn a_file_that_cannot_be_taken_back_is_told_without_its_place() {
    let engine = Engine {
        takes_files: false,
        ..Engine::of(&exchange("a file to look at"))
    };
    engine.is_silent.send_replace(true);
    let (server, directory) = engine.server().await;
    let inbox = directory.path().join(INBOX);
    let allow = |mode| std::fs::set_permissions(&inbox, Permissions::from_mode(mode)).unwrap();
    let asked = tokio::spawn(answer_of(sent(&server, &exchange("a file to look at"))));
    // The server hands the file over before it listens to the engine.
    let mut followed = engine.is_followed.subscribe();
    let is_handed_over = followed.wait_for(|is_followed| *is_followed);
    assert!(*timeout(LONGEST, is_handed_over).await.unwrap().unwrap());
    allow(0o500);
    engine.is_silent.send_replace(false);
    let answer = timeout(LONGEST, asked).await;
    allow(0o700);
    let (status, _, body) = answer.unwrap().unwrap();
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    let error = json!({
        "message": "The merge upload could not be cleaned up safely.",
        "tag": "HandoffCleanupFailed",
    });
    assert_eq!(body, json!({ "error": error, "ok": false }));
    assert_eq!(waiting(directory.path()), 1);
}

#[tokio::test]
async fn an_engine_without_an_inbox_gets_no_file() {
    let file = exchange("a file to look at");
    let engine = Engine::of(&file);
    let (server, directory) = engine.server().await;
    std::fs::remove_dir(directory.path().join(INBOX)).unwrap();
    let (status, _, body) = answer_of(sent(&server, &file)).await;
    assert_eq!(
        (status, body),
        (
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": {
                "message": "The usage engine inbox is unavailable.",
                "tag": "EngineInboxUnavailable",
            }, "ok": false })
        )
    );
    assert!(engine.asked().is_empty());
}

#[tokio::test]
async fn a_file_that_nobody_waits_for_is_taken_back_with_its_command() {
    // An import that has begun is finished, and its file goes all the same.
    for disposition in ["cancelled", "finishing"] {
        let engine = Engine {
            takes_files: false,
            disposition,
            ..Engine::ending(None)
        };
        nobody_waits_for_a_file_of(&engine).await;
    }
}

async fn nobody_waits_for_a_file_of(engine: &Engine) {
    let (server, directory) = engine.server().await;
    let page = tokio::spawn(sent(&server, &exchange("a file to take in")).send());
    let known = async |command: &watch::Sender<Option<String>>| {
        let mut command = command.subscribe();
        let known = timeout(LONGEST, command.wait_for(Option::is_some)).await;
        known.unwrap().unwrap().clone()
    };
    let under_way = known(&engine.under_way).await;
    page.abort();
    assert_eq!(known(&engine.taken_back).await, under_way);
    let gone = async {
        while waiting(directory.path()) > 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(LONGEST, gone).await.unwrap();
}

#[tokio::test]
async fn an_engine_may_be_busy_for_longer_than_a_connection_may_be_idle() {
    let file = exchange("a file to take in");
    let engine = Engine {
        busy: SHORT * 4,
        ..Engine::of(&file)
    };
    let (server, _directory) = engine.server().await;
    let (status, _, body) = answer_of(sent(&server, &file)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

#[tokio::test]
async fn a_file_past_the_limit_is_refused_with_or_without_its_length() {
    let file = exchange("a file to look at");
    let engine = Engine::of(&file);
    let (server, _directory) = engine.server().await;
    let too_large = json!({
        "error": { "message": "The request exceeded its byte limit.", "tag": "RequestTooLarge" },
        "ok": false,
    });
    let address = server.origin.trim_start_matches("http://");
    let mut connection = TcpStream::connect(address).await.unwrap();
    let head = format!(
        "POST {UPLOAD} HTTP/1.1\r\nhost: {address}\r\norigin: {}\r\ncontent-type: application/json\r\n\
         x-ai-usage-merge-action: preview\r\nconnection: close\r\ncontent-length: {}\r\n\r\n",
        server.origin,
        MAX_BYTES + 1
    );
    connection.write_all(head.as_bytes()).await.unwrap();
    let mut answer = String::new();
    timeout(LONGEST, connection.read_to_string(&mut answer))
        .await
        .unwrap()
        .unwrap();
    assert!(answer.starts_with("HTTP/1.1 413 "), "{answer}");
    assert!(answer.ends_with(&too_large.to_string()), "{answer}");

    let whole = "a".repeat(MAX_BYTES);
    let (status, ..) = answer_of(sent(&server, &file).body(whole.clone())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(engine.files.borrow()[0].len(), MAX_BYTES);
    let parts = futures_util::stream::iter([Ok::<_, std::io::Error>(whole), Ok("a".to_owned())]);
    let request = sent(&server, &file).body(reqwest::Body::wrap_stream(parts));
    let (status, _, body) = answer_of(request).await;
    assert_eq!((status, body), (StatusCode::PAYLOAD_TOO_LARGE, too_large));
    assert_eq!(engine.asked().len(), 1);
}
