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
fn every_closed_word_is_one_of_the_typescript_application() {
    let golden: Value = serde_json::from_str(GOLDEN).unwrap();
    agree_on_words(&golden["words"]);
}

fn agree_on_words(typescript: &Value) {
    use ai_usage_domain::{review as words, vocabulary::Vocabulary};
    fn sorted<T: Vocabulary>() -> Vec<&'static str> {
        let mut words: Vec<_> = T::ALL.iter().map(|word| word.text()).collect();
        words.sort_unstable();
        words
    }
    for (list, ours) in [
        ("attemptStates", sorted::<words::AttemptState>()),
        ("attemptResults", sorted::<words::AttemptResultKind>()),
        ("jobStates", sorted::<words::JobState>()),
        ("jobRefusals", sorted::<words::JobRefusal>()),
        ("jobResults", sorted::<words::JobResultKind>()),
        ("evaluationAuthors", sorted::<words::EvaluationAuthor>()),
        ("evaluationKinds", sorted::<words::EvaluationKind>()),
        ("jobEvidence", sorted::<words::ReleaseEvidence>()),
        ("reviewEvidence", sorted::<words::ReleaseEvidence>()),
        ("verificationVerdicts", sorted::<words::VerificationVerdict>()),
        ("acceptanceVerdicts", sorted::<words::AcceptanceVerdict>()),
        ("qualificationPurposes", sorted::<words::QualificationPurpose>()),
    ] {
        let mut theirs: Vec<&str> = decode_words(&typescript[list]);
        theirs.sort_unstable();
        assert_eq!(ours, theirs, "{list}");
    }
}

fn decode_words(list: &Value) -> Vec<&str> {
    list.as_array()
        .unwrap()
        .iter()
        .map(|word| word.as_str().unwrap())
        .collect()
}

/// A refusal may know neither its declaration nor its scope and route. Both ways to say so give the same row.
#[test]
fn a_json_null_is_no_value_in_a_new_row() {
    use ai_usage_domain::review::JobRefusal;
    use ai_usage_store_writer::delegations as d;
    let (_temp, mut w) = store();
    for (id, unknown) in [("absent", None), ("null", Some(Value::Null))] {
        let mut a = attempt(id, "/a");
        (a.state, a.reservation) = (reviews::State::Refused, None);
        a.declaration.clone_from(&unknown);
        assert!(matches!(
            reviews::request_review_attempt(&mut w, &a).unwrap(),
            reviews::RequestResult::Inserted { .. }
        ));
        let mut j = jobs::job(id, "/a");
        (j.state, j.refusal_reason) = (d::State::Refused, Some(JobRefusal::ScopeUnavailable));
        j.scope.clone_from(&unknown);
        j.selection = unknown;
        assert!(matches!(
            d::request_delegation_job(&mut w, &j, jobs::LIMITS).unwrap(),
            d::RequestResult::Inserted { .. }
        ));
    }
    snapshot(&w)
        .read("checkNulls", |db| {
            let empty: (i64, i64) = db.query_row(
                "SELECT (SELECT COUNT(*) FROM review_attempts WHERE declaration_json IS NULL),
                (SELECT COUNT(*) FROM delegation_jobs WHERE scope_json IS NULL AND selection_json IS NULL)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            assert_eq!(empty, (2, 2));
            Ok(())
        })
        .unwrap();
}

#[test]
fn recovery_visits_every_live_row_and_reports_the_pid_as_json() {
    use ai_usage_store_writer::delegations;
    use serde_json::json;
    let (_temp, mut w) = store();
    for (index, id) in ["bad-number", "bad-text", "bad-blob", "healthy"].iter().enumerate() {
        let mut a = attempt(id, &format!("/attempt/{id}"));
        a.requested_at = format!("2026-10-25T10:00:0{index}.000Z");
        a.reservation.as_mut().unwrap().max_concurrent = 8;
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
                    max_concurrent: 8,
                    ..jobs::LIMITS
                }
            )
            .unwrap(),
            delegations::RequestResult::Inserted { .. }
        ));
    }
    edit(
        &mut w,
        "UPDATE review_attempts SET pid=CASE attempt_id
            WHEN 'bad-number' THEN 1.5 WHEN 'bad-text' THEN '12a' WHEN 'bad-blob' THEN X'0005' ELSE 12 END;
         UPDATE delegation_jobs SET pid=CASE job_id
            WHEN 'bad-number' THEN 1.5 WHEN 'bad-text' THEN '12a' WHEN 'bad-blob' THEN X'0005' ELSE 12 END;",
    );
    let mut seen = Vec::new();
    let mut observe = |r: &reviews::LiveRow| {
        seen.push(r.pid.clone());
        "restart".into()
    };
    let expected = json!({"lost":["bad-number","bad-text","bad-blob","healthy"]});
    assert_eq!(
        reviews::mark_review_attempts_lost(&mut w, "desk", LATER, &mut observe).unwrap(),
        expected
    );
    assert_eq!(
        delegations::mark_delegation_jobs_lost(&mut w, "desk", LATER, &mut observe).unwrap(),
        expected
    );
    assert_eq!(seen.len(), 8);
    for group in seen.chunks(4) {
        assert_eq!(group, [json!(1.5), json!("12a"), json!({"0":0,"1":5}), json!(12)]);
    }
}

#[test]
fn explicit_json_null_clears_the_sql_column_and_keeps_both_pages_readable() {
    use ai_usage_store::{delegations::query_delegation_jobs, reviews::query_review_attempts};
    use ai_usage_store_writer::{delegations as d, reviews::Field};
    let (_temp, mut w) = store();
    let mut a = attempt("a", "/a");
    a.reservation.as_mut().unwrap().max_concurrent = 2;
    reviews::request_review_attempt(&mut w, &a).unwrap();
    let limits = d::Limits {
        max_concurrent: 2,
        ..jobs::LIMITS
    };
    d::request_delegation_job(&mut w, &jobs::job("j", "/b"), limits).unwrap();
    // Start with non-null columns so skipping the assignment would also fail.
    edit(
        &mut w,
        "UPDATE review_attempts SET scope_json='{}',guarantee_json='{}';
        UPDATE delegation_jobs SET usage_json='{}',executed_scope_json='{}',guarantee_json='{}';",
    );
    let clear = || Field::Set(Some(Value::Null));
    let review = reviews::Transition {
        at: LATER.into(),
        from_states: None,
        patch: reviews::Patch {
            scope: clear(),
            guarantee: clear(),
            ..Default::default()
        },
    };
    let job = d::Transition {
        at: LATER.into(),
        from_states: None,
        patch: d::Patch {
            executed_scope: clear(),
            guarantee: clear(),
            outcome: d::Outcome {
                usage: clear(),
                ..Default::default()
            },
            ..Default::default()
        },
    };
    assert_eq!(
        reviews::transition_review_attempt(&mut w, "a", &review).unwrap()["applied"],
        true
    );
    assert_eq!(
        d::transition_delegation_job(&mut w, "j", &job).unwrap()["applied"],
        true
    );
    let view = snapshot(&w);
    view.read("checkNulls", |db| {
        let cleared: bool = db.query_row(
            "SELECT a.scope_json IS NULL AND a.guarantee_json IS NULL
            AND j.usage_json IS NULL AND j.executed_scope_json IS NULL AND j.guarantee_json IS NULL
            FROM review_attempts a, delegation_jobs j WHERE a.attempt_id='a' AND j.job_id='j'",
            [],
            |row| row.get(0),
        )?;
        assert!(cleared);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        query_review_attempts(&view, &Default::default())
            .unwrap()
            .attempts
            .len(),
        1
    );
    assert_eq!(query_delegation_jobs(&view, &Default::default()).unwrap().jobs.len(), 1);
}
