//! Synthetic review stores. The fixed trace is written by tests/typescript/reviews.js.
#![allow(clippy::unwrap_used, reason = "a fixture failure fails the test")]

#[path = "reviews/attempts.rs"]
mod attempts;
#[path = "reviews/delegations.rs"]
mod jobs;
#[path = "reviews/races.rs"]
mod races;
#[path = "reviews/steps.rs"]
mod steps;

use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreSnapshot};
use ai_usage_store_writer::{StoreWriter, reviews};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::path::Path;
use tempfile::TempDir;

const AT: &str = "2026-10-25T10:00:00.000Z";
const LATER: &str = "2026-10-25T10:01:00.000Z";
const GOLDEN: &str = include_str!("golden/reviews.json");

fn open(path: &Path) -> StoreWriter {
    StoreWriter::open(path, &Clock::from_environment().unwrap()).unwrap()
}

fn store() -> (TempDir, StoreWriter) {
    let temp = TempDir::new().unwrap();
    let writer = open(&temp.path().join("store.sqlite"));
    (temp, writer)
}

fn snapshot(w: &StoreWriter) -> StoreSnapshot {
    StoreSnapshot::open(w.path()).unwrap()
}

fn decode<T: DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).unwrap()
}

fn sample(name: &str) -> Value {
    let fixture: Value = serde_json::from_str(GOLDEN).unwrap();
    fixture["trace"]
        .as_array()
        .unwrap()
        .iter()
        .find_map(|s| s["input"].get(name))
        .unwrap()
        .clone()
}

fn attempt(id: &str, path: &str) -> reviews::NewReviewAttempt {
    let mut a: reviews::NewReviewAttempt = decode(&sample("attempt"));
    a.attempt_id = Some(id.into());
    a.idempotency_key = format!("review-{id}");
    a.target.checkout_path = Some(path.into());
    a
}

fn change(patch: Value) -> reviews::Transition {
    reviews::Transition {
        at: LATER.into(),
        from_states: None,
        patch,
    }
}

fn edit(w: &mut StoreWriter, sql: &str) {
    w.transaction("fixture", |db| Ok(db.execute_batch(sql)?)).unwrap();
}

fn reason<T>(outcome: Result<T, StoreError>) -> &'static str {
    outcome.err().unwrap().reason().as_str()
}
