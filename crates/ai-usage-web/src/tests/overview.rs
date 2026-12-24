//! The overview of a report. `tests/golden/overview.js` says how the TypeScript application answered.

use ai_usage_domain::json_output::{canonical, sha256_hex};
use serde_json::{Value, json};

use super::{Server, Store, answer_of};

const OVERVIEW: &str = "/api/v1/report/focusedOverview";

fn sessions() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/sessions.json")).unwrap()
}

#[tokio::test]
async fn overviews_are_those_of_the_typescript_application() {
    let sessions = sessions();
    let golden: Value = serde_json::from_str(include_str!("../../tests/golden/overview.json")).unwrap();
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
        let (status, _, body) = answer_of(server.post(OVERVIEW, question)).await;
        let context = format!("{about}: {question}");
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {body}");
        match exchange.get("answer") {
            Some(expected) => assert_eq!(canonical(&body), canonical(expected), "{context}"),
            None => assert_eq!(sha256_hex(&canonical(&body)), exchange["digest"], "{context}: {body}"),
        }
    }
}
