//! The Sessions of this machine as a file. `tests/golden/merge-file.js` says which files the TypeScript application gave.

use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;

use super::*;

const DOWNLOAD: &str = "/api/manual-merge/download";
const ONE_SESSION: &str = "one Session";
const MAX_BYTES: usize = 64 * 1024 * 1024;

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/merge-file.json")).unwrap()
}

/// As a page of the application asks for it.
fn asked(server: &Server) -> RequestBuilder {
    server.post(DOWNLOAD, "").header("sec-fetch-site", "same-origin")
}

#[tokio::test]
async fn a_file_is_that_of_the_typescript_application() {
    let golden = golden();
    for exchange in golden["exchanges"].as_array().unwrap() {
        let server = match exchange["store"].as_str() {
            None => Server::start("/no-store.sqlite".into(), reader("http://127.0.0.1:1/", || 0)).await,
            Some(name) => {
                let store = Store::new(&golden, name);
                let changes = golden["changes"].as_array().unwrap();
                let change = changes.iter().find(|change| change["name"] == exchange["change"]);
                Server::of(match change {
                    Some(change) => store.change(change["statement"].as_str().unwrap()),
                    None => store,
                })
                .await
            }
        };
        let response = asked(&server).send().await.unwrap();
        let name = format!("{} with {}", exchange["store"], exchange["change"]);
        assert_eq!(json!(response.status().as_u16()), exchange["status"], "{name}");
        for (header, value) in exchange["headers"].as_object().unwrap() {
            let given = response.headers().get(header).map(|value| value.to_str().unwrap());
            assert_eq!(given, value.as_str(), "{header} of {name}");
        }
        let (given, expected) = (response.text().await.unwrap(), exchange["text"].as_str().unwrap());
        for (line, (given, expected)) in given.lines().zip(expected.lines()).enumerate() {
            assert_eq!(given, expected, "line {line} of {name}");
        }
        assert_eq!(given, expected, "{name}");
    }
}

#[tokio::test]
async fn only_a_page_of_this_server_is_given_a_file() {
    let server = Server::of(Store::new(&golden(), ONE_SESSION)).await;
    let own = ("sec-fetch-site", "same-origin");
    for (request, status, tag) in [
        (server.post(DOWNLOAD, ""), 403, "CsrfRejected"),
        // A page of another site can send this without asking first.
        (
            server.request(Method::POST, DOWNLOAD).header(own.0, own.1),
            403,
            "CsrfRejected",
        ),
        (
            asked(&server).header("origin", "http://127.0.0.1:1"),
            403,
            "CrossOriginRequest",
        ),
        (
            server
                .post(&format!("{DOWNLOAD}?{}", "a".repeat(16 * 1024)), "")
                .header(own.0, own.1),
            414,
            "RequestTooLarge",
        ),
        (
            server.post(DOWNLOAD, "{}").header(own.0, own.1),
            400,
            "ManualMergeTransportError",
        ),
    ] {
        let (given, headers, body) = answer_of(request).await;
        assert_eq!(
            (given.as_u16(), body["error"]["tag"].as_str()),
            (status, Some(tag)),
            "{body}"
        );
        assert!(!headers.contains_key("content-disposition"));
    }
    for method in [Method::GET, Method::PUT] {
        let request = server.request(method.clone(), DOWNLOAD).header(own.0, own.1);
        let (status, headers, body) = answer_of(request).await;
        assert_eq!(
            (status, headers["allow"].as_bytes()),
            (StatusCode::METHOD_NOT_ALLOWED, &b"POST"[..])
        );
        assert_eq!(body, json!(format!("{method} method not allowed")));
    }
}

#[tokio::test]
async fn a_demo_has_no_file_to_give() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = Server::serving(listener, application(None, None, port), port);
    let (status, _, body) = answer_of(asked(&server)).await;
    assert_eq!((status, body), (StatusCode::NOT_FOUND, Value::String(String::new())));
}

/// The store with one Session, and with this many more whose names have this length.
fn store_with(more: usize, length: usize) -> Store {
    let golden = golden();
    let store = Store::new(&golden, ONE_SESSION);
    let mut connection = Connection::open(store.path()).unwrap();
    let all = connection.transaction().unwrap();
    let json: String = all
        .query_row("SELECT row_json FROM usage_rows", [], |row| row.get(0))
        .unwrap();
    let row = UsageRow::from_stored(&json).unwrap();
    let machine = RowMachine {
        id: "machine-here".to_owned(),
        label: "Machine here".to_owned(),
    };
    for number in 0..more {
        let mut row = row.clone();
        row.source.source_session_id = Some(format!("more-{number}"));
        row.name = "a".repeat(length);
        let row = StoredRow::new(row, &machine, RowStatus::Active).unwrap();
        // Nobody reads the other columns here.
        all.execute(
            "INSERT INTO usage_rows (
               origin_machine_id, harness_key, source_fingerprint, source_authority, row_key, content_hash, row_json,
               status, project, model, token_total, first_seen_at, last_seen_at, updated_at
             )
             SELECT origin_machine_id, harness_key, source_fingerprint, source_authority, ?, content_hash, ?,
               status, project, model, token_total, first_seen_at, last_seen_at, updated_at
             FROM usage_rows LIMIT 1",
            [row.row_key(), &row.to_json().unwrap()],
        )
        .unwrap();
    }
    all.commit().unwrap();
    drop(connection);
    store
}

#[tokio::test]
async fn a_file_has_64_mib_at_most() {
    let length = |given: &reqwest::Response| given.content_length().and_then(|length| usize::try_from(length).ok());
    let (one, two) = (
        asked(&Server::of(store_with(1, 1)).await).send().await.unwrap(),
        asked(&Server::of(store_with(1, 2)).await).send().await.unwrap(),
    );
    let (one, two) = (length(&one).unwrap(), length(&two).unwrap());
    // Its label is its name.
    assert_eq!(two - one, 2);
    let largest = 1 + (MAX_BYTES - one) / 2;
    for (name, status) in [(largest, 200), (largest + 1, 503)] {
        let response = asked(&Server::of(store_with(1, name)).await).send().await.unwrap();
        assert_eq!(response.status(), status);
        if status == 200 {
            assert!(MAX_BYTES - length(&response).unwrap() < 2);
        }
    }
}

#[tokio::test]
async fn a_file_has_50000_sessions_at_most() {
    // The others break a rule, so they are not in the file. They count all the same.
    let more = |count: usize| {
        format!(
            "WITH RECURSIVE numbers (number) AS (SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < {count})
             INSERT INTO usage_rows (
               origin_machine_id, harness_key, source_fingerprint, source_authority, row_key, content_hash, row_json,
               status, project, model, token_total, first_seen_at, last_seen_at, updated_at
             )
             SELECT origin_machine_id, harness_key, source_fingerprint, source_authority, 'more-' || number, content_hash,
               '{{}}', 'deleted', project, model, token_total, first_seen_at, last_seen_at, updated_at
             FROM usage_rows, numbers"
        )
    };
    for (count, status) in [(49_999, StatusCode::OK), (50_000, StatusCode::SERVICE_UNAVAILABLE)] {
        let server = Server::of(Store::new(&golden(), ONE_SESSION).change(&more(count))).await;
        let (given, _, body) = answer_of(asked(&server)).await;
        assert_eq!(given, status, "{body}");
        if status == StatusCode::OK {
            assert_eq!(body["rows"].as_array().unwrap().len(), 1);
        }
    }
}

#[tokio::test]
async fn whoever_reads_slowly_keeps_no_store() {
    let store = store_with(200, 64 * 1024);
    let path = store.path();
    let server = Server::of(store).await;
    let address = server.origin.strip_prefix("http://").unwrap();
    let mut client = TcpStream::connect(address).await.unwrap();
    let request = format!(
        "POST {DOWNLOAD} HTTP/1.1\r\nhost: {address}\r\nsec-fetch-site: same-origin\r\ncontent-type: application/json\r\ncontent-length: 0\r\n\r\n"
    );
    client.write_all(request.as_bytes()).await.unwrap();
    let mut head = [0; 15];
    client.read_exact(&mut head).await.unwrap();
    assert_eq!(&head, b"HTTP/1.1 200 OK");
    // Most of the 13 MB wait in the server. The engine can still empty its journal.
    let writer = Connection::open(&path).unwrap();
    writer
        .execute("UPDATE usage_local_machine SET machine_label = 'Another'", [])
        .unwrap();
    let is_busy: bool = writer
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .unwrap();
    assert!(!is_busy);
    drop(client);
}
