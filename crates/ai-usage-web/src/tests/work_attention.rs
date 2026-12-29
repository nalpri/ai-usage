//! What waits for somebody. `tests/golden/work-attention.js` says how the TypeScript application answered.

use std::time::Duration;

use axum::http::StatusCode;
use rusqlite::Connection;
use serde_json::Value;

use super::work_threads::{self, check_each};
use super::{Server, Store, answer_of, reader};

const ATTENTION: &str = "/api/v1/work/attention";
const JOBS: &str = "/api/v1/delegation/jobs";
/// More than any machine takes for a read of these small stores.
const LONG_ENOUGH: Duration = Duration::from_secs(60);

#[tokio::test]
async fn open_work_is_told_as_the_typescript_application_tells_it() {
    let golden: Value = serde_json::from_str(include_str!("../../tests/golden/work-attention.json")).unwrap();
    check_each(&work_threads::golden(), ATTENTION, &golden["exchanges"]).await;
}

/// A store whose checkouts never end.
fn endless_store() -> Store {
    Store::new(&work_threads::golden(), "work-more").change(
        "DROP TABLE checkout_status_observations;
         CREATE VIEW checkout_status_observations AS
           WITH RECURSIVE counted(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counted)
           SELECT n AS id, n AS machine_id, n AS checkout_path, n AS observed_at, n AS outcome, n AS branch, n AS dirty,
             n AS ahead, n AS behind, n AS last_commit_at, n AS staged_count, n AS modified_count, n AS untracked_count
           FROM counted WHERE random() IS NULL;",
    )
}

/// Four reads of the store run at once. Those that nobody waits for any more make room for the others, long before their
/// own time is over.
#[tokio::test]
async fn open_work_that_nobody_waits_for_is_given_up() {
    let store = endless_store();
    let path = store.path();
    let server = Server::start_with(path.clone(), reader("http://127.0.0.1:1/", || 0), 10 * LONG_ENOUGH).await;
    let server = server.keeping(store);
    let ask = || server.post(ATTENTION, "{}").timeout(Duration::from_millis(500)).send();
    let asked_and_left = async {
        let mut given_up = 0;
        // On a slow machine some of them leave before the server has them, so others come after them.
        while given_up < 4 {
            for left in futures_util::future::join_all((0..4).map(|_| ask())).await {
                assert!(left.unwrap_err().is_timeout());
            }
            let (status, _, body) = answer_of(server.post(JOBS, "{}")).await;
            assert_eq!(status, StatusCode::OK, "{body}");
            let events = server.told.take();
            given_up += events.iter().filter(|event| event["outcome"] == "interrupted").count();
        }
    };
    tokio::time::timeout(LONG_ENOUGH, asked_and_left).await.unwrap();
    // One of the four is enough for the other reads. This lock is only given once none of them reads any more.
    let all_ended = tokio::task::spawn_blocking(move || {
        let connection = Connection::open(path).unwrap();
        connection.busy_timeout(LONG_ENOUGH).unwrap();
        connection.execute_batch("BEGIN EXCLUSIVE; ROLLBACK")
    });
    all_ended.await.unwrap().unwrap();
}

#[tokio::test]
async fn open_work_that_takes_long_leaves_room_for_the_other_reads() {
    let server = Server::of(endless_store()).await;
    let mut others = Box::pin(async {
        for _ in 0..8 {
            let (status, _, body) = answer_of(server.post(JOBS, "{}").timeout(LONG_ENOUGH)).await;
            assert_eq!(status, StatusCode::OK, "{body}");
        }
    });
    let endless = futures_util::future::join_all((0..3).map(|_| server.post(ATTENTION, "{}").send()));
    tokio::select! {
        () = &mut others => {}
        answers = endless => panic!("{answers:?}"),
    }
}
