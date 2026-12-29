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
    static FIXTURE: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| serde_json::from_str(GOLDEN).unwrap());
    let fixture = &*FIXTURE;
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

fn change<T: DeserializeOwned>(patch: Value) -> T {
    let mut input = serde_json::json!({"at":LATER});
    input["patch"] = patch;
    serde_json::from_value(input).unwrap()
}

fn edit(w: &mut StoreWriter, sql: &str) {
    w.transaction("fixture", |db| Ok(db.execute_batch(sql)?)).unwrap();
}

fn reason<T>(outcome: Result<T, StoreError>) -> &'static str {
    outcome.err().unwrap().reason().as_str()
}

#[test]
fn patch_and_outcome_decoders_reject_unknown_fields_and_states() {
    use ai_usage_store_writer::delegations;
    use serde_json::json;
    for value in [
        json!({"state":"runnning"}),
        json!({"state":null}),
        json!({"piid":4}),
        json!({"pid":"12a"}),
        json!({"pid":1.5}),
    ] {
        assert!(serde_json::from_value::<reviews::Patch>(value.clone()).is_err());
        assert!(serde_json::from_value::<delegations::Patch>(value).is_err());
    }
    for value in [
        json!({"state":"cancelled"}),
        json!({"executedScope":null}),
        json!({"usage":null}),
        json!({"validations":null}),
        json!({"resultKind":"unstructured"}),
    ] {
        assert!(serde_json::from_value::<reviews::Patch>(value).is_err());
    }
    for value in [
        json!({"scope":null}),
        json!({"nativeTurnId":null}),
        json!({"refusalReason":"other"}),
    ] {
        assert!(serde_json::from_value::<delegations::Patch>(value).is_err());
    }
    for field in [
        "state",
        "startedAt",
        "guarantee",
        "executedScope",
        "scope",
        "refusalReason",
        "faillureReason",
    ] {
        let value = json!({field:null});
        assert!(serde_json::from_value::<reviews::Outcome>(value.clone()).is_err());
        assert!(serde_json::from_value::<delegations::Outcome>(value).is_err());
    }
    let unknown = json!({"at":AT,"fromStates":["other"],"patch":{}});
    assert!(serde_json::from_value::<reviews::Transition>(unknown.clone()).is_err());
    assert!(serde_json::from_value::<delegations::Transition>(unknown).is_err());
}

#[test]
fn recovery_visits_every_live_row_and_preserves_the_pid_storage_type() {
    use ai_usage_store_writer::delegations;
    use rusqlite::types::Value as Sql;
    use serde_json::json;
    let (_temp, mut w) = store();
    for (index, id) in ["bad-number", "bad-text", "healthy"].iter().enumerate() {
        let mut a = attempt(id, &format!("/attempt/{id}"));
        a.requested_at = format!("2026-10-25T10:00:0{index}.000Z");
        a.reservation.as_mut().unwrap().max_concurrent = 6;
        let mut j = jobs::job(id, &format!("/job/{id}"));
        j.requested_at = a.requested_at.clone();
        assert!(matches!(
            reviews::request_review_attempt(&mut w, &a).unwrap(),
            reviews::RequestResult::Inserted { .. }
        ));
        assert!(matches!(
            delegations::request_delegation_job(
                &mut w,
                &j,
                delegations::Limits {
                    max_concurrent: 6,
                    ..jobs::LIMITS
                }
            )
            .unwrap(),
            delegations::RequestResult::Inserted { .. }
        ));
    }
    edit(&mut w,"UPDATE review_attempts SET pid=CASE attempt_id WHEN 'bad-number' THEN 1.5 WHEN 'bad-text' THEN '12a' ELSE 12 END;
    UPDATE delegation_jobs SET pid=CASE job_id WHEN 'bad-number' THEN 1.5 WHEN 'bad-text' THEN '12a' ELSE 12 END;");
    let mut seen = Vec::new();
    let mut observe = |r: &reviews::LiveRow| {
        seen.push(r.pid.clone());
        "restart".into()
    };
    let expected = json!({"lost":["bad-number","bad-text","healthy"]});
    assert_eq!(
        reviews::mark_review_attempts_lost(&mut w, "desk", LATER, &mut observe).unwrap(),
        expected
    );
    assert_eq!(
        delegations::mark_delegation_jobs_lost(&mut w, "desk", LATER, &mut observe).unwrap(),
        expected
    );
    assert_eq!(seen.len(), 6);
    for group in seen.chunks(3) {
        assert_eq!(group, [Sql::Real(1.5), Sql::Text("12a".into()), Sql::Integer(12)]);
    }
}
