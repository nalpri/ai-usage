//! The server over real HTTP, against stores that the TypeScript application wrote. `tests/golden/make.js` says how the
//! same questions were put to that application.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::client::Client as Engine;
use ai_usage_control::identity::TargetId;
use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_platform::clock::Clock;
use ai_usage_reports::quota::{QuotaHistoryQuestion, quota_history};
use ai_usage_store::StoreSnapshot;
use ai_usage_store::quota_read::QuotaFilter;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse as _;
use jiff::tz::TimeZone;
use reqwest::{Client, Method, RequestBuilder};
use rusqlite::Connection;
use rusqlite::types::Value as SqlValue;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

use crate::announcements::AnnouncementReader;
use crate::announcements::tests::{page, reader};
use crate::idle::{ClientConnection, IDLE, IdleListener};
use crate::listener::application;
use crate::pages::Pages;
use crate::pages::tests::directory_of_pages;
use crate::services::{Places, Services};

mod campaign;
mod engine;
mod file_import;
mod file_transfer;
mod report;
mod revision;
mod session;
mod sync;
mod work_threads;

const HISTORY: &str = "/api/v1/quota/history";
const ANNOUNCEMENTS: &str = "/api/v1/quota/announcements";
const RANGE: &str = r#"{"from":"2026-07-15T09:00:00.000Z","to":"2026-07-15T11:00:00.000Z"}"#;

fn golden() -> Value {
    serde_json::from_str(include_str!("../tests/golden/quota-history.json")).unwrap()
}

/// A store with the schema and the rows that the TypeScript application gave it.
struct Store(TempDir);

impl Store {
    fn new(golden: &Value, name: &str) -> Self {
        let store = Self(TempDir::new().unwrap());
        fs::set_permissions(store.0.path(), Permissions::from_mode(0o700)).unwrap();
        let connection = Connection::open(store.path()).unwrap();
        connection
            .execute_batch("BEGIN; PRAGMA defer_foreign_keys = ON")
            .unwrap();
        let fresh: Value = serde_json::from_str(include_str!(
            "../../ai-usage-store-writer/tests/golden/fresh-store.json"
        ))
        .unwrap();
        for object in fresh["schema"].as_array().unwrap() {
            // SQLite makes the indexes of keys itself, and keeps no statement for them.
            if let Some(sql) = object["sql"].as_str() {
                connection.execute_batch(sql).unwrap();
            }
        }
        for row in golden["rows"].as_array().unwrap() {
            if row["store"] != name {
                continue;
            }
            let columns: Vec<&str> = row["columns"]
                .as_array()
                .unwrap()
                .iter()
                .map(|column| column.as_str().unwrap())
                .collect();
            let values = row["row"].as_array().unwrap();
            let values = columns.iter().zip(values).map(|(column, value)| {
                // A cost that is unknown comes after every other, and JSON has no word for it.
                if column.starts_with("sort_") && value.is_null() {
                    return SqlValue::Real(f64::NEG_INFINITY);
                }
                sql_value(value)
            });
            connection
                .execute(
                    &format!(
                        "INSERT INTO {} ({}) VALUES ({})",
                        row["table"].as_str().unwrap(),
                        columns.join(", "),
                        vec!["?"; columns.len()].join(", "),
                    ),
                    rusqlite::params_from_iter(values),
                )
                .unwrap();
        }
        connection.pragma_update(None, "user_version", 5).unwrap();
        connection
            .execute_batch("INSERT OR IGNORE INTO usage_store_metadata VALUES ('generation', 0); COMMIT")
            .unwrap();
        drop(connection);
        fs::set_permissions(store.path(), Permissions::from_mode(0o600)).unwrap();
        store
    }

    fn path(&self) -> PathBuf {
        self.0.path().join("usage-store.sqlite")
    }

    fn change(self, statement: &str) -> Self {
        self.alter(statement);
        self
    }

    /// Does what a publication does while the server reads the store.
    fn alter(&self, statement: &str) {
        Connection::open(self.path()).unwrap().execute_batch(statement).unwrap();
    }
}

fn sql_value(value: &Value) -> SqlValue {
    match value {
        Value::Null => SqlValue::Null,
        Value::Number(number) => number
            .as_i64()
            .map_or_else(|| SqlValue::Real(number.as_f64().unwrap()), SqlValue::Integer),
        Value::String(text) => SqlValue::Text(text.clone()),
        Value::Object(bytes) => SqlValue::Blob(bytes["text"].as_str().unwrap().into()),
        Value::Bool(_) | Value::Array(_) => panic!("no SQL value"),
    }
}

/// The client of an engine that never ran.
fn no_engine() -> Engine {
    let target = TargetId::parse(&"0".repeat(64)).unwrap();
    Engine::new(Path::new("/no-engine/rendezvous.json"), target).unwrap()
}

/// This store, and no inbox.
fn places(database: PathBuf) -> Places {
    Places {
        database,
        inbox: "/no-engine/inbox".into(),
    }
}

/// The configuration of a home without one.
fn no_configuration() -> ConfigFiles {
    ConfigFiles::new(Path::new("/no-home"), Path::new("/no-installation"))
}

/// A server of its own on a port of its own. It ends with the runtime of the test.
pub(crate) struct Server {
    client: Client,
    pub(crate) origin: String,
    /// Kept for as long as the server reads it.
    store: Option<Store>,
}

impl Server {
    async fn start(database: PathBuf, announcements: AnnouncementReader) -> Self {
        Self::start_with(database, announcements, IDLE).await
    }

    async fn start_with(database: PathBuf, announcements: AnnouncementReader, longest_read: Duration) -> Self {
        // The golden answers are made in this zone, which is not the one of the machine that runs the tests.
        Self::start_in("America/New_York", database, announcements, longest_read).await
    }

    async fn start_in(
        zone: &str,
        database: PathBuf,
        announcements: AnnouncementReader,
        longest_read: Duration,
    ) -> Self {
        let now = golden()["now"].as_str().unwrap().parse().unwrap();
        Self::start_at(Clock::frozen(now), zone, database, announcements, longest_read).await
    }

    async fn start_at(
        clock: Clock,
        zone: &str,
        database: PathBuf,
        announcements: AnnouncementReader,
        longest_read: Duration,
    ) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let zone = TimeZone::get(zone).unwrap();
        let services = Services::new(
            places(database),
            no_configuration(),
            no_engine(),
            CancellationToken::new(),
            clock,
            zone,
            announcements,
        )
        .unwrap()
        .with_longest_read(longest_read);
        Self::serving(listener, application(Some(services), None, port), port)
    }

    /// A server that measures what the lists of Sessions take.
    async fn measured(store: Store) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let services = Services::new(
            places(store.path()),
            no_configuration(),
            no_engine(),
            CancellationToken::new(),
            Clock::frozen(golden()["now"].as_str().unwrap().parse().unwrap()),
            TimeZone::UTC,
            reader("http://127.0.0.1:1/", || 0),
        )
        .unwrap()
        .measured();
        let started = Self::serving(listener, application(Some(services), None, port), port);
        Self {
            store: Some(store),
            ..started
        }
    }

    pub(crate) async fn of_demo() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        Self::serving(listener, application(None, None, port), port)
    }

    /// The pages of [`directory_of_pages`], over a store that does not exist.
    async fn of_pages(directory: &TempDir) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let services = Services::new(
            places(directory.path().join("no-store.sqlite")),
            no_configuration(),
            no_engine(),
            CancellationToken::new(),
            Clock::frozen(golden()["now"].as_str().unwrap().parse().unwrap()),
            TimeZone::UTC,
            reader("http://127.0.0.1:1/", || 0),
        )
        .unwrap();
        let pages = Pages::open(directory.path()).unwrap();
        assert!(pages.is_some());
        Self::serving(listener, application(Some(services), pages, port), port)
    }

    /// What this home configures, over a store that does not exist.
    async fn of_configuration(configuration: ConfigFiles) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let services = Services::new(
            places("/no-store.sqlite".into()),
            configuration,
            no_engine(),
            CancellationToken::new(),
            Clock::frozen(golden()["now"].as_str().unwrap().parse().unwrap()),
            TimeZone::UTC,
            reader("http://127.0.0.1:1/", || 0),
        )
        .unwrap();
        Self::serving(listener, application(Some(services), None, port), port)
    }

    /// The commands and events of this engine, over a store that does not exist.
    pub(crate) async fn of_engine(engine: Engine, stopping: CancellationToken) -> Self {
        Self::of_engine_for(IDLE, engine, stopping).await
    }

    /// The same, which keeps a connection that is idle for this long.
    async fn of_engine_for(idle: Duration, engine: Engine, stopping: CancellationToken) -> Self {
        Self::beside(
            idle,
            places("/no-store.sqlite".into()),
            engine,
            stopping,
            "http://127.0.0.1:1/",
        )
        .await
    }

    /// The same, which hands its files to the engine there.
    async fn with_inbox(idle: Duration, inbox: PathBuf, engine: Engine, stopping: CancellationToken) -> Self {
        let places = Places {
            inbox,
            ..places("/no-store.sqlite".into())
        };
        Self::beside(idle, places, engine, stopping, "http://127.0.0.1:1/").await
    }

    /// A server that keeps a connection that is idle for this long, and has its announcements from this page.
    async fn of_feed_for(idle: Duration, feed: &str) -> Self {
        Self::beside(
            idle,
            places("/no-store.sqlite".into()),
            no_engine(),
            CancellationToken::new(),
            feed,
        )
        .await
    }

    async fn beside(idle: Duration, places: Places, engine: Engine, stopping: CancellationToken, feed: &str) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let services = Services::new(
            places,
            no_configuration(),
            engine,
            stopping,
            Clock::frozen(golden()["now"].as_str().unwrap().parse().unwrap()),
            TimeZone::UTC,
            reader(feed, || 0),
        )
        .unwrap();
        Self::serving_for(idle, listener, application(Some(services), None, port), port)
    }

    fn serving(listener: tokio::net::TcpListener, application: axum::Router, port: u16) -> Self {
        Self::serving_for(IDLE, listener, application, port)
    }

    fn serving_for(limit: Duration, listener: tokio::net::TcpListener, application: axum::Router, port: u16) -> Self {
        let listener = IdleListener { limit, listener };
        let application = application.into_make_service_with_connect_info::<ClientConnection>();
        tokio::spawn(axum::serve(listener, application).into_future());
        Self {
            client: Client::builder().no_proxy().build().unwrap(),
            origin: format!("http://127.0.0.1:{port}"),
            store: None,
        }
    }

    /// A server whose announcements fail: no test of it asks for them.
    async fn of(store: Store) -> Self {
        let started = Self::start(store.path(), reader("http://127.0.0.1:1/", || 0)).await;
        Self {
            store: Some(store),
            ..started
        }
    }

    /// A server at another time than the golden answers of the others are made at.
    async fn at(now: &str, store: Store) -> Self {
        let clock = Clock::frozen(now.parse().unwrap());
        let started = Self::start_at(clock, "UTC", store.path(), reader("http://127.0.0.1:1/", || 0), IDLE).await;
        Self {
            store: Some(store),
            ..started
        }
    }

    async fn of_zone(zone: &str, store: Store) -> Self {
        let started = Self::start_in(zone, store.path(), reader("http://127.0.0.1:1/", || 0), IDLE).await;
        Self {
            store: Some(store),
            ..started
        }
    }

    pub(crate) fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.client.request(method, format!("{}{path}", self.origin))
    }

    fn post(&self, path: &str, body: impl Into<String>) -> RequestBuilder {
        self.request(Method::POST, path)
            .header("content-type", "application/json")
            .body(body.into())
    }
}

pub(crate) async fn answer_of(request: RequestBuilder) -> (StatusCode, HeaderMap, Value) {
    let response = request.send().await.unwrap();
    let (status, headers) = (response.status(), response.headers().clone());
    let text = response.text().await.unwrap();
    let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
    (status, headers, body)
}

fn code_of(body: &Value) -> &str {
    assert_eq!(
        body.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["error"],
        "{body}"
    );
    body["error"]["code"].as_str().unwrap()
}

#[tokio::test]
async fn questions_are_answered_as_the_typescript_application_answers_them() {
    let golden = golden();
    let damage_of = |name: &Value| {
        let damages = golden["damages"].as_array().unwrap();
        let damage = damages.iter().find(|damage| damage["name"] == *name).unwrap();
        damage["statement"].as_str().unwrap().to_owned()
    };
    let mut server: Option<(Value, Server)> = None;
    for exchange in golden["exchanges"].as_array().unwrap() {
        let about = json!([exchange["store"], exchange["damage"]]);
        if server.as_ref().is_none_or(|(served, _)| *served != about) {
            let mut store = Store::new(&golden, exchange["store"].as_str().unwrap());
            if !exchange["damage"].is_null() {
                store = store.change(&damage_of(&exchange["damage"]));
            }
            server = Some((about.clone(), Server::of(store).await));
        }
        let (_, server) = server.as_ref().unwrap();
        let question = exchange["question"].as_str().unwrap();
        let (status, headers, body) = answer_of(server.post(HISTORY, question)).await;
        let context = format!("{about}: {question}");
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
        assert_eq!(headers["content-type"], *exchange["contentType"].as_str().unwrap());
        match exchange.get("answer") {
            Some(expected) => assert_eq!(canonical(&body), canonical(expected), "{context}"),
            None => {
                assert_eq!(
                    body["points"].as_array().unwrap().len(),
                    exchange["points"],
                    "{context}"
                );
                assert_eq!(sha256_hex(&canonical(&body)), exchange["digest"], "{context}: {body}");
            }
        }
    }
}

#[tokio::test]
async fn every_answer_carries_the_headers_of_the_application() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    // What was asked, then the status, the content type, whether it may be kept, and what is allowed.
    let of_listener = "application/json;charset=utf-8";
    for (request, status, content_type, cache_control, allow) in [
        (server.post(HISTORY, RANGE), 200, "application/json", None, None),
        (server.post(HISTORY, "{}"), 400, "application/json", None, None),
        (
            server.request(Method::GET, HISTORY),
            405,
            of_listener,
            Some("no-store"),
            Some("POST"),
        ),
        (
            server.post("/api/v1/quota/unknown", "{}"),
            404,
            of_listener,
            Some("no-store"),
            None,
        ),
        (
            server.post(HISTORY, RANGE).header("origin", "http://evil.example"),
            403,
            of_listener,
            None,
            None,
        ),
        (
            server.request(Method::GET, "/api/v1/openapi.json"),
            200,
            "application/json",
            None,
            None,
        ),
        (
            server.post("/api/v1/openapi.json", "{}"),
            405,
            of_listener,
            Some("no-store"),
            Some("GET, HEAD"),
        ),
    ] {
        let (answered, headers, body) = answer_of(request).await;
        assert_eq!(answered.as_u16(), status, "{body}");
        assert_eq!(headers["content-type"], content_type, "{body}");
        let header = |name: &str| headers.get(name).map(|value| value.to_str().unwrap());
        assert_eq!(header("cache-control"), cache_control, "{body}");
        assert_eq!(header("allow"), allow, "{body}");
        assert_eq!(header("vary"), None, "{body}");
        assert_eq!(header("referrer-policy"), Some("same-origin"), "{body}");
        assert_eq!(header("x-content-type-options"), Some("nosniff"), "{body}");
    }
}

#[tokio::test]
async fn a_request_that_is_not_one_for_an_operation_is_refused_before_it() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    let history = || server.post(HISTORY, RANGE);
    let plain = |content_type: &'static str| {
        server
            .request(Method::POST, HISTORY)
            .header("content-type", content_type)
            .body(RANGE)
    };
    let own = server.origin.clone();
    for (request, status, code) in [
        (history().header("host", "evil.example"), 403, "UntrustedHost"),
        (
            history().header("sec-fetch-site", "cross-site"),
            403,
            "CrossOriginRequest",
        ),
        (
            history().header("x-forwarded-proto", "https"),
            403,
            "UntrustedForwardedProtocol",
        ),
        (history().header("origin", "null"), 400, "InvalidOrigin"),
        // The trust in a request comes before the search for its operation.
        (
            server.post("/nowhere", "{}").header("sec-fetch-site", "same-site"),
            403,
            "CrossOriginRequest",
        ),
        (server.request(Method::PUT, HISTORY), 405, "MethodNotAllowed"),
        (server.request(Method::GET, "/api/v1/quota"), 404, "NotFound"),
        (server.request(Method::GET, "/api/nowhere"), 404, "NotFound"),
        (server.post("/api/v1/quota/%68istory", RANGE), 404, "NotFound"),
        (
            server.post(&format!("{HISTORY}?{}", "a".repeat(16 * 1024)), RANGE),
            414,
            "RequestTooLarge",
        ),
        // A page of another site can send these without asking.
        (server.request(Method::POST, HISTORY).body(RANGE), 403, "CsrfRejected"),
        (plain("text/plain"), 403, "CsrfRejected"),
        (
            plain("Application/X-WWW-Form-Urlencoded; charset=utf-8"),
            403,
            "CsrfRejected",
        ),
        (plain("text/plain").header("origin", &own), 400, "BAD_REQUEST"),
        (plain("application/xml"), 400, "BAD_REQUEST"),
    ] {
        let (answered, _, body) = answer_of(request).await;
        assert_eq!((answered.as_u16(), code_of(&body)), (status, code), "{body}");
        assert_eq!(body["error"]["data"], Value::Null, "{body}");
    }
    for request in [
        history().header("sec-fetch-site", "same-origin"),
        history().header("origin", &own),
        history().header("host", "localhost:3000"),
        history().header("content-type", "application/json; charset=utf-8"),
    ] {
        assert_eq!(answer_of(request).await.0, StatusCode::OK);
    }
}

#[tokio::test]
async fn a_body_past_the_limit_is_refused_with_or_without_its_length() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    let limit = 12 * 1024 * 1024;
    let padded = |length: usize| format!("{RANGE}{}", " ".repeat(length - RANGE.len()));
    let (status, ..) = answer_of(server.post(HISTORY, padded(limit))).await;
    assert_eq!(status, StatusCode::OK);

    // The first is refused for its length alone. The other one ends where the limit is passed, so that nothing is left to
    // read when the connection is closed, and the refusal arrives.
    let whole = padded(limit + 1);
    let announced = format!("content-length: {}\r\n\r\n", whole.len());
    let chunked = format!("transfer-encoding: chunked\r\n\r\n{:x}\r\n{whole}\r\n", whole.len());
    for rest in [announced, chunked] {
        let mut connection = TcpStream::connect(server.origin.trim_start_matches("http://"))
            .await
            .unwrap();
        let head = format!("POST {HISTORY} HTTP/1.1\r\nhost: localhost\r\ncontent-type: application/json\r\n");
        connection.write_all(head.as_bytes()).await.unwrap();
        connection.write_all(rest.as_bytes()).await.unwrap();
        let mut answer = vec![0; 4096];
        let length = connection.read(&mut answer).await.unwrap();
        let answer = String::from_utf8_lossy(&answer[..length]);
        assert!(answer.starts_with("HTTP/1.1 413 Payload Too Large\r\n"), "{answer}");
        assert!(answer.contains(r#""code":"RequestTooLarge""#), "{answer}");
    }
}

/// A list of the values of its members, in their order, is what serde would take for an object.
#[tokio::test]
async fn no_operation_takes_a_list_for_its_request() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    let document = serde_json::to_value(ai_usage_contract::openapi::document()).unwrap();
    for path in document["paths"].as_object().unwrap().keys() {
        for list in ["[]", "[{}]", &format!("[{RANGE}]")] {
            let (status, _, body) = answer_of(server.post(path, list).header("origin", &server.origin)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{path} {list}: {body}");
            assert_eq!(body["error"]["data"]["issues"][0]["path"], json!([]), "{path} {list}");
        }
    }
}

#[tokio::test]
async fn a_demo_answers_no_operation() {
    let server = Server::of_demo().await;
    for path in [HISTORY, ANNOUNCEMENTS, "/api/v1/quota/unknown", "/api/v1", "/api/v1/"] {
        for request in [server.post(path, RANGE), server.request(Method::GET, path)] {
            let (status, headers, body) = answer_of(request).await;
            assert_eq!((status, body), (StatusCode::NOT_FOUND, json!("")), "{path}");
            assert_eq!(headers["cache-control"], "no-store", "{path}");
            assert_eq!(headers["x-content-type-options"], "nosniff", "{path}");
        }
    }
    let foreign = server.post(HISTORY, RANGE).header("sec-fetch-site", "cross-site");
    assert_eq!(answer_of(foreign).await.0, StatusCode::FORBIDDEN);
    let (_, _, body) = answer_of(server.post("/api/v1x", "{}")).await;
    assert_eq!(code_of(&body), "NotFound");
}

/// An answer is dated after its reads, so none of its readings is later than itself.
#[test]
fn the_time_of_an_answer_is_asked_for_after_the_store_was_read() {
    let store = Store::new(&golden(), "accounts").change("UPDATE provider_quota_latest_heads SET observation_id = 1");
    let snapshot = StoreSnapshot::open(&store.path()).unwrap();
    let question = QuotaHistoryQuestion {
        from: "2026-07-15T09:00:00.000Z",
        to: "2026-07-15T11:00:00.000Z",
        filter: QuotaFilter::default(),
        maximum_points: 1000,
        zone: &TimeZone::UTC,
    };
    let refused = quota_history(&snapshot, question, || panic!("the last read is still to come"));
    assert!(refused.is_err());
}

/// A store whose windows take some ten seconds to read. A test then fails, and does not hang, when no read is given up.
fn slow_store() -> Store {
    Store::new(&golden(), "accounts").change(
        "DROP TABLE provider_quota_windows;
         CREATE VIEW provider_quota_windows AS
           WITH RECURSIVE counted(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counted WHERE n < 10000000)
           SELECT n AS observation_id, n AS provider_window_id FROM counted WHERE random() IS NULL;",
    )
}

/// Four reads of the store run at once. Those that nobody waits for any more make room.
#[tokio::test]
async fn a_read_that_nobody_waits_for_is_given_up() {
    let server = Server::of(slow_store()).await;
    let abandoned = (0..4).map(|_| server.post(HISTORY, RANGE).timeout(Duration::from_millis(500)).send());
    for left in futures_util::future::join_all(abandoned).await {
        assert!(left.unwrap_err().is_timeout());
    }
    // Nothing is found, so no window is looked for.
    let of_nobody = format!("{},\"providerKey\":\"nobody\"}}", RANGE.trim_end_matches('}'));
    let asked = server.post(HISTORY, of_nobody).timeout(Duration::from_secs(4));
    assert_eq!(answer_of(asked).await.0, StatusCode::OK);
}

#[tokio::test]
async fn a_read_ends_even_when_somebody_waits_for_it() {
    let store = slow_store();
    let announcements = reader("http://127.0.0.1:1/", || 0);
    let server = Server::start_with(store.path(), announcements, Duration::from_millis(500)).await;
    let asked = server.post(HISTORY, RANGE).timeout(Duration::from_secs(4));
    let (status, _, body) = answer_of(asked).await;
    assert_eq!(
        (status, code_of(&body)),
        (StatusCode::INTERNAL_SERVER_ERROR, "Unavailable")
    );
}

#[tokio::test]
async fn a_refusal_past_the_limit_of_answers_is_withheld() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    // Each member costs more in the answer, which names it, than in the request.
    let members = |count: usize| {
        let members: Vec<String> = (0..count).map(|index| format!("\"{index:06}\":0")).collect();
        format!("{{{}}}", members.join(","))
    };
    let (status, _, body) = answer_of(server.post(ANNOUNCEMENTS, members(1000))).await;
    assert_eq!((status, code_of(&body)), (StatusCode::BAD_REQUEST, "BAD_REQUEST"));
    let (status, headers, body) = answer_of(server.post(ANNOUNCEMENTS, members(300_000))).await;
    assert_eq!((status, code_of(&body)), (StatusCode::BAD_GATEWAY, "ResponseTooLarge"));
    assert_eq!(headers["cache-control"], "no-store");
}

#[tokio::test]
async fn an_answer_is_compressed_for_who_reads_it() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    for (accepted, encoding) in [
        ("gzip, deflate, br", Some("gzip")),
        ("deflate;q=0.5", Some("deflate")),
        ("br", None),
        ("identity;q=0", None),
        ("", None),
    ] {
        let response = server
            .post(HISTORY, RANGE)
            .header("accept-encoding", accepted)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{accepted}");
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .map(|value| value.to_str().unwrap().to_owned())
        };
        assert_eq!(header("content-encoding").as_deref(), encoding, "{accepted}");
        assert_eq!(
            header("vary").as_deref(),
            encoding.map(|_| "accept-encoding"),
            "{accepted}"
        );
        let body = response.bytes().await.unwrap();
        assert_eq!(body.first() == Some(&b'{'), encoding.is_none(), "{accepted}");
    }
}

#[tokio::test]
async fn a_store_that_cannot_be_read_is_told_without_its_cause() {
    let directory = TempDir::new().unwrap();
    let missing = directory.path().join("usage-store.sqlite");
    let server = Server::start(missing.clone(), reader("http://127.0.0.1:1/", || 0)).await;
    let (status, _, body) = answer_of(server.post(HISTORY, RANGE)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        body,
        json!({"error": {
            "code": "Unavailable",
            "message": "Provider quota history is temporarily unavailable.",
            "data": {},
        }})
    );
    // Reading makes no store.
    assert!(!missing.exists());

    let newer = Store::new(&golden(), "accounts").change("PRAGMA user_version = 99");
    let (status, _, refused) = answer_of(Server::of(newer).await.post(HISTORY, RANGE)).await;
    assert_eq!((status, refused), (StatusCode::INTERNAL_SERVER_ERROR, body));
}

#[tokio::test]
async fn announcements_come_from_the_page_and_fail_as_one() {
    let listed = page(|_, _| {
        json!({"events": [{
            "announced_at": "2026-07-15T09:32:00Z",
            "group": "credits",
            "id": "one",
            "url": "https://x.com/thsottiaux/status/1",
        }]})
        .to_string()
        .into_response()
    })
    .await;
    let store = Store::new(&golden(), "accounts");
    let server = Server::start(store.path(), reader(&listed, || 1_784_116_800_000)).await;
    let (status, _, body) = answer_of(server.post(ANNOUNCEMENTS, "{}")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({
            "checkedAt": "2026-07-15T12:00:00.000Z",
            "events": [{
                "id": "one",
                "announcedAt": "2026-07-15T09:32:00.000Z",
                "kind": "banked",
                "url": "https://x.com/thsottiaux/status/1",
            }],
            "stale": false,
        })
    );
    for (input, issues) in [
        ("", json!([{"path": [], "message": "Expected object"}])),
        ("[]", json!([{"path": [], "message": "Expected object"}])),
        ("1e999", json!([{"path": [], "message": "Expected object"}])),
        (
            r#"{"a":1,"b":2}"#,
            json!([{"path": ["a"], "message": "Expected never"}, {"path": ["b"], "message": "Expected never"}]),
        ),
    ] {
        let (status, _, body) = answer_of(server.post(ANNOUNCEMENTS, input)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(
            body,
            json!({"error": {
                "code": "BAD_REQUEST",
                "message": "Input validation failed",
                "data": {"issues": issues},
            }})
        );
    }

    let (status, _, body) = answer_of(Server::of(store).await.post(ANNOUNCEMENTS, "{}")).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        body,
        json!({"error": {
            "code": "Unavailable",
            "message": "Public reset announcements are unavailable.",
            "data": {},
        }})
    );
}

#[tokio::test]
async fn the_description_is_served() {
    let server = Server::of(Store::new(&golden(), "accounts")).await;
    let (_, _, body) = answer_of(server.request(Method::GET, "/api/v1/openapi.json")).await;
    let made = serde_json::to_value(ai_usage_contract::openapi::document()).unwrap();
    assert_eq!(body, made);
}

const SHELL: (&str, Option<&str>) = ("shell.html plain", Some("script-src 'self'"));

#[tokio::test]
async fn pages_are_one_document_and_files_are_themselves() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    let immutable = Some("public,max-age=31536000,immutable");
    // What was asked, then the status, the content and the policy, and whether it may be kept.
    for (path, status, (content, policy), cache_control) in [
        ("/", 200, SHELL, Some("no-cache")),
        ("/quotas?provider=codex", 200, SHELL, Some("no-cache")),
        ("/sessions/a%2Fb", 200, SHELL, Some("no-cache")),
        ("/quotas/unknown", 404, SHELL, Some("no-cache")),
        ("/logo.png", 404, SHELL, Some("no-cache")),
        (
            "/_app/immutable/a.js",
            200,
            ("client/_app/immutable/a.js plain", None),
            immutable,
        ),
        // Its address may be written another way, and it is the same file.
        (
            "/%5Fapp/immutable/a.js",
            200,
            ("client/_app/immutable/a.js plain", None),
            immutable,
        ),
        (
            "/favicon.svg",
            200,
            ("client/favicon.svg plain", None),
            Some("no-cache"),
        ),
        (
            "/_app/data.txt",
            200,
            ("client/_app/data.txt plain", None),
            Some("no-cache"),
        ),
        ("/_app/immutable/gone.js", 404, ("", None), Some("no-store")),
        ("/_app/gone.js", 404, ("", None), Some("no-store")),
        ("/%5Fapp/immutable/gone.js", 404, ("", None), Some("no-store")),
        ("/_app%2Fgone.js", 404, ("", None), Some("no-store")),
        ("/_app/immutable", 404, ("", None), Some("no-store")),
        // What describes the pages is no file of theirs.
        ("/shell.json", 404, SHELL, Some("no-cache")),
    ] {
        for method in [Method::GET, Method::HEAD] {
            let (answered, headers, body) = answer_of(server.request(method.clone(), path)).await;
            assert_eq!(answered.as_u16(), status, "{method} {path}");
            let expected = if method == Method::HEAD { "" } else { content };
            assert_eq!(body, json!(expected), "{method} {path}");
            let header = |name: &str| headers.get(name).map(|value| value.to_str().unwrap());
            assert_eq!(header("content-security-policy"), policy, "{method} {path}");
            assert_eq!(header("cache-control"), cache_control, "{method} {path}");
            assert_eq!(header("referrer-policy"), Some("same-origin"), "{path}");
            assert_eq!(header("x-content-type-options"), Some("nosniff"), "{path}");
            for date in ["etag", "last-modified", "accept-ranges"] {
                assert_eq!(header(date), None, "{date} of {path}");
            }
        }
    }
}

#[tokio::test]
async fn an_address_that_cannot_be_decoded_is_a_bad_request() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    // By hand: a client that knows addresses would correct them.
    for path in ["/%", "/sessions/100%", "/sessions/%E0%A4%A", "/quotas/%ff", "/_app/%ff"] {
        let mut connection = TcpStream::connect(server.origin.trim_start_matches("http://"))
            .await
            .unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
        connection.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).await.unwrap();
        assert!(answer.starts_with("HTTP/1.1 400 Bad Request\r\n"), "{path}: {answer}");
        assert!(answer.contains("cache-control: no-store\r\n"), "{path}: {answer}");
        assert!(
            answer.ends_with("\r\n\r\nThis address cannot be read.\n"),
            "{path}: {answer}"
        );
    }
}

#[tokio::test]
async fn the_shell_stays_the_one_of_its_policy() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    for name in ["shell.html", "shell.html.br", "shell.html.gz", "shell.json"] {
        std::fs::write(directory.path().join(name), "another build").unwrap();
    }
    for accepted in ["br", "gzip", "identity"] {
        let request = server
            .request(Method::GET, "/quotas")
            .header("accept-encoding", accepted);
        let content = request.send().await.unwrap().text().await.unwrap();
        assert!(content.starts_with("shell.html "), "{accepted}: {content}");
    }
}

#[tokio::test]
async fn pages_are_compressed_before_they_are_asked_for() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    for path in ["/quotas", "/_app/immutable/a.js"] {
        for (accepted, expected) in [
            ("gzip, deflate, br, zstd", Some("br")),
            ("gzip, deflate", Some("gzip")),
            ("br;q=0, gzip", Some("gzip")),
            ("identity", None),
        ] {
            let request = server.request(Method::GET, path).header("accept-encoding", accepted);
            let response = request.send().await.unwrap();
            let encoding = response.headers().get("content-encoding").cloned();
            assert_eq!(
                encoding.as_ref().map(|value| value.to_str().unwrap()),
                expected,
                "{path}: {accepted}"
            );
            assert_eq!(response.headers()["vary"], "accept-encoding");
            let content = response.text().await.unwrap();
            assert!(content.ends_with(expected.unwrap_or("plain")), "{path}: {content}");
        }
    }
}

#[tokio::test]
async fn a_browser_never_keeps_the_shell_of_another_build() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    // Two builds that a package gave one date, with shells of one size.
    let date = "Thu, 24 Dec 2037 00:00:00 GMT";
    for (name, value) in [
        ("if-modified-since", date),
        ("if-none-match", "*"),
        ("if-unmodified-since", "Thu, 01 Jan 1970 00:00:01 GMT"),
        ("range", "bytes=0-1"),
    ] {
        let (status, _, body) = answer_of(server.request(Method::GET, "/quotas").header(name, value)).await;
        assert_eq!((status.as_u16(), body), (200, json!("shell.html plain")), "{name}");
    }
}

#[tokio::test]
async fn pages_take_nothing_from_the_api_nor_from_its_guard() {
    let directory = directory_of_pages().unwrap();
    let server = Server::of_pages(&directory).await;
    for (request, status, code) in [
        (server.request(Method::GET, "/api/nowhere"), 404, "NotFound"),
        (server.post("/rpc/quota/history", "{}"), 404, "NotFound"),
        (server.request(Method::GET, HISTORY), 405, "MethodNotAllowed"),
        (
            server
                .request(Method::GET, "/quotas")
                .header("sec-fetch-site", "cross-site"),
            403,
            "CrossOriginRequest",
        ),
        (
            server.request(Method::GET, "/quotas").header("host", "evil.example"),
            403,
            "UntrustedHost",
        ),
    ] {
        let (answered, headers, body) = answer_of(request).await;
        assert_eq!((answered.as_u16(), code_of(&body)), (status, code));
        assert_eq!(headers.get("content-security-policy"), None);
    }
    for path in ["/quotas", "/quotas/unknown", "/favicon.svg"] {
        let (status, headers, _) = answer_of(server.post(path, "{}")).await;
        assert_eq!(status.as_u16(), 405, "{path}");
        assert_eq!(headers["allow"], "GET,HEAD", "{path}");
    }
}

#[tokio::test]
async fn a_page_leaves_its_closing_slash() {
    let directory = directory_of_pages().unwrap();
    let mut server = Server::of_pages(&directory).await;
    server.client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    for (path, location) in [
        ("/quotas/", Some("/quotas")),
        ("/sessions/a/?tab=b&c=%2F", Some("/sessions/a?tab=b&c=%2F")),
        ("/unknown/", None),
        // A browser takes what begins with two slashes for another host.
        ("//quotas/", None),
        ("//evil.example/", None),
    ] {
        let (status, headers, _) = answer_of(server.request(Method::GET, path)).await;
        assert_eq!(status.as_u16(), if location.is_some() { 308 } else { 404 }, "{path}");
        let given = headers.get("location").map(|value| value.to_str().unwrap());
        assert_eq!(given, location, "{path}");
    }
}
