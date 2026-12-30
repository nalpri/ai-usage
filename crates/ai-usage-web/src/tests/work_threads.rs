//! The list of tasks, and one task by itself. `tests/golden/work-threads.js` says how the TypeScript application answered.

use std::collections::BTreeMap;

use ai_usage_domain::json_output::{canonical, sha256_hex};
use serde_json::{Map, Value, json};

use super::{Server, Store, answer_of};

const LIST: &str = "/api/v1/workThreads/list";
const DETAIL: &str = "/api/v1/workThreads/detail";
/// Stands for what a row does not have and the first one has.
const NONE: &str = "<none>";

/// Its rows in full. Each is written as what it has otherwise than the first one of its table.
pub(super) fn golden() -> Value {
    let mut golden: Value = serde_json::from_str(include_str!("../../tests/golden/work-threads.json")).unwrap();
    let mut first: BTreeMap<String, Map<String, Value>> = BTreeMap::new();
    for row in golden["rows"].as_array_mut().unwrap() {
        let changes = row["row"].as_object().unwrap().clone();
        let table = json!([row["store"], row["table"]]).to_string();
        let mut full = first.entry(table).or_insert_with(|| changes.clone()).clone();
        merge(&mut full, changes);
        row["columns"] = full.keys().cloned().collect();
        row["row"] = full
            .into_values()
            .map(|value| {
                if value.is_object() {
                    json!(value.to_string())
                } else {
                    value
                }
            })
            .collect();
    }
    golden
}

fn merge(full: &mut Map<String, Value>, changes: Map<String, Value>) {
    for (name, change) in changes {
        match (full.get_mut(&name), change) {
            (Some(Value::Object(held)), Value::Object(change)) => merge(held, change),
            (_, change) if change == NONE => {
                full.remove(&name);
            }
            (_, change) => {
                full.insert(name, change);
            }
        }
    }
}

/// A server whose store is changed as this item says, at its moment.
async fn server_of(golden: &Value, item: &Value) -> Server {
    // Some of the changes leave rows that point at none.
    let damage = item["damage"].as_str().unwrap();
    let store = Store::new(golden, item["store"].as_str().unwrap())
        .change(&format!("PRAGMA foreign_keys = OFF; BEGIN; {damage}; COMMIT"));
    Server::at(item["now"].as_str().unwrap(), store).await
}

async fn check(server: &Server, path: &str, exchange: &Value, about: &Value) {
    let question = exchange["question"].as_str().unwrap();
    let (status, _, body) = answer_of(server.post(path, question)).await;
    let context = format!("{about}: {question}");
    server.told.assert(path, exchange, &context);
    assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
    assert_answer(&canonical(&body), exchange, &context);
}

/// `exchange` is an answer of `tests/golden`, which has the digest of one that is long.
pub(super) fn assert_answer(told: &str, exchange: &Value, context: &str) {
    match exchange.get("answer") {
        Some(expected) => assert_eq!(told, canonical(expected), "{context}"),
        None => {
            assert_eq!(told.len(), exchange["bytes"], "{context}: {told}");
            assert_eq!(sha256_hex(told), exchange["digest"], "{context}: {told}");
        }
    }
}

/// Asks each question of a store with the rows of `golden`, changed as the exchange says, at its moment.
pub(super) async fn check_each(golden: &Value, path: &str, exchanges: &Value) {
    let mut server: Option<(Value, Server)> = None;
    for exchange in exchanges.as_array().unwrap() {
        let about = json!([exchange["store"], exchange["damage"], exchange["now"]]);
        if server.as_ref().is_none_or(|(served, _)| *served != about) {
            server = Some((about.clone(), server_of(golden, exchange).await));
        }
        check(&server.as_ref().unwrap().1, path, exchange, &about).await;
    }
}

#[tokio::test]
async fn tasks_are_listed_as_the_typescript_application_lists_them() {
    let golden = golden();
    check_each(&golden, LIST, &golden["exchanges"]).await;
}

#[tokio::test]
async fn a_task_by_itself_is_read_as_the_typescript_application_reads_it() {
    let golden = golden();
    for seen in golden["seen"].as_array().unwrap() {
        let about = json!([seen["store"], seen["damage"], seen["now"]]);
        let server = server_of(&golden, seen).await;
        for answer in seen["answers"].as_array().unwrap() {
            check(&server, DETAIL, answer, &about).await;
        }
    }
}
