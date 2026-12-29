//! Requests, choices, settings and rules of delegations, read as the TypeScript application reads them.
//!
//! `golden/make-delegation-rules.js` made the documents and what came of them.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

mod vectors;

use ai_usage_domain::delegation::{ModelProvider, RouteContext};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_work::delegation::request::{NoRequest, Request};
use ai_usage_work::delegation::rules::{Holding, RouteFacts};
use ai_usage_work::delegation::selection::Selection;
use ai_usage_work::delegation::settings::{Settings, catalog_revision, policy_revision};
use ai_usage_work::issues::Here;
use jiff::tz::TimeZone;
use serde_json::{Map, Value, json};

#[test]
fn what_the_vectors_hold_is_read_alike() {
    vectors::compare(include_str!("golden/delegation-rules.json"), read);
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_documents_are_read_alike() {
    vectors::compare(&vectors::others("make-delegation-rules.js", "4000"), read);
}

fn read(kind: &str, document: &Value) -> Value {
    match kind {
        "policy" => policy(document),
        "request" => request(document),
        "selection" => selection(document),
        "settings" => settings(document),
        _ => json!("nothing reads this"),
    }
}

fn request(document: &Value) -> Value {
    match Request::read(document) {
        Ok(request) => json!({ "digest": request.digest(), "kind": "ok", "request": request.to_value() }),
        Err(NoRequest::Invalid(issues)) => json!({ "issues": issues, "kind": "invalid" }),
        Err(NoRequest::UnsupportedAction(message)) => {
            json!({ "kind": "unsupported", "message": message, "reason": "action-unsupported" })
        }
        Err(NoRequest::UnsupportedScope(message)) => {
            json!({ "kind": "unsupported", "message": message, "reason": "scope-unsupported" })
        }
    }
}

fn selection(document: &Value) -> Value {
    match Selection::read(document) {
        Ok(selection) => json!({ "digest": selection.digest(), "kind": "ok", "selection": selection }),
        Err(issues) => json!({ "issues": issues, "kind": "invalid" }),
    }
}

fn read_settings(document: &Value) -> (Settings, Value) {
    let zone = TimeZone::get("Europe/Paris").unwrap();
    let here = Here {
        machine: Some("machine-one"),
        zone: &zone,
    };
    let (settings, issues) = Settings::read(Some(document), here);
    (settings, json!(issues))
}

fn settings(document: &Value) -> Value {
    let (settings, issues) = read_settings(document);
    let whole = Map::from_iter([
        ("delegation".to_owned(), document.clone()),
        ("routing".to_owned(), json!({ "one": 1 })),
    ]);
    json!({
        "catalog": catalog_revision(Some(document)),
        "config": settings,
        "issues": issues,
        "policy": policy_revision(&whole),
    })
}

fn policy(document: &Value) -> Value {
    let (settings, issues) = read_settings(&document["settings"]);
    assert_eq!(issues, json!([]));
    let facts = vectors::facts(&document["facts"]);
    let holding = Holding::of(&settings.rules, document["checkoutPath"].as_str().unwrap(), &facts);
    let route = &document["route"];
    let word = |name: &str| route[name].as_str();
    let judged = holding.judge(
        RouteFacts {
            account_scope: word("accountScope"),
            context: word("context").map(|context| RouteContext::parse(context).unwrap()),
            harness: ExecutorHarness::parse(word("harness").unwrap()).unwrap(),
            provider: ModelProvider::parse(word("provider").unwrap()).unwrap(),
        },
        settings.routes.first(),
        &settings.defaults,
    );
    json!({
        "applied": holding.applied,
        "assumptions": holding.assumptions,
        "blockers": judged.blockers,
        "exclusions": judged.exclusions,
        "requirements": judged.requirements,
    })
}
