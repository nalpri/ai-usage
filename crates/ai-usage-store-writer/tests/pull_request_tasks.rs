//! What the looks at pull requests do to the tasks of Work, beside the TypeScript application.
//!
//! `golden/pull-request-tasks.jsonl` has a case for each rule, which `typescript/pull-request-tasks.js` writes. The other
//! test is run as the one of `branches.rs` is.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;
#[path = "pull_request_looks/mod.rs"]
mod pull_request_looks;
#[path = "work_cases/mod.rs"]
mod work_cases;

use std::path::Path;

use ai_usage_domain::pull_request::{PullRequestLink, PullRequestLook};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::pull_requests::{Declared, import_looks};
use ai_usage_store_writer::work::{Declarations, attach_sessions, end_waits_for_reviews, follow, waiting_for_reviews};
use jiff::Timestamp;
use pull_request_looks::Observation;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use work_cases::{agree, agree_at_random, failure_of};

const MACHINE: &str = "desk";

#[derive(Deserialize)]
struct Facts {
    declared: Vec<Own>,
    looks: Vec<Observation>,
    /// What somebody else writes between the look at the waits and the end of them.
    meanwhile: Option<String>,
    now: Timestamp,
    truncated: bool,
}

/// A Session that says that a pull request is its own.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Own {
    pull_request: String,
    recorded: bool,
    session: String,
}

/// What a run does with its looks, one step after another.
fn follow_up(writer: &mut StoreWriter, path: &Path, facts: &Facts) -> Result<Value, StoreError> {
    let looks: Vec<PullRequestLook> = facts.looks.iter().cloned().map(Into::into).collect();
    let links: Vec<PullRequestLink> = looks.iter().map(|look| look.link.clone()).collect();
    let declared = |own: &Own| Declared {
        pull_request: own.pull_request.clone(),
        session: own.session.clone(),
        is_recorded: own.recorded,
    };
    let declared: Vec<Declared> = facts.declared.iter().map(declared).collect();
    let declarations = Declarations {
        declared: &declared,
        is_truncated: facts.truncated,
    };
    let (waiting, has_more_waits) = waiting_for_reviews(writer, MACHINE, &links)?;
    if let Some(statement) = &facts.meanwhile {
        Connection::open(path).unwrap().execute_batch(statement).unwrap();
    }
    import_looks(writer, &looks)?;
    Ok(json!({
        "unproven": end_waits_for_reviews(writer, MACHINE, &waiting, &looks, facts.now)?,
        "uncertain": follow(writer, MACHINE, &looks, declarations, facts.now)?,
        "hasMore": attach_sessions(writer, MACHINE, &declared, facts.now)?,
        "hasMoreWaits": has_more_waits,
    }))
}

fn act(writer: &mut StoreWriter, path: &Path, facts: &Facts) -> Value {
    follow_up(writer, path, facts).unwrap_or_else(|error| failure_of(&error))
}

#[test]
fn each_rule_is_that_of_the_typescript_store() {
    let cases = include_str!("golden/pull-request-tasks.jsonl").lines();
    let met = agree(cases.map(str::to_owned), act);
    assert!(met["uncertain"] > 5 && met["unproven"] > 3, "{met:?}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    agree_at_random("pull-request-tasks.js", act);
}
