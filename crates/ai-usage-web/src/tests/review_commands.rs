//! What a person has the engine do with reviews, with their routing and with delegations.
//! `tests/golden/review-commands.js` says what command the TypeScript application makes of each request, and what it answers
//! for each output and for each engine.

use std::iter;
use std::time::Duration;

use ai_usage_control::client::Timing;
use ai_usage_domain::json_output::stringify;
use axum::http::{Method, StatusCode};
use serde_json::{Map, Value, json};
use tokio::time::{Instant, timeout};

use super::engine::{Engine, succeeded};
use super::{Server, answer_of, code_of};

/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(60);

/// The items of a part of the golden file.
fn golden(part: &str) -> Vec<Value> {
    let mut golden: Value = serde_json::from_str(include_str!("../../tests/golden/review-commands.json")).unwrap();
    serde_json::from_value(golden[part].take()).unwrap()
}

/// The usual request of each operation, with those of the items that are of the same one.
fn by_operation(items: &[Value]) -> Vec<(Value, Vec<&Value>)> {
    let of = |usual: Value| {
        let is_of_it = |item: &&Value| item["operation"] == usual["operation"];
        let items: Vec<&Value> = items.iter().filter(is_of_it).collect();
        assert!(!items.is_empty(), "{}", usual["operation"]);
        (usual, items)
    };
    golden("usual").into_iter().map(of).collect()
}

fn path_of(item: &Value) -> String {
    format!("/api/v1/{}", item["operation"].as_str().unwrap())
}

/// In a text, `~` stands for so many copies of another one, and `%` in that one for the number of the copy.
fn filled(text: &str, fill: &Value) -> String {
    let Some(count) = fill["count"].as_u64() else {
        return text.to_owned();
    };
    let copy = fill["text"].as_str().unwrap();
    let copies: String = (0..count).map(|index| copy.replace('%', &index.to_string())).collect();
    text.replacen('~', &copies, 1)
}

/// The text of a command as this client writes it: like the other one, but for the name of the command. It comes first
/// here, and there in the order of the alphabet.
fn command_of(text: &str) -> String {
    let mut others: Map<String, Value> = serde_json::from_str(text).unwrap();
    assert_eq!(stringify(&Value::Object(others.clone())), text);
    let name = others.shift_remove("command").unwrap();
    let command = iter::once(("command".to_owned(), name)).chain(others).collect();
    stringify(&Value::Object(command))
}

/// As a page of this server asks, with the status and the answer. No connection is kept: the server closes one that is idle,
/// and that may be when the next question comes.
async fn ask(server: &Server, path: &str, body: String) -> (Value, Value) {
    let request = server.post(path, body).header("origin", &server.origin);
    let (status, _, answer) = answer_of(request.header("connection", "close")).await;
    (json!(status.as_u16()), answer)
}

fn told_of(exchange: &Value) -> (Value, Value) {
    (exchange["status"].clone(), exchange["answer"].clone())
}

/// Waits until the server asked this engine for its events, as it does first, and then for a command if it is to have one.
async fn reached(engine: &Engine, is_asked: bool) {
    let mut followed = engine.is_followed.subscribe();
    let mut under_way = engine.under_way.subscribe();
    let is_there = async {
        assert!(*followed.wait_for(|is_followed| *is_followed).await.unwrap());
        if is_asked {
            assert!(under_way.wait_for(Option::is_some).await.unwrap().is_some());
        }
    };
    timeout(LONGEST, is_there).await.unwrap();
}

/// Nothing was asked of it but to do its commands.
fn took_nothing_back(engine: &Engine) -> bool {
    engine.asked().iter().all(|(method, ..)| *method == Method::POST)
}

#[tokio::test]
async fn a_request_becomes_the_command_of_the_typescript_application_or_none() {
    for (usual, questions) in by_operation(&golden("questions")) {
        let path = path_of(&usual);
        let engine = Engine::ending(succeeded(&usual["output"]));
        let (server, _directory) = engine.server().await;
        let mut refused = 0;
        for question in iter::once(&usual).chain(questions) {
            let body = question["body"].as_str();
            let body = body.map_or_else(|| usual["request"].to_string(), |body| filled(body, &question["fill"]));
            let context = format!("{path} {}", question["body"]);
            let told = ask(&server, &path, body).await;
            let sent = engine.take_texts();
            if let Some(command) = question["command"].as_str() {
                assert_eq!(told, (json!(200), usual["answer"].clone()), "{context}");
                assert_eq!(sent, [command_of(&filled(command, &question["fill"]))], "{context}");
                server.told.assert(&path, &usual, &context);
            } else {
                assert_eq!(told, told_of(question), "{context}");
                assert_eq!(sent, [""; 0], "{context}");
                server.told.assert(&path, question, &context);
                refused += 1;
            }
        }
        assert!(refused > 15, "{path}: {refused}");
        assert!(took_nothing_back(&engine), "{path}");
    }
}

#[tokio::test]
async fn a_page_is_told_what_the_engine_says_as_in_the_typescript_application() {
    for (usual, outputs) in by_operation(&golden("outputs")) {
        let path = path_of(&usual);
        let engine = Engine::ending(None);
        let (server, _directory) = engine.server().await;
        for exchange in outputs {
            let mut output = usual["output"].clone();
            for (place, value) in exchange["changes"].as_object().unwrap() {
                let (within, name) = place.rsplit_once('/').unwrap();
                let within = output.pointer_mut(within).unwrap().as_object_mut().unwrap();
                within.insert(name.to_owned(), value.clone());
            }
            engine.end.send_replace(succeeded(&output));
            let told = ask(&server, &path, usual["request"].to_string()).await;
            let context = format!("{path} {}", exchange["changes"]);
            assert_eq!(told, told_of(exchange), "{context}");
            assert_eq!(engine.take_texts().len(), 1, "{context}");
            server.told.assert(&path, exchange, &context);
        }
    }
}

#[tokio::test]
async fn a_page_is_told_that_nothing_is_known_of_its_command_as_in_the_typescript_application() {
    for (usual, engines) in by_operation(&golden("engines")) {
        let path = path_of(&usual);
        for exchange in engines {
            let engine = Engine::of(exchange);
            let (server, _directory) = engine.server().await;
            let told = ask(&server, &path, usual["request"].to_string()).await;
            let context = format!("{path}: {}", exchange["name"]);
            assert_eq!(told, told_of(exchange), "{context}");
            assert_eq!(json!(engine.take_texts().len() == 1), exchange["isAsked"], "{context}");
            server.told.assert(&path, exchange, &context);
        }
    }
}

/// A page waits for its engine for five minutes, whether it is not there yet or never said what came of the command. The
/// clock leaps over them once nobody finds the engine any more.
#[tokio::test]
async fn a_page_that_waited_for_its_engine_in_vain_is_told_so_as_in_the_typescript_application() {
    for (usual, waits) in by_operation(&golden("waits")) {
        let path = path_of(&usual);
        assert_eq!(waits.len(), 2, "{path}");
        for (exchange, is_asked) in waits.into_iter().zip([false, true]) {
            let context = format!("{path}: {}", exchange["name"]);
            assert_eq!(exchange["isAsked"], is_asked, "{context}");
            let engine = Engine {
                timing: Timing::default(),
                ..Engine::ending(None)
            };
            engine.is_silent.send_replace(!is_asked);
            let (server, directory) = engine.server().await;
            let request = server.post(&path, usual["request"].to_string());
            let start = Instant::now();
            let page = tokio::spawn(answer_of(request.header("origin", &server.origin)));
            reached(&engine, is_asked).await;
            drop(directory);
            tokio::time::pause();
            let (status, _, answer) = page.await.unwrap();
            assert_eq!(start.elapsed().as_secs() / 60, 5, "{context}");
            tokio::time::resume();
            assert_eq!((json!(status.as_u16()), answer), told_of(exchange), "{context}");
            assert_eq!(engine.take_texts().len(), usize::from(is_asked), "{context}");
            server.told.assert(&path, exchange, &context);
        }
    }
}

/// The server asks for the events of the engine before it sends a command. A page that leaves by then sends none, and one
/// that leaves later takes it back.
#[tokio::test]
async fn a_command_whose_page_left_is_taken_back_as_in_the_typescript_application() {
    for (usual, leaving) in by_operation(&golden("leaving")) {
        let path = path_of(&usual);
        for is_early in [true, false] {
            let engine = Engine::ending(None);
            engine.is_silent.send_replace(is_early);
            let (server, _directory) = engine.server().await;
            let request = server.post(&path, usual["request"].to_string());
            let page = tokio::spawn(request.header("origin", &server.origin).send());
            reached(&engine, !is_early).await;
            page.abort();
            server.told.assert_each(1, &path, leaving[0]).await;

            if is_early {
                engine.is_silent.send_replace(false);
                // Whoever would still send it listens to the engine first.
                timeout(LONGEST, engine.is_left.cancelled()).await.unwrap();
                assert_eq!(engine.asked(), [], "{path}");
            } else {
                assert_eq!(leaving[0]["isTakenBack"], true, "{path}");
                let mut taken_back = engine.taken_back.subscribe();
                let taken_back = timeout(LONGEST, taken_back.wait_for(Option::is_some)).await;
                assert_eq!(*taken_back.unwrap().unwrap(), *engine.under_way.borrow(), "{path}");
                assert_eq!(engine.take_texts().len(), 1, "{path}");
            }
        }
    }
}

/// The other application sends the half to its engine as it is. Here it reads as U+FFFD, so what would name a folder, an
/// account or a rule is refused, and so is a U+FFFD that somebody wrote.
#[tokio::test]
async fn half_of_a_character_names_nothing_for_the_engine() {
    let halves = golden("halves");
    let (mut unread, mut unwritten, mut passed) = (0, 0, 0);
    for usual in golden("usual") {
        let path = path_of(&usual);
        let engine = Engine::ending(succeeded(&usual["output"]));
        let (server, _directory) = engine.server().await;
        for half in halves.iter().filter(|half| half["operation"] == usual["operation"]) {
            let (place, body) = (half["place"].as_str().unwrap(), half["body"].as_str().unwrap());
            let steps: Vec<&str> = place.split('/').skip(1).collect();
            for body in [body.to_owned(), body.replace("\\ud800", "\u{fffd}")] {
                let (status, answer) = ask(&server, &path, body).await;
                let sent = engine.take_texts();
                let context = format!("{path} {place}");
                if place == "/candidateId" || place == "/checkoutPath" || steps[0] == "target" {
                    let message = "Expected a name without U+FFFD, which is also what half of a character reads as";
                    let issue = json!({ "path": steps, "message": message });
                    assert_eq!(status, 400, "{context}");
                    assert_eq!(answer["error"]["data"], json!({ "issues": [issue] }), "{context}");
                    assert_eq!(sent, [""; 0], "{context}");
                    unread += 1;
                } else if steps.len() > 1 {
                    let section = match steps[0] {
                        "delegation" => "delegation".to_owned(),
                        list => format!("routing.{list}"),
                    };
                    let reason = "holds U+FFFD or half of a character, so that two of its names may be read as one";
                    let data = json!({
                        "issues": [{ "path": section, "reason": reason }],
                        "reason": "invalid-configuration",
                    });
                    assert_eq!((status, code_of(&answer)), (json!(500), "InvalidInput"), "{context}");
                    assert_eq!(answer["error"]["data"], data, "{context}");
                    assert_eq!(sent, [""; 0], "{context}");
                    unwritten += 1;
                } else {
                    let command = half["command"].as_str().unwrap().replace("\\ud800", "\u{fffd}");
                    assert_eq!((status, answer), (json!(200), usual["answer"].clone()), "{context}");
                    assert_eq!(sent, [command_of(&command)], "{context}");
                    passed += 1;
                }
            }
        }
    }
    assert_eq!((unread, unwritten, passed), (16, 10, 10));
}

#[tokio::test]
async fn only_a_page_of_this_server_has_the_engine_do_something() {
    let demo = Server::of_demo().await;
    for usual in golden("usual") {
        let path = path_of(&usual);
        let engine = Engine::ending(succeeded(&usual["output"]));
        let (server, _directory) = engine.server().await;
        let request = || server.post(&path, usual["request"].to_string());
        for (request, code) in [
            (request(), "CsrfRejected"),
            (request().header("sec-fetch-site", "none"), "CsrfRejected"),
            (request().header("sec-fetch-site", "cross-site"), "CrossOriginRequest"),
            (request().header("origin", "http://127.0.0.1:1"), "CrossOriginRequest"),
        ] {
            let (status, _, answer) = answer_of(request).await;
            assert_eq!((status, code_of(&answer)), (StatusCode::FORBIDDEN, code), "{path}");
        }
        assert_eq!(engine.asked(), [], "{path}");
        let answered = ask(&demo, &path, usual["request"].to_string()).await;
        assert_eq!(answered, (json!(404), json!("")), "{path}");
    }
}
