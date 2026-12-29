//! Replay every answer, then compare the raw SQLite columns including serialized JSON and the frozen SHAs.
use super::{GOLDEN, agree_on_words, decode, snapshot, store};
use ai_usage_store::{StoreError, delegations as jobs, reviews as attempts};
use ai_usage_store_writer::{StoreWriter, delegations as d, reviews as r};
use rusqlite::types::ValueRef;
use serde_json::{Value, json};
use std::{path::Path, process::Command};

fn damage(w: &mut StoreWriter, fixture: &str) -> Result<Value, StoreError> {
    w.transaction("fixture", |db| {
        if fixture == "stored-json" {
            db.execute_batch(
                "UPDATE delegation_evaluations SET checks_json='null' WHERE evaluation_id='done';
                UPDATE delegation_qualifications SET qualification_json='{' WHERE purpose='simulation';",
            )?;
        } else {
            db.execute_batch("PRAGMA ignore_check_constraints=ON")?;
            for (table, key, column) in [
                ("review_attempts", "attempt_id", "validations_json"),
                ("delegation_jobs", "job_id", "request_json"),
            ] {
                let update =
                    |id: &str, patch: &str| db.execute(&format!("UPDATE {table} SET {patch} WHERE {key}=?"), [id]);
                update("float", "pid=1.5")?;
                update("text", "pid='12a'")?;
                update("blob", "pid=X'0005'")?;
                update("unknown", "state='future'")?;
                update("lost", "state='lost'")?;
                update("partial", "state='lost',release_evidence='process-absent'")?;
                update("dated", "state='lost',released_at=requested_at")?;
                if fixture == "unparseable" {
                    update("json", &format!("{column}='{{'"))?;
                }
            }
            db.execute_batch("PRAGMA ignore_check_constraints=OFF")?;
        }
        Ok(Value::Null)
    })
}

fn apply(w: &mut StoreWriter, op: &str, i: &Value) -> Result<Value, StoreError> {
    let s = |k: &str| i[k].as_str().unwrap();
    let a = || s("attemptId");
    let j = || s("jobId");
    let machine = || s("machineId");
    let at = || s("at");
    let evidence = || decode(&i["evidence"]);
    let transition = |key: &str| {
        let mut input = i.clone();
        input.as_object_mut().unwrap().remove(key);
        input
    };
    let reason = |row: &r::LiveRow| {
        let text = s("reason");
        if i["includePid"] == true {
            format!("{text} {}", row.pid)
        } else {
            text.to_owned()
        }
    };
    match op {
        "damage" => damage(w, s("fixture")),
        "requestReviewAttempt" => Ok(json!(r::request_review_attempt(w, &decode(&i["attempt"]))?)),
        "transitionReviewAttempt" => r::transition_review_attempt(w, a(), &decode(&transition("attemptId"))),
        "markReviewAttemptsLost" => r::mark_review_attempts_lost(w, machine(), at(), reason),
        "releaseReviewAttemptReservation" => {
            r::release_review_attempt_reservation(w, a(), at(), evidence(), decode::<Option<_>>(&i["outcome"]).as_ref())
        }
        "queryReviewReservations" => Ok(json!(attempts::reservations::query_review_reservations(
            &snapshot(w),
            machine()
        )?)),
        "queryReviewAttempts" => Ok(json!(attempts::query_review_attempts(&snapshot(w), &decode(i))?)),
        "requestDelegationJob" => Ok(json!(d::request_delegation_job(
            w,
            &decode(&i["job"]),
            decode(&i["limits"])
        )?)),
        "transitionDelegationJob" => d::transition_delegation_job(w, j(), &decode(&transition("jobId"))),
        "requestDelegationCancel" => d::request_delegation_cancel(w, j(), at()),
        "markDelegationJobsLost" => d::mark_delegation_jobs_lost(w, machine(), at(), reason),
        "releaseDelegationJobReservation" => {
            d::release_delegation_job_reservation(w, j(), at(), evidence(), decode::<Option<_>>(&i["outcome"]).as_ref())
        }
        "recordDelegationEvaluation" => d::record_delegation_evaluation(w, &decode(&i["evaluation"])),
        "recordDelegationQualification" => d::record_delegation_qualification(w, &decode(i)),
        "readDelegationQualification" => {
            jobs::read_delegation_qualification(&snapshot(w), machine(), s("qualificationId"))
        }
        "queryDelegationJobs" => Ok(json!(jobs::query_delegation_jobs(&snapshot(w), &decode(i))?)),
        "queryDelegationEvaluations" => Ok(json!(jobs::query_delegation_evaluations(
            &snapshot(w),
            &i["jobIds"]
                .as_array()
                .unwrap()
                .iter()
                .map(|id| id.as_str().unwrap())
                .collect::<Vec<_>>()
        )?)),
        "readDelegationJob" => Ok(jobs::read_delegation_job(w.path(), j())),
        "readDelegationJobs" => Ok(jobs::read_delegation_jobs(w.path(), &decode(i))),
        "countDelegationRetryChain" => Ok(json!(jobs::count_delegation_retry_chain(
            &snapshot(w),
            i["retryOf"].as_str()
        )?)),
        "queryDelegationModelTally" => jobs::query_delegation_model_tally(&snapshot(w)),
        "queryDelegationCatalogTally" => Ok(json!(jobs::query_delegation_catalog_tally(
            &snapshot(w),
            &decode::<Vec<_>>(&i["entries"])
        )?)),
        _ => unreachable!("unknown operation {op}"),
    }
}

fn compare(trace: &Value, seed: &str) {
    let (_temp, mut w) = store();
    for (index, step) in trace["trace"].as_array().unwrap().iter().enumerate() {
        let op = step["operation"].as_str().unwrap();
        let mut answer = apply(&mut w, op, &step["input"])
            .unwrap_or_else(|e| json!({"error":e.reason().as_str(),"message":e.to_string()}));
        if let Some(message) = answer["message"].as_str() {
            answer["message"] = json!(message.replace(w.path().to_str().unwrap(), "<store>"));
        }
        assert_eq!(answer, step["answer"], "seed {seed}, step {index}, {op}");
    }
    snapshot(&w)
        .read("compare", |db| {
            for table in [
                "review_attempts",
                "delegation_jobs",
                "delegation_qualifications",
                "delegation_evaluations",
            ] {
                let mut query = db.prepare(&format!("SELECT * FROM {table} ORDER BY rowid LIMIT 1001"))?;
                let mut rows = query.query([])?;
                let expected = trace["rows"][table].as_array().unwrap();
                for (index, values) in expected.iter().enumerate() {
                    let row = rows.next()?.unwrap();
                    for name in row.as_ref().column_names() {
                        let actual = match row.get_ref(name)? {
                            ValueRef::Null => Value::Null,
                            ValueRef::Integer(i) => json!(i),
                            ValueRef::Real(number) => json!(number),
                            ValueRef::Text(text) => json!(std::str::from_utf8(text).unwrap()),
                            // As JSON has the bytes that Bun reads.
                            ValueRef::Blob(bytes) => {
                                let bytes = bytes.iter().enumerate();
                                Value::Object(bytes.map(|(index, byte)| (index.to_string(), json!(byte))).collect())
                            }
                        };
                        assert_eq!(actual, values[name], "seed {seed}, {table}, row {index}, {name}");
                    }
                }
                assert!(rows.next()?.is_none());
            }
            Ok(())
        })
        .unwrap();
}

#[test]
fn recorded_operations_match_the_typescript_store() {
    let golden: Value = serde_json::from_str(GOLDEN).unwrap();
    compare(&golden, "golden");
    // A complete row that the application refused would leave its columns empty, with nothing to compare.
    for (table, rows) in golden["rows"].as_object().unwrap() {
        let rows = rows.as_array().unwrap();
        for name in rows[0].as_object().unwrap().keys() {
            assert!(rows.iter().any(|row| !row[name].is_null()), "{table}.{name}");
        }
    }
}

#[test]
#[ignore = "needs Bun and the TypeScript dependencies"]
fn seeded_operations_match_the_typescript_store() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "376".into());
    let home = tempfile::TempDir::new().unwrap();
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/typescript/reviews.js");
    let output = Command::new("bun")
        .env("HOME", home.path())
        .arg("--no-env-file")
        .arg(script)
        .arg(&seed)
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let told: Value = serde_json::from_slice(&output.stdout).unwrap();
    // The recorded ones stay as they are when the application learns another word.
    agree_on_words(&told["words"]);
    compare(&told, &seed);
}
