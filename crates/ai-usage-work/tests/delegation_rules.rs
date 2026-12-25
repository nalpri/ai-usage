//! Requests, choices, settings and rules of delegations, read as the TypeScript application reads them.
//!
//! `golden/make-delegation-rules.js` made the documents and what came of them.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::path::Path;
use std::process::Command;

use ai_usage_domain::delegation::{FactProvenance, ModelProvider, RouteContext};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::canonical;
use ai_usage_work::delegation::request::{NoRequest, Request};
use ai_usage_work::delegation::rules::{CheckoutFacts, Fact, Holding, RouteFacts};
use ai_usage_work::delegation::selection::Selection;
use ai_usage_work::delegation::settings::{Here, Settings, catalog_revision, policy_revision};
use jiff::tz::TimeZone;
use serde_json::{Map, Value, json};

const SHOWN: usize = 5;

#[test]
fn what_the_vectors_hold_is_read_alike() {
    compare(include_str!("golden/delegation-rules.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_documents_are_read_alike() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    eprintln!("SEED={seed}");
    let home = tempfile::tempdir().unwrap();
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-delegation-rules.js"))
        .args([&seed, "4000"])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    compare(std::str::from_utf8(&made.stdout).unwrap());
}

fn compare(vectors: &str) {
    let vectors: Vec<(String, Value, Value)> = json_input::from_str(vectors).unwrap();
    assert!(!vectors.is_empty());
    let mut different = Vec::new();
    for (kind, document, expected) in &vectors {
        let read = match kind.as_str() {
            "policy" => policy(document),
            "request" => request(document),
            "selection" => selection(document),
            "settings" => settings(document),
            _ => json!("nothing reads this"),
        };
        // As texts, in which 50 and 50.0 are the same number.
        let (read, expected) = (canonical(&read), canonical(expected));
        if read != expected {
            different.push(format!("{kind} {document}\n  is       {read}\n  expected {expected}"));
        }
    }
    let shown: Vec<_> = different.iter().take(SHOWN).cloned().collect();
    assert!(
        different.is_empty(),
        "{} of {}:\n{}",
        different.len(),
        vectors.len(),
        shown.join("\n")
    );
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
    let facts = CheckoutFacts {
        git_author_email: fact(document, "gitAuthorEmail", one),
        github_account: fact(document, "githubAccount", one),
        github_owners: fact(document, "githubOwners", several),
        repositories: fact(document, "repositories", several),
    };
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

fn fact<T>(document: &Value, name: &str, value: fn(&Value) -> T) -> Fact<T> {
    let fact = &document["facts"][name];
    Fact {
        provenance: FactProvenance::parse(fact["provenance"].as_str().unwrap()).unwrap(),
        source: one(&fact["source"]),
        value: (!fact["value"].is_null()).then(|| value(&fact["value"])),
    }
}

fn one(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

fn several(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(one).collect()
}
