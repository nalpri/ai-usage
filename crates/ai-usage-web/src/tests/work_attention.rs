//! What waits for somebody. `tests/golden/work-attention.js` says how the TypeScript application answered.

use std::time::Duration;

use axum::http::StatusCode;
use serde_json::Value;

use super::work_threads::{self, check_each};
use super::{Parts, Server, Store, answer_of, places};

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

/// A server that ends no read and closes no connection by itself before a test of these is over.
async fn patient_server(store: Store) -> Server {
    let parts = Parts {
        places: places(store.path()),
        idle: 10 * LONG_ENOUGH,
        longest_read: 10 * LONG_ENOUGH,
        ..Parts::default()
    };
    parts.serve().await.keeping(store)
}

/// Four reads of the store run at once. Those that nobody waits for any more make room for the others, long before their
/// own time is over.
#[tokio::test]
async fn open_work_that_nobody_waits_for_is_given_up() {
    let server = patient_server(endless_store()).await;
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
    // One that made room is enough for the reads above. All four have to for these.
    there_is_room_beside_three_reads(&server).await;
}

#[tokio::test]
async fn open_work_that_takes_long_leaves_room_for_the_other_reads() {
    there_is_room_beside_three_reads(&patient_server(endless_store()).await).await;
}

/// Asks for three reads that never end, and gets the answers of others meanwhile.
async fn there_is_room_beside_three_reads(server: &Server) {
    let mut others = Box::pin(async {
        for _ in 0..8 {
            let (status, _, body) = answer_of(server.post(JOBS, "{}").timeout(LONG_ENOUGH)).await;
            assert_eq!(status, StatusCode::OK, "{body}");
        }
    });
    let endless = (0..3).map(|_| Box::pin(server.post(ATTENTION, "{}").send()));
    tokio::select! {
        () = &mut others => {}
        (answer, ..) = futures_util::future::select_all(endless) => panic!("{answer:?}"),
    }
}
