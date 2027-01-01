//! A demo. `tests/golden` says what the one of the TypeScript application does: `demo.js` where each address leads, and
//! `demo-tasks.js` what is answered about the tasks.

use std::collections::HashSet;

use ai_usage_domain::json_output::canonical;

use super::work_threads::assert_answer;
use super::*;

const COMMAND: &str = "/api/v1/workThreads/command";

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/demo.json")).unwrap()
}

/// Each address gets there what it gets from the TypeScript server, whatever method asks for it.
#[tokio::test]
async fn a_demo_leads_from_each_address_where_the_other_one_does() {
    let pages = directory_of_demo_pages().unwrap();
    let server = Server::of_demo_pages(&pages).await;
    for route in golden()["routes"].as_array().unwrap() {
        let address = route["address"].as_str().unwrap();
        let decision = route["decision"].as_str().unwrap();
        let mut addresses = vec![address.to_owned()];
        if let Some(operation) = address.strip_prefix("/rpc") {
            addresses.push(format!("/api/v1{operation}"));
        }
        for (address, method) in addresses
            .iter()
            .flat_map(|address| [(address, Method::GET), (address, Method::POST)])
        {
            let (status, headers, body) = answer_of(server.request(method.clone(), address)).await;
            let location = headers.get("location").map(|location| location.to_str().unwrap());
            if decision == "redirect-report" {
                assert_eq!((status.as_u16(), location), (307, Some("/")), "{method} {address}");
            } else if decision == "not-found" || address.starts_with("/rpc/") {
                assert_eq!((status.as_u16(), body), (404, json!("")), "{method} {address}");
                assert_eq!(headers["cache-control"], "no-store", "{method} {address}");
            } else if address.starts_with("/api/v1/") {
                let refused = if method == Method::GET { 405 } else { 403 };
                assert_eq!(status.as_u16(), refused, "{method} {address}");
            } else if method == Method::GET {
                assert_eq!((location, body), (None, json!("shell.html plain")), "{address}");
            }
        }
    }
}

fn tasks() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/demo-tasks.json")).unwrap()
}

impl Server {
    /// As its own page asks.
    fn asked_by_its_page(&self, path: &str, question: &str) -> RequestBuilder {
        self.post(path, question).header("origin", &self.origin)
    }
}

/// Question after question to one server, where a new task has the same name as there.
#[tokio::test]
async fn the_tasks_of_a_demo_are_answered_as_the_typescript_application_answers_them() {
    let mut made = 0;
    let new_id = move || {
        made += 1;
        format!("f0000000-0000-4000-8000-{made:012x}")
    };
    let server = Server::of_tasks(Demo::naming(new_id).unwrap(), None).await;
    for exchange in tasks()["exchanges"].as_array().unwrap() {
        let path = format!("/api/v1/workThreads/{}", exchange["operation"].as_str().unwrap());
        let question = exchange["question"].as_str().unwrap();
        let (status, _, body) = answer_of(server.asked_by_its_page(&path, question)).await;
        server.told.assert(&path, exchange, question);
        assert_eq!(status.as_u16(), exchange["status"], "{question}: {body}");
        assert_answer(&canonical(&body), exchange, question);
    }
}

#[tokio::test]
async fn each_demo_has_tasks_of_its_own_and_room_for_some_more() {
    let server = Server::of_demo().await;
    let full = &tasks()["full"];
    let make = |at: u64| {
        let id = format!("30000000-0000-4000-8000-{at:012x}");
        let command = json!({ "commandId": id, "op": "create", "title": format!("Task {at}") }).to_string();
        answer_of(server.asked_by_its_page(COMMAND, &command))
    };
    let mut names = HashSet::new();
    for at in 0..full["made"].as_u64().unwrap() {
        let (_, _, body) = make(at).await;
        assert!(names.insert(body["threadId"].as_str().unwrap().to_owned()), "{body}");
    }
    assert_eq!(make(1000).await.2, full["answer"]);

    let other = Server::of_demo().await;
    let everything = json!({ "cursor": null, "limit": 1, "project": null, "search": null, "tab": "open" }).to_string();
    let (_, _, list) = answer_of(other.asked_by_its_page("/api/v1/workThreads/list", &everything)).await;
    assert_eq!(list["counts"], json!({ "done": 1, "open": 13 }));
}

#[tokio::test]
async fn a_command_is_done_once_until_many_others_were() {
    for repeated in tasks()["repeated"].as_array().unwrap() {
        let server = Server::of_demo().await;
        let hide = |at: u64, dismissed: bool| {
            let id = format!("40000000-0000-4000-8000-{at:012x}");
            let command = json!({
                "commandId": id, "dismissed": dismissed, "key": "jira:default/SHOP-1", "op": "dismiss-intake"
            });
            answer_of(server.asked_by_its_page(COMMAND, &command.to_string()))
        };
        assert_eq!(hide(0, true).await.2["applied"], true);
        let others = repeated["others"].as_u64().unwrap();
        for at in 1..=others {
            hide(at, false).await;
        }
        assert_eq!(hide(0, true).await.2["applied"], repeated["applied"], "after {others}");
    }
}
