//! The lists of Sessions. `tests/golden/sessions.js` says how the TypeScript application answered.

use std::time::Duration;

use ai_usage_domain::json_output::{canonical, sha256_hex};
use axum::http::StatusCode;
use reqwest::Method;
use rusqlite::Connection;
use serde_json::{Value, json};

use super::{Server, Store, answer_of};
use crate::perf;

const PAGE: &str = "/api/v1/session/page";

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/sessions.json")).unwrap()
}

/// A page of the three campaigns that were active last.
fn first_page(revision: &str) -> Value {
    json!({
        "cursor": null,
        "filters": { "fields": {}, "harness": [], "machine": [], "query": "" },
        "pageSize": 3,
        "range": { "from": null, "to": null },
        "revision": revision,
        "sort": [{ "desc": true, "id": "date" }],
    })
}

fn next_page(question: &Value, answer: &Value) -> Value {
    let mut next = question.clone();
    next["cursor"] = answer["data"]["nextCursor"].clone();
    assert!(next["cursor"].is_string(), "{answer}");
    next
}

#[tokio::test]
async fn questions_are_answered_as_the_typescript_application_answers_them() {
    let golden = golden();
    let mut server: Option<(Value, Server)> = None;
    for exchange in golden["exchanges"].as_array().unwrap() {
        let about = json!([exchange["store"], exchange["damage"]]);
        if server.as_ref().is_none_or(|(served, _)| *served != about) {
            let mut store = Store::new(&golden, exchange["store"].as_str().unwrap());
            if let Some(name) = exchange["damage"].as_str() {
                let damages = golden["damages"].as_array().unwrap();
                let damage = damages.iter().find(|damage| damage["name"] == name).unwrap();
                // One of them is a row that points at none.
                let statement = damage["statement"].as_str().unwrap();
                store = store.change(&format!("PRAGMA foreign_keys = OFF; {statement}"));
            }
            server = Some((about.clone(), Server::of(store).await));
        }
        let (_, server) = server.as_ref().unwrap();
        let procedure = match exchange["procedure"].as_str().unwrap() {
            "campaign-children" => "campaignChildren",
            procedure => procedure,
        };
        let question = exchange["question"].as_str().unwrap();
        let (status, _, body) = answer_of(server.post(&format!("/api/v1/session/{procedure}"), question)).await;
        let context = format!("{about} {procedure}: {question}");
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
        server
            .told
            .assert(&format!("/api/v1/session/{procedure}"), exchange, &context);
        match exchange.get("answer") {
            Some(expected) => assert_eq!(canonical(&body), canonical(expected), "{context}"),
            None => {
                assert_eq!(canonical(&body).len(), exchange["bytes"], "{context}: {body}");
                assert_eq!(sha256_hex(&canonical(&body)), exchange["digest"], "{context}: {body}");
            }
        }
    }
}

/// Four reads of the store run at once, so two of these wait for theirs when the client leaves.
#[tokio::test]
async fn a_list_that_nobody_waits_for_is_told_as_by_the_typescript_application() {
    let golden = golden();
    let store = Store::new(&golden, "varied");
    // Whoever reads waits for this one, longer than the client does.
    let writer = Connection::open(store.path()).unwrap();
    writer
        .execute_batch("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE")
        .unwrap();
    let server = Server::of(store).await;
    let abandoned = &golden["abandoned"];
    let question = abandoned["question"].as_str().unwrap();
    let asked = (0..6).map(|_| server.post(PAGE, question).timeout(Duration::from_millis(500)).send());
    for left in futures_util::future::join_all(asked).await {
        assert!(left.unwrap_err().is_timeout());
    }
    server.told.assert_each(6, PAGE, abandoned).await;

    // Reads that were given up go on until they may read. Nothing more is told of them.
    drop(writer);
    let (status, ..) = answer_of(server.post(PAGE, question)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(server.told.take().len(), 2);
}

/// The names that the log has for a revision are those of publications. Any other is one that somebody made up.
#[tokio::test]
async fn the_log_names_a_revision_that_was_published() {
    const PUBLISHED: &str = "10000000-0000-4000-8000-000000000001";
    const NO_HYPHENS: &str = "cafecafecafecafecafecafecafecafe";
    let server = Server::of(Store::new(&golden(), "varied")).await;
    for (asked, told) in [
        (PUBLISHED, json!(PUBLISHED)),
        ("192.0.2.7", Value::Null),
        (NO_HYPHENS, Value::Null),
    ] {
        let (_, _, body) = answer_of(server.post(PAGE, first_page(asked).to_string())).await;
        assert_eq!(body["error"]["tag"], "RevisionExpired");
        let [list, _] = &server.told.take()[..] else {
            panic!("two events");
        };
        assert_eq!(list["annotations"]["revision"], told);
        assert!(told == asked || !list.to_string().contains(asked), "{list}");
    }
}

#[tokio::test]
async fn a_list_goes_on_in_its_revision_until_that_is_gone() {
    let server = Server::of(Store::new(&golden(), "expired")).await;
    let store = server.store.as_ref().unwrap();
    let question = first_page("revision-current");
    let (_, _, first) = answer_of(server.post(PAGE, question.to_string())).await;
    let second = next_page(&question, &first).to_string();
    let (_, _, before) = answer_of(server.post(PAGE, second.as_str())).await;
    assert_eq!(before["ok"], true, "{before}");

    // Another revision is published. The first one is kept for a while.
    store.alter("UPDATE served_report_current SET revision = 'revision-retained'");
    let (_, _, retained) = answer_of(server.post(PAGE, second.as_str())).await;
    assert_eq!(retained, before);

    store.alter("UPDATE served_report_revisions SET expires_at = published_at + 1 WHERE revision = 'revision-current'");
    let (status, _, expired) = answer_of(server.post(PAGE, second.as_str())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(expired["ok"], false);
    assert_eq!(expired["error"]["tag"], "RevisionExpired");
    assert_eq!(expired["requestFingerprint"], before["requestFingerprint"]);

    // Its rows are gone too, and the lists that were read of it do not bring them back.
    store.alter("DELETE FROM served_report_revisions WHERE revision = 'revision-current'");
    let (_, _, deleted) = answer_of(server.post(PAGE, second)).await;
    assert_eq!(deleted, expired);
}

#[tokio::test]
async fn a_benchmark_reads_what_the_lists_take_and_begins_again() {
    let store = Store::new(&golden(), "varied");
    let server = Server::measured(store).await;
    let question = first_page("revision-current");
    let (_, _, first) = answer_of(server.post(PAGE, question.to_string())).await;
    answer_of(server.post(PAGE, next_page(&question, &first).to_string())).await;

    let (status, headers, body) = answer_of(server.request(Method::GET, perf::PATH)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "application/json; charset=utf-8");
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(
        body["sqlite"]["counters"],
        json!({
            "identityChecks": 2,
            "projectionCacheHits": 1,
            "projectionCacheMisses": 1,
            "totalsCacheHits": 1,
            "totalsCacheMisses": 1,
        })
    );
    let count_of = |phase: &str| body["sqlite"]["phases"][phase]["count"].as_u64().unwrap();
    assert_eq!(
        ["count", "identity", "materialize", "projection", "slice"].map(count_of),
        [1, 2, 2, 1, 2]
    );
    assert_eq!(body["sqlite"]["samples"], 8);
    assert_eq!(body["hydration"]["totalBytes"], 0);

    let (status, _, refused) = answer_of(server.request(Method::DELETE, perf::PATH)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(refused["error"]["tag"], "CsrfRejected");
    let own_page = server
        .request(Method::DELETE, perf::PATH)
        .header("origin", &server.origin);
    assert_eq!(answer_of(own_page).await.0, StatusCode::NO_CONTENT);
    let (_, _, body) = answer_of(server.request(Method::GET, perf::PATH)).await;
    assert_eq!(body["sqlite"]["samples"], 0);
    let (status, _, _) = answer_of(server.request(Method::PUT, perf::PATH)).await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn nothing_is_measured_unless_it_is_asked_for() {
    let server = Server::of(Store::new(&golden(), "empty")).await;
    let (status, _, _) = answer_of(server.request(Method::GET, perf::PATH)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// A page that is told that a question failed can ask for less, which helps when the data is too large. The few bytes around
/// it are no matter of the question.
#[tokio::test]
async fn an_answer_ends_at_the_limit_of_its_operation() {
    const LIMIT: usize = 2 * 1024 * 1024;
    let golden = golden();
    let question = golden["exchanges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|exchange| exchange["procedure"] == "lookup" && exchange["damage"] == "no support");
    let question = question.unwrap()["question"].as_str().unwrap();
    let ask = async |path_bytes: usize| {
        let store = Store::new(&golden, "varied").change(&format!(
            "UPDATE served_report_rows
             SET row_json = json_set(row_json, '$.source.sourcePath', replace(hex(zeroblob({path_bytes})), '00', 'a'))"
        ));
        let server = Server::of(store).await;
        let response = server.post("/api/v1/session/lookup", question).send().await.unwrap();
        let status = response.status();
        (status, response.text().await.unwrap())
    };
    let (_, short) = ask(1).await;
    let longest = LIMIT - short.len() + 1;
    let (status, body) = ask(longest).await;
    assert_eq!((status, body.len()), (StatusCode::OK, LIMIT));
    let (status, body) = ask(longest + 1).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(body.contains("IncompatibleStore"), "{body}");
    let (status, body) = ask(longest + 1000).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("QueryFailed"), "{body}");
}

/// Another program holds the store for a while, so that a time that is missing shows.
#[tokio::test]
async fn the_log_says_how_long_the_store_was_read() {
    let server = Server::of(Store::new(&golden(), "varied")).await;
    let holder = Connection::open(server.store.as_ref().unwrap().path()).unwrap();
    let hold = "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE held (one)";
    holder.execute_batch(hold).unwrap();
    let asked = tokio::spawn(answer_of(server.post(PAGE, first_page("revision-current").to_string())));
    tokio::time::sleep(Duration::from_millis(600)).await;
    holder.execute_batch("ROLLBACK").unwrap();
    drop(holder);
    let (_, _, body) = asked.await.unwrap();
    assert_eq!(body["ok"], true, "{body}");
    let events = server.told.take();
    let step = &events[0]["services"][0];
    let [read, whole] = [&step["annotations"]["sqliteReadMs"], &step["durationMs"]].map(|ms| ms.as_f64().unwrap());
    assert!((200.0..=whole).contains(&read), "{step}");
}
