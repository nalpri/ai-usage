use super::{AT, LATER, change, decode, edit, reason, sample, snapshot, store};
use ai_usage_domain::review::{AcceptanceVerdict, EvaluationAuthor, JobState, VerificationVerdict};
use ai_usage_store::{
    delegations::{
        CatalogEntry, Query, count_delegation_retry_chain, query_delegation_catalog_tally,
        query_delegation_evaluations, query_delegation_jobs, query_delegation_model_tally, read_delegation_job,
        read_delegation_jobs, read_delegation_qualification,
    },
    reviews::reservations::query_review_reservations,
};
use ai_usage_store_writer::{
    StoreWriter,
    delegations::{
        EvaluationKind, Limits, NewDelegationJob, NewEvaluation, RecordQualification, RequestResult, State, Transition,
        Verdict, mark_delegation_jobs_lost, record_delegation_evaluation, record_delegation_qualification,
        release_delegation_job_reservation, request_delegation_cancel, request_delegation_job,
        transition_delegation_job,
    },
    reviews::Evidence,
};
use serde_json::{Value, json};

pub(super) fn job(id: &str, path: &str) -> NewDelegationJob {
    let mut j: NewDelegationJob = decode(&sample("job"));
    j.job_id = Some(id.into());
    j.idempotency_key = format!("delegated-{id}");
    j.checkout_path = Some(path.into());
    j.request["checkout"]["path"] = json!(path);
    j
}
pub(super) const LIMITS: Limits = Limits {
    max_attempts: 2,
    max_concurrent: 1,
};

fn insert(w: &mut StoreWriter, j: &NewDelegationJob) -> Value {
    let mut result = json!(request_delegation_job(w, j, LIMITS).unwrap());
    assert_eq!(result["kind"], "inserted");
    result["job"].take()
}

#[test]
fn admission_requires_both_limits_and_all_target_facts() {
    let (_temp, mut w) = store();
    for index in 0..6 {
        let mut j = job("job", "/x");
        match index {
            0 => j.scope = None,
            1 => j.checkout_path = None,
            2 => j.route_id = None,
            3 => j.pool_id = None,
            4 => j.retry_of = Some("missing".into()),
            _ => j.scope.as_mut().unwrap()["headSha"] = Value::Null,
        }
        assert_eq!(reason(request_delegation_job(&mut w, &j, LIMITS)), "invalid-input");
    }
    for n in [-1, 0, 9_007_199_254_740_992] {
        for limits in [
            Limits {
                max_attempts: n,
                ..LIMITS
            },
            Limits {
                max_concurrent: n,
                ..LIMITS
            },
        ] {
            assert_eq!(
                reason(request_delegation_job(&mut w, &job("job", "/x"), limits)),
                "invalid-input"
            );
        }
    }
    let mut invalid = job("job", "/x");
    invalid.request["objective"] = json!(" ");
    assert_eq!(
        reason(request_delegation_job(&mut w, &invalid, LIMITS)),
        "storage-failure"
    );
    assert!(
        query_review_reservations(&snapshot(&w), "desk")
            .unwrap()
            .holders
            .is_empty()
    );
    insert(&mut w, &job("job", "/x"));
}

#[test]
fn replay_after_loss_or_release_never_writes_and_both_digests_must_match() {
    let (_temp, mut w) = store();
    let mut j = job("job", "/x");
    insert(&mut w, &j);
    assert_eq!(
        request_delegation_cancel(&mut w, "absent", AT).unwrap(),
        json!({"state":null,"applied":false})
    );
    for at in [AT, LATER] {
        assert_eq!(request_delegation_cancel(&mut w, "job", at).unwrap()["applied"], true);
    }
    let mut step: Transition = change(json!({"state":"lost"}));
    assert_eq!(
        transition_delegation_job(&mut w, "job", &step).unwrap()["applied"],
        false
    );
    step.from_states = Some(vec![JobState::Running]);
    assert_eq!(reason(transition_delegation_job(&mut w, "job", &step)), "invalid-input");
    mark_delegation_jobs_lost(&mut w, "desk", LATER, |_| "gone".into()).unwrap();
    assert_eq!(
        request_delegation_cancel(&mut w, "job", AT).unwrap(),
        json!({"state":"lost","applied":false})
    );
    edit(
        &mut w,
        "CREATE TRIGGER no_replay BEFORE UPDATE ON delegation_jobs BEGIN SELECT RAISE(ABORT,'unexpected update'); END",
    );
    let RequestResult::Reused { job: reused } = request_delegation_job(&mut w, &j, LIMITS).unwrap() else {
        panic!("expected reuse")
    };
    assert_eq!(reused["cancelRequestedAt"], AT);
    edit(&mut w, "DROP TRIGGER no_replay");
    for (at, evidence) in [(AT, Evidence::ProcessAbsent), (LATER, Evidence::OperatorDeclaredEnded)] {
        let outcome = decode(&json!({"exitCode":0}));
        assert_eq!(
            release_delegation_job_reservation(&mut w, "job", at, evidence, Some(&outcome)).unwrap()["applied"],
            true
        );
    }
    let RequestResult::Reused { job: reused } = request_delegation_job(&mut w, &j, LIMITS).unwrap() else {
        panic!("expected reuse")
    };
    assert_eq!(reused["releasedAt"], AT);
    assert_eq!(reused["releaseEvidence"], "process-absent");
    assert_eq!(reused["state"], "lost");
    assert_eq!(reused["exitCode"], 0);
    j.selection_digest = None;
    assert!(matches!(
        request_delegation_job(&mut w, &j, LIMITS),
        Ok(RequestResult::IdempotencyConflict { .. })
    ));
}

#[test]
fn rejected_shapes_are_counted_but_bad_json_fails_the_read() {
    let (_temp, mut w) = store();
    let mut j = job("job", "/x");
    j.request["future"] = json!("ignored");
    let row = insert(&mut w, &j);
    assert!(row["request"].get("future").is_none());
    edit(
        &mut w,
        "UPDATE delegation_jobs SET state='lost',launch_marker='',scope_json=json_set(scope_json,'$.future',1)",
    );
    let page = query_delegation_jobs(&snapshot(&w), &Query::default()).unwrap();
    assert_eq!(page.skipped, 1);
    assert_eq!(
        page.unreadable,
        vec![json!({"jobId":"job","launchMarker":null,"releasedAt":null,"state":"lost"})]
    );
    assert_eq!(reason(request_delegation_job(&mut w, &j, LIMITS)), "corrupt");
    edit(&mut w, "UPDATE delegation_jobs SET released_at='invalid'");
    assert!(
        query_delegation_jobs(&snapshot(&w), &Query::default())
            .unwrap()
            .unreadable
            .is_empty()
    );
    edit(&mut w, "UPDATE delegation_jobs SET released_at=NULL,scope_json='{'");
    assert_eq!(
        reason(query_delegation_jobs(&snapshot(&w), &Query::default())),
        "corrupt"
    );
    assert_eq!(reason(request_delegation_job(&mut w, &j, LIMITS)), "corrupt");
    assert_eq!(read_delegation_job(w.path(), "job")["kind"], "incompatible-store");
    assert_eq!(
        query_review_reservations(&snapshot(&w), "desk").unwrap().holders.len(),
        1
    );
}

#[test]
fn retry_counts_siblings_skips_decisions_and_stops_at_sixteen_links() {
    let (_temp, mut w) = store();
    let mut parent = None;
    for i in 0..18 {
        let id = format!("job{i}");
        let mut j = job(&id, "/x");
        j.retry_of = parent;
        let chain = count_delegation_retry_chain(&snapshot(&w), j.retry_of.as_deref()).unwrap();
        assert_eq!(chain.ancestors, i.min(16));
        assert_eq!(chain.attempts, i.min(16));
        let result = request_delegation_job(
            &mut w,
            &j,
            Limits {
                max_attempts: 30,
                ..LIMITS
            },
        )
        .unwrap();
        assert_eq!(json!(result)["job"]["attemptNumber"], i.min(16) + 1);
        transition_delegation_job(&mut w, &id, &change(json!({"state":"failed"}))).unwrap();
        parent = Some(id);
    }
    for (id, state) in [("abstained", State::Abstained), ("refused", State::Refused)] {
        let mut j = job(id, "/x");
        j.state = state;
        j.retry_of = Some("job0".into());
        if id == "refused" {
            j.refusal_reason = Some(ai_usage_domain::review::JobRefusal::ScopeChanged);
        }
        insert(&mut w, &j);
    }
    let chain = count_delegation_retry_chain(&snapshot(&w), Some("abstained")).unwrap();
    assert_eq!(chain.attempts, 17);
    assert_eq!(chain.ancestors, 2);
}

#[test]
fn evaluations_enforce_outcome_author_and_ten_per_kind() {
    let (_temp, mut w) = store();
    let mut e: NewEvaluation = decode(&sample("evaluation"));
    e.evaluation_id = None;
    assert_eq!(
        record_delegation_evaluation(&mut w, &e).unwrap()["kind"],
        "job-not-found"
    );
    insert(&mut w, &job("a", "/x"));
    assert_eq!(
        record_delegation_evaluation(&mut w, &e).unwrap()["kind"],
        "job-not-finished"
    );
    e.kind = EvaluationKind::Acceptance;
    e.verdict = Verdict::Acceptance(AcceptanceVerdict::Accepted);
    assert_eq!(
        record_delegation_evaluation(&mut w, &e).unwrap()["kind"],
        "job-not-ended"
    );
    transition_delegation_job(&mut w, "a", &change(json!({"state":"failed"}))).unwrap();
    for index in 0..11 {
        let r = record_delegation_evaluation(&mut w, &e).unwrap();
        assert_eq!(r["kind"], if index < 10 { "recorded" } else { "limit-reached" });
    }
    e.kind = EvaluationKind::Verification;
    e.verdict = Verdict::Verification(VerificationVerdict::Confirmed);
    assert_eq!(
        record_delegation_evaluation(&mut w, &e).unwrap()["kind"],
        "job-not-finished"
    );
    e.author = EvaluationAuthor::AutomatedCheck;
    for _ in 0..11 {
        assert_eq!(record_delegation_evaluation(&mut w, &e).unwrap()["kind"], "recorded");
    }
    edit(
        &mut w,
        "UPDATE delegation_evaluations SET verdict='refuted' WHERE kind='acceptance'",
    );
    let page = query_delegation_evaluations(&snapshot(&w), &["a"]).unwrap();
    assert_eq!((page.evaluations.len(), page.skipped), (11, 10));
    edit(&mut w, "UPDATE delegation_evaluations SET checks_json='not json'");
    assert_eq!(reason(query_delegation_evaluations(&snapshot(&w), &["a"])), "corrupt");
}

#[test]
fn patches_and_evaluations_bound_each_field_independently() {
    for delta in [-1, 0, 1] {
        let (_temp, mut w) = store();
        let size = |n: usize| n.checked_add_signed(delta).unwrap();
        insert(&mut w, &job("a", "/x"));
        let patch = json!({"state":"finished","failureReason":"x".repeat(size(2000)),
            "result":{"kind":"error","review":null,"excerpt":"x".repeat(size(4000))}});
        transition_delegation_job(&mut w, "a", &change(patch)).unwrap();
        let mut e: NewEvaluation = decode(&sample("evaluation"));
        e.author_label = Some("x".repeat(size(256)));
        e.note = Some("x".repeat(size(2000)));
        e.checks = vec!["x".repeat(size(300)); size(12)];
        record_delegation_evaluation(&mut w, &e).unwrap();
        let combined = read_delegation_job(w.path(), "a");
        let row = &combined["job"];
        let eval = &combined["evaluations"][0];
        for (v, n) in [
            (&row["failureReason"], 2000),
            (&row["result"]["excerpt"], 4000),
            (&eval["authorLabel"], 256),
            (&eval["note"], 2000),
            (&eval["checks"][0], 300),
        ] {
            assert_eq!(v.as_str().unwrap().len(), size(n).min(n));
        }
        assert_eq!(eval["checks"].as_array().unwrap().len(), size(12).min(12));
    }
}

fn qualification(q: &Value) -> RecordQualification {
    decode(&json!({"machineId":"desk","requestDigest":"digest","purpose":"delegation","qualification":q}))
}

fn save(w: &mut StoreWriter, q: &Value) -> Value {
    record_delegation_qualification(w, &qualification(q)).unwrap()
}

#[test]
fn qualification_bytes_are_utf8_and_bad_instants_are_refused() {
    let (_temp, mut w) = store();
    let mut q = sample("qualification");
    q["extra"] = json!("é");
    let remaining = 49152 - q.to_string().len();
    for length in [remaining - 1, remaining, remaining + 1] {
        q["extra"] = json!(format!("é{}", "x".repeat(length)));
        let mut j = job("x", "/x");
        j.qualification = Some(decode(&q));
        let recorded = record_delegation_qualification(&mut w, &qualification(&q));
        let requested = request_delegation_job(&mut w, &j, LIMITS);
        if length > remaining {
            assert_eq!(reason(recorded), "invalid-input");
            assert_eq!(reason(requested), "invalid-input");
        } else {
            assert_eq!(recorded.unwrap()["inserted"], length < remaining);
            assert!(requested.is_ok());
        }
    }
    q["extra"] = Value::Null;
    q["qualifiedAt"] = json!("bad");
    assert_eq!(
        reason(record_delegation_qualification(&mut w, &qualification(&q))),
        "invalid-input"
    );
}

#[test]
fn pruning_keeps_cited_rows_and_the_exact_cutoff() {
    let (_temp, mut w) = store();
    let mut q = sample("qualification");
    save(&mut w, &q);
    insert(&mut w, &job("x", "/x"));
    for i in 0..501 {
        q["qualificationId"] = json!(format!("row{i:03}"));
        let result = save(&mut w, &q);
        assert_eq!(result["pruned"], usize::from(i == 500));
    }
    q["qualificationId"] = json!("new");
    q["qualifiedAt"] = json!("2026-11-01T10:00:00.000Z");
    assert_eq!(save(&mut w, &q)["pruned"], 1);
    q["qualifiedAt"] = json!("2026-11-01T10:00:00.001Z");
    assert_eq!(save(&mut w, &q)["pruned"], 499);
    let id = job("x", "/x").qualification_id.unwrap();
    let record = read_delegation_qualification(&snapshot(&w), "desk", &id).unwrap();
    assert_eq!(record["record"]["qualifiedAt"], AT);
    edit(&mut w, "UPDATE delegation_qualifications SET qualification_json='{}'");
    assert_eq!(
        read_delegation_qualification(&snapshot(&w), "desk", &id).unwrap()["skipped"],
        1
    );
    edit(&mut w, "UPDATE delegation_qualifications SET qualification_json='null'");
    assert_eq!(
        reason(read_delegation_qualification(&snapshot(&w), "desk", &id)),
        "corrupt"
    );
}

#[test]
fn list_catalog_and_evaluation_input_bounds() {
    let (_temp, w) = store();
    let s = snapshot(&w);
    for n in [0, 1, 199, 200, 201] {
        assert_eq!(
            query_delegation_jobs(
                &s,
                &Query {
                    limit: Some(n),
                    ..Query::default()
                }
            )
            .is_ok(),
            (1..=200).contains(&n)
        );
        assert_eq!(query_delegation_evaluations(&s, &vec!["a"; n]).is_ok(), n <= 200);
    }
    for n in [63, 64, 65] {
        for h in [3, 4, 5] {
            let entry = CatalogEntry {
                alias: None,
                harnesses: vec!["codex".into(); h],
                native_id: "model".into(),
            };
            assert_eq!(
                query_delegation_catalog_tally(&s, &vec![entry; n]).is_ok(),
                n <= 64 && h <= 4
            );
        }
    }
}

#[test]
fn tally_reads_all_jobs_in_one_snapshot_and_orders_unreported_models_last() {
    let (_temp, mut w) = store();
    for i in 0..201 {
        let mut j = job(&format!("job{i:03}"), "/x");
        j.state = State::Abstained;
        j.model_requested = Some(format!("model{i:03}"));
        insert(&mut w, &j);
        if i >= 198 {
            let tally = query_delegation_model_tally(&snapshot(&w)).unwrap();
            assert_eq!(tally["rows"].as_array().unwrap().len(), (i + 1).min(200));
            assert_eq!(tally["omitted"], usize::from(i == 200));
        }
    }
    let before = snapshot(&w);
    edit(
        &mut w,
        "UPDATE delegation_jobs SET model_resolved='late' WHERE job_id='job200';
        UPDATE delegation_jobs SET model_requested='model000',model_resolved='first' WHERE job_id='job001'",
    );
    let entry = CatalogEntry {
        alias: Some("model200".into()),
        harnesses: vec!["claude-code".into()],
        native_id: "model000".into(),
    };
    assert_eq!(
        query_delegation_catalog_tally(&before, std::slice::from_ref(&entry)).unwrap(),
        [None]
    );
    let after = snapshot(&w);
    let catalog = query_delegation_catalog_tally(&after, &[entry]).unwrap();
    assert_eq!(
        catalog[0],
        Some(json!({"jobs":2,"lastSeenAt":AT,"modelResolved":"late"}))
    );
    let tally = query_delegation_model_tally(&after).unwrap();
    assert_eq!(tally["rows"][0]["modelResolved"], "first");
    assert!(tally["rows"][1]["modelResolved"].is_null());
    assert_eq!(query_delegation_jobs(&after, &Query::default()).unwrap().jobs.len(), 50);
}

#[test]
fn edge_reads_classify_absent_or_old_stores_without_creating_tables() {
    let (temp, mut w) = store();
    let absent = temp.path().join("missing.sqlite");
    assert_eq!(read_delegation_job(&absent, "id"), json!({"kind":"store-missing"}));
    assert!(!absent.exists());
    edit(&mut w, "DROP TABLE delegation_evaluations");
    assert_eq!(
        read_delegation_jobs(w.path(), &Query::default())["kind"],
        "store-not-upgraded"
    );
    assert_eq!(reason(query_delegation_model_tally(&snapshot(&w))), "schema-too-old");
}

#[test]
fn stored_requests_and_selections_keep_their_own_bounds() {
    let (_temp, mut w) = store();
    let mut counter = 0;
    let mut check = |value: &Value, valid: bool| {
        let mut j: NewDelegationJob = decode(value);
        counter += 1;
        j.job_id = Some(format!("j{counter}"));
        j.idempotency_key = format!("caller-id-{counter}");
        j.state = State::Abstained;
        let result = request_delegation_job(&mut w, &j, LIMITS);
        assert_eq!(result.is_ok(), valid, "case {counter}");
    };
    let mut base = sample("job");
    base["request"]["client"] = json!({"correlationId":"c","name":"n","sessionRef":"s"});
    base["request"]["constraints"] = json!(["c"]);
    base["request"]["criteria"] = json!(["c"]);
    base["selection"]["rationale"] = json!(["r"]);
    for (pointer, n) in [
        ("/accountScope", 256),
        ("/routeId", 512),
        ("/scope/headRef", 256),
        ("/request/objective", 2000),
        ("/request/client/correlationId", 128),
        ("/request/client/name", 64),
        ("/request/client/sessionRef", 256),
        ("/request/criteria/0", 500),
        ("/request/constraints/0", 500),
        ("/selection/rationale/0", 300),
        ("/selection/selectorVersion", 128),
        ("/selection/routeId", 512),
    ] {
        for size in [n - 1, n, n + 1] {
            let mut j = base.clone();
            *j.pointer_mut(pointer).unwrap() = json!("x".repeat(size));
            check(&j, size <= n);
        }
    }
    for (pointer, n) in [
        ("/request/criteria", 12),
        ("/request/constraints", 12),
        ("/selection/rationale", 4),
    ] {
        for size in [n - 1, n, n + 1] {
            let mut j = base.clone();
            *j.pointer_mut(pointer).unwrap() = json!(vec!["x"; size]);
            check(&j, size <= n);
        }
    }
    for n in [4095, 4096, 4097] {
        let mut j = base.clone();
        j["request"]["checkout"]["path"] = json!(format!("/{}", "a".repeat(n - 1)));
        check(&j, n <= 4096);
    }
    for n in [499, 500, 501] {
        let mut j = base.clone();
        j["selection"] = json!({"kind":"abstain","selectorVersion":"v1","qualificationId":j["qualificationId"],
            "reason":"keep-with-caller","note":"n".repeat(n)});
        check(&j, n <= 500);
    }
    for confidence in [-0.01, 0.0, 1.0, 1.01] {
        let mut j = base.clone();
        j["selection"]["confidence"] = json!(confidence);
        check(&j, (0.0..=1.0).contains(&confidence));
    }
}

#[test]
fn result_and_execution_facts_are_rechecked_before_display() {
    let (_temp, mut w) = store();
    insert(&mut w, &job("j", "/x"));
    let patch = json!({
        "executedScope":{"fileCount":300,"files":[{"path":"file","coverage":"complete"}],"includedBytes":1,
            "patchBytes":1,"patchSha256":"a".repeat(64),"truncated":false,"workingTreeDirty":false},
        "guarantee":{"cliVersion":"1","controls":["c"],"effort":null,"harness":"codex","limits":["l"],"model":null},
        "usage":{"inputTokens":0,"outputTokens":0,"cachedInputTokens":null,"source":"harness-reported"},
        "result":{"kind":"review","excerpt":null,"review":{"summary":"Checked.","checks":["c"],"limits":["l"],
            "coverage":{"notReviewed":["a"],"reviewed":"b"},
            "findings":[{"severity":"major","title":"Title","detail":"","evidence":[{"path":"file","line":1}]}]}}
    });
    let mut check = |value: Value, valid: bool| {
        transition_delegation_job(&mut w, "j", &change(value)).unwrap();
        let page = query_delegation_jobs(&snapshot(&w), &Query::default()).unwrap();
        assert_eq!(page.skipped, usize::from(!valid));
        assert_eq!(page.unreadable.len(), page.skipped);
    };
    for (pointer, n) in [
        ("/executedScope/files", 256),
        ("/guarantee/limits", 32),
        ("/guarantee/controls", 32),
        ("/result/review/checks", 20),
        ("/result/review/limits", 20),
        ("/result/review/findings", 50),
        ("/result/review/coverage/notReviewed", 50),
        ("/result/review/findings/0/evidence", 8),
    ] {
        for size in [n - 1, n, n + 1] {
            let mut value = patch.clone();
            *value.pointer_mut(pointer).unwrap() = json!(vec![&patch.pointer(pointer).unwrap()[0]; size]);
            check(value, size <= n);
        }
    }
    for (pointer, n) in [
        ("/executedScope/files/0/path", 1024),
        ("/guarantee/limits/0", 300),
        ("/guarantee/controls/0", 300),
        ("/result/review/checks/0", 300),
        ("/result/review/limits/0", 300),
        ("/result/review/summary", 4000),
        ("/result/review/coverage/notReviewed/0", 512),
        ("/result/review/coverage/reviewed", 2000),
        ("/result/review/findings/0/evidence/0/path", 512),
        ("/result/review/findings/0/title", 200),
        ("/result/review/findings/0/detail", 2000),
    ] {
        for size in [n - 1, n, n + 1] {
            let mut value = patch.clone();
            *value.pointer_mut(pointer).unwrap() = json!("x".repeat(size));
            check(value, size <= n);
        }
    }
    for n in [-1, 0, 9_007_199_254_740_991, 9_007_199_254_740_992_i64] {
        let mut value = patch.clone();
        value["usage"]["inputTokens"] = json!(n);
        check(value, (0..=9_007_199_254_740_991).contains(&n));
    }
    check(patch, true);
    edit(&mut w, "UPDATE delegation_jobs SET result_kind='error'");
    assert_eq!(
        query_delegation_jobs(&snapshot(&w), &Query::default()).unwrap().skipped,
        1
    );
}

#[test]
fn job_keys_and_filters_are_exact() {
    let (_temp, mut w) = store();
    for n in [7, 8, 9, 127, 128, 129] {
        let mut j = job(&format!("j{n}"), "/x");
        j.idempotency_key = "k".repeat(n);
        j.state = State::Abstained;
        assert_eq!(
            request_delegation_job(&mut w, &j, LIMITS).is_ok(),
            (8..=128).contains(&n)
        );
    }
    let before = snapshot(&w);
    let mut query = decode(
        &json!({"machineId":"desk","jobId":"j9","checkoutPath":"/x","idempotencyKey":"k".repeat(9),"states":["abstained"]}),
    );
    assert_eq!(query_delegation_jobs(&before, &query).unwrap().jobs.len(), 1);
    query.reserving = true;
    assert!(query_delegation_jobs(&before, &query).unwrap().jobs.is_empty());
    edit(
        &mut w,
        "PRAGMA ignore_check_constraints=ON; UPDATE delegation_jobs SET executor_harness='other'; PRAGMA ignore_check_constraints=OFF",
    );
    let tally = query_delegation_model_tally(&snapshot(&w)).unwrap();
    assert_eq!(tally["skipped"], 1);
    assert_eq!(tally["rows"], json!([]));
}

#[test]
fn json_columns_keep_the_escaped_half_of_a_surrogate_pair() {
    let (_temp, mut w) = store();
    insert(&mut w, &job("a", "/x"));
    let excerpt = format!("{}🚀", "a".repeat(3999));
    let patch = json!({"state":"finished","result":{"kind":"error","excerpt":excerpt,"review":null}});
    transition_delegation_job(&mut w, "a", &change(patch)).unwrap();
    let mut evaluation: NewEvaluation = decode(&sample("evaluation"));
    evaluation.checks = vec![format!("{}🚀", "a".repeat(299))];
    record_delegation_evaluation(&mut w, &evaluation).unwrap();
    snapshot(&w)
        .read("cut", |db| {
            let text: String = db.query_row("SELECT result_json FROM delegation_jobs LIMIT 1", [], |r| r.get(0))?;
            let checks: String = db.query_row("SELECT checks_json FROM delegation_evaluations LIMIT 1", [], |r| {
                r.get(0)
            })?;
            assert!(text.contains(r#"\ud83d""#));
            assert!(checks.ends_with(r#"\ud83d"]"#));
            Ok(())
        })
        .unwrap();
}

#[test]
fn missing_qualification_ids_and_unknown_words_are_rejected_before_writing() {
    let mut input = json!({"machineId":"desk","requestDigest":"digest","purpose":"simulation","qualification":sample("qualification")});
    input["purpose"] = json!("other");
    assert!(serde_json::from_value::<RecordQualification>(input.clone()).is_err());
    input["purpose"] = json!("delegation");
    for id in [Value::Null, json!(""), json!(" "), json!(1)] {
        input["qualification"]["qualificationId"] = id;
        assert!(serde_json::from_value::<RecordQualification>(input.clone()).is_err());
    }
    input["qualification"]
        .as_object_mut()
        .unwrap()
        .remove("qualificationId");
    assert!(serde_json::from_value::<RecordQualification>(input).is_err());
    for name in ["author", "kind", "verdict"] {
        let mut e = sample("evaluation");
        e[name] = json!("other");
        assert!(serde_json::from_value::<NewEvaluation>(e).is_err());
    }
}

#[test]
fn invalid_limit_precedes_a_missing_database() {
    let temp = tempfile::TempDir::new().unwrap();
    let path = temp.path().join("missing.sqlite");
    for limit in [0, 201] {
        let answer = read_delegation_jobs(
            &path,
            &Query {
                limit: Some(limit),
                ..Query::default()
            },
        );
        assert_eq!(
            answer,
            json!({"kind":"unavailable","reason":"invalid-input","message":format!("queryDelegationJobs {}: Delegation job limit must be between 1 and 200",path.display())})
        );
    }
    assert_eq!(
        read_delegation_jobs(&path, &Query::default()),
        json!({"kind":"store-missing"})
    );
}
