//! What a person does to a task. `tests/golden/work-commands.js` says what the TypeScript application makes of each command,
//! and what it answers for each engine.

use std::time::Duration;

use axum::http::{Method, StatusCode};
use serde_json::{Value, json};
use tokio::time::timeout;

use super::engine::{Engine, SHORT, succeeded};
use super::{Server, answer_of};

const COMMAND: &str = "/api/v1/workThreads/command";
const COMMAND_ID: &str = "10000000-0000-4000-8000-000000000001";
/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(20);

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/work-commands.json")).unwrap()
}

/// As a page of this server sends it.
fn sending(server: &Server, body: &str) -> reqwest::RequestBuilder {
    server.post(COMMAND, body.to_owned()).header("origin", &server.origin)
}

fn sent(input: &Value) -> (Method, String, Value) {
    let command = json!({ "command": "work-thread", "input": input });
    (Method::POST, "/v1/commands".to_owned(), command)
}

#[tokio::test]
async fn a_command_goes_to_the_engine_as_from_the_typescript_application() {
    let done = json!({ "applied": true, "followRevision": 2, "ok": true, "threadId": null });
    let mut refused = 0;
    for question in golden()["questions"].as_array().unwrap() {
        let body = question["body"].as_str().unwrap();
        let engine = Engine::ending(succeeded(&json!({ "kind": "work-thread", "result": done })));
        let (server, _directory) = engine.server().await;
        let (status, _, answer) = answer_of(sending(&server, body)).await;
        if question["answer"].is_null() {
            assert_eq!((status, &answer), (StatusCode::OK, &done), "{body}");
            let as_asked = || serde_json::from_str(body).unwrap();
            let input = question.get("input").cloned().unwrap_or_else(as_asked);
            assert_eq!(engine.asked(), [sent(&input)], "{body}");
            let told = json!([["web.rpc", "success", null, { "transport": "mutation" }, []]]);
            server.told.assert(COMMAND, &json!({ "events": told }), body);
        } else {
            assert_eq!(
                (json!(status.as_u16()), &answer),
                (question["status"].clone(), &question["answer"]),
                "{body}"
            );
            assert_eq!(engine.asked(), [], "{body}");
            server.told.assert(COMMAND, question, body);
            refused += 1;
        }
    }
    assert!(refused > 90, "{refused}");
}

#[tokio::test]
async fn a_person_is_told_what_came_of_a_command_as_in_the_typescript_application() {
    let golden = golden();
    let questions = golden["questions"].as_array().unwrap();
    let is_rename = |question: &&Value| question["body"].as_str().unwrap().contains(r#""op":"rename""#);
    let body = questions.iter().find(is_rename).unwrap()["body"].as_str().unwrap();
    for exchange in golden["engines"].as_array().unwrap() {
        let engine = Engine::of(exchange);
        let (server, _directory) = engine.server().await;
        let (status, _, answer) = answer_of(sending(&server, body)).await;
        let name = exchange["name"].as_str().unwrap();
        assert_eq!(
            (json!(status.as_u16()), &answer),
            (exchange["status"].clone(), &exchange["answer"]),
            "{name}"
        );
        assert_eq!(json!(!engine.asked().is_empty()), exchange["isAsked"], "{name}");
        server.told.assert(COMMAND, exchange, name);
    }
}

/// The server asks for the events of the engine before it sends a command, and the page may leave in between.
#[tokio::test]
async fn a_command_whose_page_left_before_the_engine_took_it_is_done_all_the_same() {
    let engine = Engine::ending(None);
    engine.is_silent.send_replace(true);
    let (server, _directory) = engine.server().await;
    let input = json!({ "commandId": COMMAND_ID, "note": null, "op": "set-note", "threadId": COMMAND_ID });
    let page = tokio::spawn(sending(&server, &input.to_string()).send());
    let mut followed = engine.is_followed.subscribe();
    let is_followed = timeout(LONGEST, followed.wait_for(|is_followed| *is_followed)).await;
    assert!(*is_followed.unwrap().unwrap());
    page.abort();
    let left = json!([["web.rpc", "interrupted", null, { "transport": "mutation" }, []]]);
    server.told.assert_each(1, COMMAND, &json!({ "events": left })).await;
    assert_eq!(engine.asked(), []);

    engine.is_silent.send_replace(false);
    let mut asked = engine.asked.subscribe();
    let asked = timeout(LONGEST, asked.wait_for(|asked| !asked.is_empty())).await;
    assert_eq!(*asked.unwrap().unwrap(), [sent(&input)]);
    is_not_taken_back(&engine).await;
}

#[tokio::test]
async fn a_command_whose_page_left_is_not_taken_back() {
    let engine = Engine::ending(None);
    let (server, _directory) = engine.server().await;
    let body = json!({ "commandId": COMMAND_ID, "note": null, "op": "set-note", "threadId": COMMAND_ID }).to_string();
    let page = tokio::spawn(sending(&server, &body).send());
    let mut under_way = engine.under_way.subscribe();
    let known = timeout(LONGEST, under_way.wait_for(Option::is_some)).await;
    assert!(known.unwrap().unwrap().is_some());
    page.abort();
    is_not_taken_back(&engine).await;
}

/// A rename whose page left is taken back at once.
async fn is_not_taken_back(engine: &Engine) {
    let mut taken_back = engine.taken_back.subscribe();
    timeout(SHORT * 2, taken_back.wait_for(Option::is_some))
        .await
        .unwrap_err();
    assert_eq!(engine.asked().len(), 1);
}
