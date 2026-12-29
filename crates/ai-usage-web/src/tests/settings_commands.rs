//! What a page changes in the configuration of the home: the names of campaigns and the project groups.
//! `tests/golden/settings-commands.js` says what the TypeScript application makes of each request, and what it answers for
//! each engine.

use std::path::Path;
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use axum::http::{Method, StatusCode};
use reqwest::RequestBuilder;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::time::timeout;

use super::campaign::{save, text_of};
use super::engine::{Engine, SHORT, succeeded};
use super::{Server, answer_of};

const NAMING: &str = "/api/v1/campaign/setLabelOverride";
const SAVING: &str = "/api/v1/projectGroup/save";
/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(20);

fn golden(part: &str) -> Vec<Value> {
    let mut golden: Value = serde_json::from_str(include_str!("../../tests/golden/settings-commands.json")).unwrap();
    serde_json::from_value(golden[part].take()).unwrap()
}

/// In a body, `~` stands for so many copies of a text, and `%` in that text for the number of the copy.
fn body_of(question: &Value) -> String {
    let body = question["body"].as_str().unwrap();
    let Some(count) = question["fill"]["count"].as_u64() else {
        return body.to_owned();
    };
    let text = question["fill"]["text"].as_str().unwrap();
    let copies: String = (0..count).map(|index| text.replace('%', &index.to_string())).collect();
    body.replace('~', &copies)
}

/// As a page of this server sends it.
fn sending(server: &Server, path: &str, body: String) -> RequestBuilder {
    server.post(path, body).header("origin", &server.origin)
}

/// The commands that the engine was sent. One that was never sent is taken back too.
fn sent(engine: &Engine) -> Vec<Value> {
    let mut asked = engine.asked();
    asked.retain(|(method, ..)| method != Method::DELETE);
    asked.into_iter().map(|(.., command)| command).collect()
}

/// A home whose file names one campaign, and what is told of it. The engine is played, so it says the same at all times.
fn named_home() -> (TempDir, ConfigFiles, Value) {
    let home = TempDir::new().unwrap();
    let files = ConfigFiles::new(home.path(), Path::new("/no-installation"));
    let named = json!({ "campaignLabelOverrides": [{ "campaignKey": "one", "label": "As the file has it" }] });
    save(&files, &named.to_string());
    (home, files, named)
}

#[tokio::test]
async fn a_change_goes_to_the_engine_as_from_the_typescript_application() {
    let (_home, configuration, named) = named_home();
    let of_naming = json!({ "command": "set-campaign-label-override" });
    for (part, path, command, done) in [
        ("namings", NAMING, of_naming, named),
        ("savings", SAVING, json!({}), json!({ "accepted": true })),
    ] {
        let mut refused = 0;
        for question in golden(part) {
            let context = question["body"].as_str().unwrap();
            let body = body_of(&question);
            let engine = Engine {
                configuration: configuration.clone(),
                ..Engine::ending(succeeded(&json!({ "kind": "none" })))
            };
            let (server, _directory) = engine.server().await;
            let (status, _, answer) = answer_of(sending(&server, path, body.clone())).await;
            if question["answer"].is_null() {
                assert_eq!((status, &answer), (StatusCode::OK, &done), "{context}");
                let as_asked = || {
                    let mut command = command.clone();
                    let request: Value = serde_json::from_str(&body).unwrap();
                    command
                        .as_object_mut()
                        .unwrap()
                        .extend(request.as_object().unwrap().clone());
                    command
                };
                let expected = question.get("command").cloned().unwrap_or_else(as_asked);
                assert_eq!(sent(&engine), [expected], "{context}");
                let told = json!([["web.rpc", "success", null, { "transport": "mutation" }, []]]);
                server.told.assert(path, &json!({ "events": told }), context);
                continue;
            }
            refused += 1;
            assert_eq!(
                (json!(status.as_u16()), &answer),
                (question["status"].clone(), &question["answer"]),
                "{context}"
            );
            assert_eq!(sent(&engine), Vec::<Value>::new(), "{context}");
            // The log has no name of its own for a command that no engine can be sent.
            if question["events"][0][2]["tag"] != "UsageEngineContractError" {
                server.told.assert(path, &question, context);
            }
        }
        assert!(refused > 25, "{refused} {part}");
    }
}

#[tokio::test]
async fn a_page_is_told_what_came_of_its_change_as_in_the_typescript_application() {
    let (_home, configuration, _) = named_home();
    for (part, engines, path) in [
        ("namings", "namingEngines", NAMING),
        ("savings", "savingEngines", SAVING),
    ] {
        let body = body_of(&golden(part)[0]);
        for mut exchange in golden(engines) {
            let engine = Engine {
                configuration: configuration.clone(),
                ..Engine::of(&exchange)
            };
            let (server, _directory) = engine.server().await;
            let (status, _, answer) = answer_of(sending(&server, path, body.clone())).await;
            let context = format!("{path}: {}", exchange["name"]);
            assert_eq!(
                (json!(status.as_u16()), &answer),
                (exchange["status"].clone(), &exchange["answer"]),
                "{context}"
            );
            assert_eq!(json!(!sent(&engine).is_empty()), exchange["isAsked"], "{context}");
            // The log names what the engine said, and the application what it makes of that. The code is the same.
            let error = &mut exchange["events"][0][2];
            if error["tag"] == "ReportRpcServiceError" {
                error["tag"] = json!("UsageEngineCommandCompletionError");
            }
            server.told.assert(path, &exchange, &context);
        }
    }
}

#[tokio::test]
async fn names_are_those_that_the_file_has_once_the_engine_is_done() {
    for exchange in golden("namingFiles") {
        let home = TempDir::new().unwrap();
        let configuration = ConfigFiles::new(home.path(), Path::new("/no-installation"));
        if let Some(text) = text_of(&exchange) {
            save(&configuration, &text);
        }
        let engine = Engine {
            configuration,
            ..Engine::ending(succeeded(&json!({ "kind": "none" })))
        };
        let (server, _directory) = engine.server().await;
        let body = body_of(&golden("namings")[0]);
        let (status, _, answer) = answer_of(sending(&server, NAMING, body)).await;
        let context = exchange["name"].as_str().unwrap();
        assert_eq!(
            (json!(status.as_u16()), &answer),
            (exchange["status"].clone(), &exchange["answer"]),
            "{context}"
        );
        assert_eq!(sent(&engine).len(), 1, "{context}");
        server.told.assert(NAMING, &exchange, context);
    }
}

/// The server asks for the events of the engine before it sends a command. A page that leaves by then sends none, and one
/// that leaves later takes it back.
#[tokio::test]
async fn a_change_whose_page_left_is_taken_back() {
    for (part, path) in [("namings", NAMING), ("savings", SAVING)] {
        for is_early in [true, false] {
            let engine = Engine::ending(None);
            engine.is_silent.send_replace(is_early);
            let (server, _directory) = engine.server().await;
            let page = tokio::spawn(sending(&server, path, body_of(&golden(part)[0])).send());
            let mut followed = engine.is_followed.subscribe();
            let mut under_way = engine.under_way.subscribe();
            let is_there = async {
                assert!(*followed.wait_for(|is_followed| *is_followed).await.unwrap());
                if !is_early {
                    assert!(under_way.wait_for(Option::is_some).await.unwrap().is_some());
                }
            };
            timeout(LONGEST, is_there).await.unwrap();
            page.abort();
            let left = json!([["web.rpc", "interrupted", null, { "transport": "mutation" }, []]]);
            server.told.assert_each(1, path, &json!({ "events": left })).await;

            if is_early {
                engine.is_silent.send_replace(false);
                timeout(SHORT * 2, under_way.wait_for(Option::is_some))
                    .await
                    .unwrap_err();
                assert_eq!(sent(&engine), Vec::<Value>::new(), "{path}");
            } else {
                let mut taken_back = engine.taken_back.subscribe();
                let taken_back = timeout(LONGEST, taken_back.wait_for(Option::is_some)).await;
                assert_eq!(*taken_back.unwrap().unwrap(), *under_way.borrow(), "{path}");
                assert_eq!(sent(&engine).len(), 1, "{path}");
            }
        }
    }
}
