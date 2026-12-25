//! The list of tasks. `tests/golden/work-threads.js` says how the TypeScript application answered.

use std::collections::BTreeMap;

use ai_usage_domain::json_output::{canonical, sha256_hex};
use serde_json::{Map, Value, json};

use super::{Server, Store, answer_of};

const LIST: &str = "/api/v1/workThreads/list";
/// Stands for what a row does not have and the first one has.
const NONE: &str = "<none>";

/// Its rows in full. Each is written as what it has otherwise than the first one of its table.
fn golden() -> Value {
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

#[tokio::test]
async fn tasks_are_listed_as_the_typescript_application_lists_them() {
    let golden = golden();
    let mut server: Option<(Value, Server)> = None;
    for exchange in golden["exchanges"].as_array().unwrap() {
        let about = json!([exchange["store"], exchange["damage"], exchange["now"]]);
        if server.as_ref().is_none_or(|(served, _)| *served != about) {
            // Two of them leave rows that point at none.
            let damage = exchange["damage"].as_str().unwrap();
            let store = Store::new(&golden, exchange["store"].as_str().unwrap())
                .change(&format!("PRAGMA foreign_keys = OFF; BEGIN; {damage}; COMMIT"));
            server = Some((
                about.clone(),
                Server::at(exchange["now"].as_str().unwrap(), store).await,
            ));
        }
        let (_, server) = server.as_ref().unwrap();
        let question = exchange["question"].as_str().unwrap();
        let (status, _, body) = answer_of(server.post(LIST, question)).await;
        let context = format!("{about}: {question}");
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
        match exchange.get("answer") {
            Some(expected) => assert_eq!(canonical(&body), canonical(expected), "{context}"),
            None => {
                assert_eq!(canonical(&body).len(), exchange["bytes"], "{context}: {body}");
                assert_eq!(sha256_hex(&canonical(&body)), exchange["digest"], "{context}: {body}");
            }
        }
    }
}
