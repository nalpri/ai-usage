//! What a report says of one revision. The scripts in `tests/golden` that are called like the files say how the TypeScript
//! application answered.

use ai_usage_domain::json_output::{canonical, sha256_hex};
use rusqlite::Connection;
use serde_json::{Value, json};

use super::{Server, Store, answer_of};

fn sessions() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/sessions.json")).unwrap()
}

#[tokio::test]
async fn overviews_are_those_of_the_typescript_application() {
    answers_are_those_of(
        "/api/v1/report/focusedOverview",
        include_str!("../../tests/golden/overview.json"),
    )
    .await;
}

#[tokio::test]
async fn breakdowns_are_those_of_the_typescript_application() {
    answers_are_those_of(
        "/api/v1/report/focusedBreakdown",
        include_str!("../../tests/golden/breakdown.json"),
    )
    .await;
}

#[tokio::test]
async fn activity_is_counted_as_the_typescript_application_does() {
    answers_are_those_of(
        "/api/v1/report/activityRange",
        include_str!("../../tests/golden/activity.json"),
    )
    .await;
}

/// On this day the clocks of the zone go from one hour to three, and the TypeScript application refuses its own answer.
#[tokio::test]
async fn a_day_whose_hours_do_not_follow_each_other_is_refused() {
    let server = Server::of_zone("Antarctica/Troll", Store::new(&sessions(), "varied")).await;
    let of_day = |day: &str| {
        let selection = json!({ "harness": [], "machine": [], "origin": [], "range": format!("{day}..{day}") });
        answer_of(server.post("/api/v1/report/activityRange", selection.to_string()))
    };
    let (status, _, body) = of_day("2026-03-29").await;
    assert_eq!(status, 500, "{body}");
    assert_eq!(body["error"]["code"], "INTERNAL_SERVER_ERROR");
    assert_eq!(body["error"]["message"], "Output validation failed");
    let (status, _, body) = of_day("2026-10-25").await;
    assert_eq!((status.as_u16(), &body["ok"]), (200, &json!(true)));
}

async fn answers_are_those_of(operation: &str, golden: &str) {
    let sessions = sessions();
    let golden: Value = serde_json::from_str(golden).unwrap();
    let mut server: Option<(Value, Server)> = None;
    for exchange in golden["exchanges"].as_array().unwrap() {
        let about = json!([exchange["store"], exchange["change"]]);
        if server.as_ref().is_none_or(|(served, _)| *served != about) {
            let mut store = Store::new(&sessions, exchange["store"].as_str().unwrap());
            if let Some(name) = exchange["change"].as_str() {
                let changes = golden["changes"].as_array().unwrap();
                let change = changes.iter().find(|change| change["name"] == name).unwrap();
                // One of them is a row that points at none.
                let statement = change["statement"].as_str().unwrap();
                store = store.change(&format!("PRAGMA foreign_keys = OFF; {statement}"));
            }
            server = Some((about.clone(), Server::of(store).await));
        }
        let (_, server) = server.as_ref().unwrap();
        let question = exchange["question"].as_str().unwrap();
        let (status, _, body) = answer_of(server.post(operation, question)).await;
        let context = format!("{about}: {question}");
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
        match exchange.get("answer") {
            Some(expected) => assert_eq!(canonical(&body), canonical(expected), "{context}"),
            None => assert_eq!(sha256_hex(&canonical(&body)), exchange["digest"], "{context}: {body}"),
        }
    }
}

/// Copies the first Session that is `chosen`. `changed` says what a copy has in a column in place of what is copied, and
/// may name its `number`.
fn copy_a_session(connection: &Connection, chosen: &str, copies: u32, changed: fn(&str) -> Option<&'static str>) {
    let mut names = connection
        .prepare("SELECT name FROM pragma_table_info('served_report_rows')")
        .unwrap();
    let columns = names.query_map([], |row| row.get::<_, String>(0)).unwrap();
    let copied = columns.map(Result::unwrap).map(|column| match column.as_str() {
        "ordinal" => "number".to_owned(),
        "row_id" => "row_id || number".to_owned(),
        name => changed(name).map_or_else(|| name.to_owned(), str::to_owned),
    });
    let copied = copied.collect::<Vec<_>>().join(", ");
    connection
        .execute_batch(&format!(
            "WITH RECURSIVE numbers(number) AS (
              SELECT 1000 UNION ALL SELECT number + 1 FROM numbers WHERE number < 999 + {copies}
            )
            INSERT INTO served_report_rows
            SELECT {copied} FROM numbers, (SELECT * FROM served_report_rows WHERE {chosen} LIMIT 1);
            UPDATE served_report_revisions SET row_count = (SELECT COUNT(*) FROM served_report_rows)"
        ))
        .unwrap();
}

/// The names are compared here, and not by SQLite, when a letter is not one of ASCII. Together the lists have more values
/// than a report has Sessions.
#[tokio::test]
async fn a_value_is_found_among_more_of_them_than_a_request_may_keep() {
    let store = Store::new(&sessions(), "varied");
    let connection = Connection::open(store.path()).unwrap();
    copy_a_session(&connection, "campaign_root = 1", 26_000, |column| match column {
        "campaign_key" => Some("'campaign ' || number"),
        "campaign_label" => Some("'Campaign ' || number"),
        "project_key" => Some("'project ' || number || CASE number WHEN 26000 THEN ' É' ELSE '' END"),
        _ => None,
    });
    drop(connection);
    let server = Server::of(store).await;
    let question = json!({
        "partition": ["campaign", "project"],
        "partitionText": "00 é",
        "query": {
            "filters": { "fields": {}, "harness": [], "machine": [], "query": "" },
            "range": { "from": null, "to": null },
            "revision": "revision-current",
        },
    });
    let (_, _, body) = answer_of(server.post("/api/v1/report/focusedBreakdown", question.to_string())).await;
    let values = body["data"]["partitions"].as_array().unwrap();
    let keys: Vec<_> = values.iter().map(|value| (&value["parent"], &value["key"])).collect();
    assert_eq!(keys, [(&json!("campaign 26000"), &json!("project 26000 É"))]);
}

/// A request reads as many rows as the largest report has, and a few more.
#[tokio::test]
async fn a_campaign_with_half_of_a_large_report_is_read_once() {
    const COPIES: u32 = 26_000;
    let store = Store::new(&sessions(), "varied");
    let connection = Connection::open(store.path()).unwrap();
    // The longest campaign is one of those that cost the most. Its automated review has as many copies as it takes.
    let root = "SELECT ordinal FROM served_report_rows WHERE campaign_total_count > 1 AND campaign_root = 1 LIMIT 1";
    connection
        .execute_batch(&format!(
            "UPDATE served_report_rows
            SET cost_approx = 1e6, duration_ms = 1e12,
              row_json = json_set(json_remove(row_json, '$.modelSegments'), '$.costApprox', 1e6, '$.durationMs', 1e12)
            WHERE ordinal = ({root});
            UPDATE served_session_model_segments SET cost_approx = 1e6 WHERE ordinal = ({root})"
        ))
        .unwrap();
    let of_the_campaign = format!(
        "campaign_root = 0
        AND campaign_key = (SELECT campaign_key FROM served_report_rows WHERE ordinal = ({root}))"
    );
    copy_a_session(&connection, &of_the_campaign, COPIES, |_| None);
    drop(connection);
    let server = Server::of(store).await;
    let question = json!({
        "includeAdvanced": false,
        "query": {
            "filters": { "fields": {}, "harness": [], "machine": [], "query": "" },
            "range": { "from": null, "to": null },
            "revision": "revision-current",
        },
        "timeline": { "dimension": "harness", "granularity": "week" },
    });
    let (_, _, body) = answer_of(server.post("/api/v1/report/focusedOverview", question.to_string())).await;
    let longest = &body["data"]["view"]["records"]["longest"];
    assert!(longest["sessionCount"].as_u64() > Some(u64::from(COPIES)), "{body}");
    assert_eq!(*longest, body["data"]["view"]["topSessions"][0]);
}
