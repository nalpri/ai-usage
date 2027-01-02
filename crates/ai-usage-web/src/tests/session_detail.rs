//! The history of a Session over synthetic homes, and what becomes of a read whose page or server is gone.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_platform::clock::Clock;
use ai_usage_session_detail::read;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::Request;
use axum::{Extension, Router};
use futures_util::future::join_all;
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt as _;

use super::session_vcs::OnePage;
use super::{Parts, Store, Told, places};
use crate::idle::ClientConnection;
use crate::listener::application;
use crate::services::{MAX_STORE_READS, Places, Services};
use crate::session::held::{Begun, PATIENCE, held, next};

const DETAIL: &str = "/api/v1/session/detail";
const VCS: &str = "/api/v1/session/vcs";

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/session-detail.json")).unwrap()
}

/// The clock of the golden answers.
fn clock_of(golden: &Value) -> Clock {
    Clock::frozen(golden["clock"].as_str().unwrap().parse().unwrap())
}

/// The home of the golden answers, with the histories of three harnesses.
fn home_of(golden: &Value) -> TempDir {
    let home = TempDir::new().unwrap();
    for (name, parts) in golden["files"].as_object().unwrap() {
        let file = home.path().join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let mut text = String::new();
        for part in parts.as_array().unwrap() {
            for time in 0..part[0].as_u64().unwrap() {
                text += &part[1].as_str().unwrap().replace("{n}", &time.to_string());
            }
        }
        if file.extension().is_some_and(|extension| extension == "db") {
            Connection::open(&file).unwrap().execute_batch(&text).unwrap();
        } else {
            fs::write(&file, text).unwrap();
        }
    }
    home
}

/// The question of the golden answers about this Session, or about what a case is named after.
fn question_about(golden: &Value, name: &str) -> Value {
    let mut exchanges = golden["exchanges"].as_array().unwrap().iter();
    exchanges.find(|exchange| exchange["name"] == name).unwrap()["input"].clone()
}

fn answer_about(golden: &Value, name: &str) -> Value {
    let mut exchanges = golden["exchanges"].as_array().unwrap().iter();
    exchanges.find(|exchange| exchange["name"] == name).unwrap()["answer"].clone()
}

fn services_of(golden: &Value, home: &Path, store: &Store, stopping: &CancellationToken, told: &Told) -> Services {
    let parts = Parts {
        places: Places {
            home: home.to_owned(),
            ..places(store.path())
        },
        clock: clock_of(golden),
        stopping: stopping.clone(),
        ..Parts::default()
    };
    parts.services(told)
}

fn router_of(services: Services) -> Router {
    application(services, None, 3000).layer(Extension(ConnectInfo(ClientConnection::default())))
}

/// The status and the body of an answer, which has to come while somebody still waits for it.
async fn ask(router: &Router, path: &str, question: &Value) -> (u16, Value) {
    let request = Request::post(path)
        .header("host", "127.0.0.1:3000")
        .header("content-type", "application/json")
        .body(Body::from(question.to_string()))
        .unwrap();
    let response = timeout(PATIENCE, router.clone().oneshot(request))
        .await
        .unwrap()
        .unwrap();
    let status = response.status().as_u16();
    let body = to_bytes(response.into_body(), 4 * 1024 * 1024).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn the_typescript_answers_and_refusals() {
    let golden = golden();
    let home = home_of(&golden);
    for exchange in golden["exchanges"].as_array().unwrap() {
        let name = exchange["name"].as_str().unwrap();
        let store = Store::new(&golden, "local");
        if let Some(change) = exchange["change"].as_str() {
            store.alter(change);
        }
        let told = Told::default();
        let router = router_of(services_of(
            &golden,
            home.path(),
            &store,
            &CancellationToken::new(),
            &told,
        ));
        let (status, body) = ask(&router, DETAIL, &exchange["input"]).await;
        assert_eq!(status, exchange["status"], "{name}: {body}");
        match exchange.get("answer") {
            Some(answer) => assert_eq!(canonical(&body), canonical(answer), "{name}"),
            None => {
                let written = canonical(&body);
                assert_eq!(written.len(), exchange["bytes"], "{name}");
                assert_eq!(sha256_hex(&written), exchange["digest"], "{name}");
            }
        }
        told.assert(DETAIL, exchange, name);
    }
}

/// Why no history is opened, or `None` for an answer that is only given after a read.
fn refusal_of(answer: &Value) -> Option<&str> {
    let reason = answer["reason"].as_str()?;
    let is_of_a_history = answer["message"].as_str().unwrap().contains(" history ");
    match reason {
        "not-found" => None,
        "history-unavailable" if is_of_a_history => None,
        _ => Some(reason),
    }
}

/// What the report and the identity of this machine do not allow is refused before anything is read.
#[tokio::test]
async fn a_row_that_is_refused_opens_no_history() {
    let golden = golden();
    let home = TempDir::new().unwrap();
    let mut reasons = BTreeSet::new();
    for exchange in golden["exchanges"].as_array().unwrap() {
        let Some(reason) = refusal_of(&exchange["answer"]) else {
            continue;
        };
        reasons.insert(reason);
        let name = &exchange["name"];
        let store = Store::new(&golden, "local");
        if let Some(change) = exchange["change"].as_str() {
            store.alter(change);
        }
        let (histories, mut begun) = held(|_, _, _| Ok(None));
        let told = Told::default();
        let services = services_of(&golden, home.path(), &store, &CancellationToken::new(), &told);
        let router = router_of(services.with_histories(histories));
        let answer = tokio::select! {
            answer = ask(&router, DETAIL, &exchange["input"]) => answer,
            read = next(&mut begun) => panic!("{name}: the history of {} is read", read.source_session_id),
        };
        assert_eq!(answer, (200, exchange["answer"].clone()), "{name}");
        // Nobody can begin a read any more once this ends.
        drop(router);
        let read = timeout(PATIENCE, begun.recv()).await.unwrap();
        assert!(read.is_none(), "{name}: a history is read after the answer");
    }
    let every_reason = [
        "history-unavailable",
        "not-local",
        "report-provenance-unavailable",
        "report-row-not-found",
        "revision-expired",
        "unsupported",
    ];
    assert!(reasons.into_iter().eq(every_reason));
}

/// The histories of the golden home. Each read of them waits until the test lets it go on.
struct Held {
    services: Services,
    begun: UnboundedReceiver<Begun>,
    golden: Value,
    stopping: CancellationToken,
    store: Store,
    told: Told,
    _home: TempDir,
}

impl Held {
    fn new() -> Self {
        let golden = golden();
        let home = home_of(&golden);
        let (place, clock) = (home.path().to_owned(), clock_of(&golden));
        let (histories, begun) = held(move |harness, source_session_id, cancellation| {
            read(&place, harness, source_session_id, &clock, cancellation)
        });
        let (stopping, told) = (CancellationToken::new(), Told::default());
        let store = Store::new(&golden, "local");
        let services = services_of(&golden, home.path(), &store, &stopping, &told).with_histories(histories);
        Self {
            services,
            begun,
            golden,
            stopping,
            store,
            told,
            _home: home,
        }
    }
}

/// As many pages wait for a history as there are turns to read the store. Two of the histories are read, and two wait.
#[tokio::test]
async fn histories_that_are_read_hold_up_no_other_request() {
    let mut held = Held::new();
    let router = router_of(held.services);
    let question = question_about(&held.golden, "codex-same");
    let mut pages = Box::pin(join_all((0..MAX_STORE_READS).map(|_| ask(&router, DETAIL, &question))));
    let others = async {
        let reads = [next(&mut held.begun).await, next(&mut held.begun).await];
        let unsupported = question_about(&held.golden, "cursor-here");
        let answers = [
            ask(&router, DETAIL, &unsupported).await,
            ask(&router, VCS, &question).await,
        ];
        (reads, answers)
    };
    let (reads, answers) = tokio::select! {
        others = others => others,
        _ = &mut pages => panic!("the pages did not wait for their histories"),
    };
    assert_eq!(answers[0], (200, answer_about(&held.golden, "cursor-here")));
    assert_eq!(
        answers[1],
        (
            200,
            json!({ "reason": "provenance-unavailable", "status": "unavailable" })
        )
    );
    assert!(
        held.begun.try_recv().is_err(),
        "a third history was read beside the two"
    );
    drop(reads);
    let let_go_on = async {
        for _ in 2..MAX_STORE_READS {
            next(&mut held.begun).await;
        }
    };
    let (answers, ()) = tokio::join!(pages, let_go_on);
    let expected = answer_about(&held.golden, "codex-same");
    assert!(answers.iter().all(|answer| *answer == (200, expected.clone())));
}

/// Every turn to read the store can be had while a history is read. A page that then needed one more would wait for ever.
#[tokio::test]
async fn nobody_has_the_store_while_a_history_is_read_or_asks_it_for_more_than_a_date() {
    for name in ["codex-same", "codex-broken"] {
        let mut held = Held::new();
        let turns = held.services.turns_to_read_the_store();
        let router = router_of(held.services);
        let question = question_about(&held.golden, name);
        let mut page = Box::pin(ask(&router, DETAIL, &question));
        let read = tokio::select! {
            read = next(&mut held.begun) => read,
            _ = &mut page => panic!("{name} did not wait for its history"),
        };
        let every_turn = turns.acquire_many(u32::try_from(MAX_STORE_READS).unwrap());
        let _every_turn = timeout(PATIENCE, every_turn).await.unwrap().unwrap();
        // It fails while anybody else has the store open for a read.
        let writer = Connection::open(held.store.path()).unwrap();
        writer.execute_batch("BEGIN EXCLUSIVE; ROLLBACK").unwrap();
        drop(read);
        assert_eq!(page.await, (200, answer_about(&held.golden, name)), "{name}");
    }
}

/// The date is the one of the store after the history was looked for.
#[tokio::test]
async fn a_session_that_is_gone_is_told_with_its_last_date_if_there_is_one() {
    let expected = answer_about(&golden(), "claude-gone");
    let mut undated = expected.clone();
    undated
        .as_object_mut()
        .unwrap()
        .shift_remove("lastReadFromLocalHistoryAt");
    let mut later = expected.clone();
    later["lastReadFromLocalHistoryAt"] = json!("2026-07-13T00:00:00.000Z");
    let dates = "UPDATE usage_rows SET last_seen_at = '2026-07-13T00:00:00.000Z'";
    for (change, expected) in [("", expected), (dates, later), ("DROP TABLE usage_rows", undated)] {
        let mut held = Held::new();
        let router = router_of(held.services);
        let question = question_about(&held.golden, "claude-gone");
        let change_store = async {
            let _read = next(&mut held.begun).await;
            held.store.alter(change);
        };
        let (answer, ()) = tokio::join!(ask(&router, DETAIL, &question), change_store);
        assert_eq!(answer, (200, expected), "{change}");
        held.told.assert(DETAIL, &json!({}), change);
    }
}

#[tokio::test]
async fn a_page_that_leaves_ends_its_read_and_leaves_its_turn_to_the_next() {
    let mut held = Held::new();
    let router = router_of(held.services);
    let mut pages = Vec::new();
    for name in ["codex-same", "claude-other"] {
        let question = question_about(&held.golden, name).to_string();
        let page = OnePage::asking(&router, DETAIL, &question).await;
        let read = next(&mut held.begun).await;
        assert_eq!(read.source_session_id, name);
        pages.push((page, read));
    }
    let question = question_about(&held.golden, "opencode-cost");
    let mut waiting = Box::pin(ask(&router, DETAIL, &question));
    let (page, given_up) = pages.remove(0);
    let next_begins = async {
        drop(page);
        timeout(PATIENCE, given_up.cancellation.cancelled()).await.unwrap();
        held.told.assert_each(1, DETAIL, &held.golden["abandoned"]).await;
        drop(given_up);
        next(&mut held.begun).await
    };
    let read = tokio::select! {
        read = next_begins => read,
        _ = &mut waiting => panic!("a third history was read beside the two"),
    };
    assert_eq!(read.source_session_id, "opencode-cost");
    assert!(!pages[0].1.cancellation.is_cancelled());
    drop(read);
    assert_eq!(waiting.await, (200, answer_about(&held.golden, "opencode-cost")));
}

#[tokio::test]
async fn a_server_that_stops_gives_up_its_reads_and_says_so() {
    let mut held = Held::new();
    let router = router_of(held.services);
    let question = question_about(&held.golden, "codex-same");
    let stop = async {
        let read = next(&mut held.begun).await;
        held.stopping.cancel();
        timeout(PATIENCE, read.cancellation.cancelled()).await.unwrap();
    };
    let (answer, ()) = tokio::join!(ask(&router, DETAIL, &question), stop);
    let failed = &held.golden["failed"];
    assert_eq!(
        (json!(answer.0), &answer.1),
        (failed["status"].clone(), &failed["answer"])
    );
    held.told.assert(DETAIL, failed, "a server that stops");
}
