use super::{AT, LATER, attempt, change, decode, edit, reason, snapshot, store};
use ai_usage_domain::review::AttemptState;
use ai_usage_store::reviews::{
    Query, query_review_attempts, query_review_target_resolution,
    reservations::{Pool, Provenance, Scope, count_review_reservations_by_pool, query_review_reservations},
};
use ai_usage_store_writer::{
    StoreWriter,
    reviews::{
        Evidence, NewReviewAttempt, RequestResult, State, mark_review_attempts_lost,
        release_review_attempt_reservation, request_review_attempt, transition_review_attempt,
    },
};
use serde_json::{Value, json};

fn insert(w: &mut StoreWriter, a: &NewReviewAttempt) -> Value {
    let mut result = json!(request_review_attempt(w, a).unwrap());
    assert_eq!(result["kind"], "inserted");
    result["attempt"].take()
}

#[test]
fn reservation_validation_precedes_replay_and_refusals_never_reserve() {
    let (_temp, mut w) = store();
    let a = attempt("first", "/checkout");
    insert(&mut w, &a);
    for n in [39, 40, 41, 63, 64, 65] {
        let mut a = attempt("first", "/checkout");
        a.reservation.as_mut().unwrap().head_sha = "b".repeat(n);
        let result = request_review_attempt(&mut w, &a);
        if matches!(n, 40 | 64) {
            assert!(matches!(result, Ok(RequestResult::Reused { .. })));
        } else {
            assert_eq!(reason(result), "invalid-input");
        }
    }
    for i in 0..7 {
        let mut a = attempt("first", "/checkout");
        let r = a.reservation.as_mut().unwrap();
        match i {
            0 => a.reservation = None,
            1 => r.base_sha = "A".repeat(40),
            2 => r.max_concurrent = 0,
            3 => r.max_concurrent = 9_007_199_254_740_992,
            4 => r.pool_id.clear(),
            5 => a.target.checkout_path = None,
            _ => a.target.checkout_path = Some(String::new()),
        }
        assert_eq!(reason(request_review_attempt(&mut w, &a)), "invalid-input");
    }
    let mut refused = attempt("second", "/checkout");
    refused.state = State::Refused;
    refused.idempotency_key = a.idempotency_key;
    refused.reservation = None;
    insert(&mut w, &refused);
    assert_eq!(
        query_review_reservations(&snapshot(&w), "desk").unwrap().holders.len(),
        1
    );
}

#[test]
fn invalid_insert_and_interrupted_recovery_roll_back() {
    let (_temp, mut w) = store();
    let mut invalid = attempt("bad", "relative");
    assert_eq!(reason(request_review_attempt(&mut w, &invalid)), "storage-failure");
    invalid.target.checkout_path = Some("/a".into());
    insert(&mut w, &invalid);
    let mut b = attempt("b", "/b");
    b.reservation.as_mut().unwrap().max_concurrent = 2;
    insert(&mut w, &b);
    edit(
        &mut w,
        "CREATE TRIGGER interrupt BEFORE UPDATE ON review_attempts WHEN OLD.attempt_id='b' BEGIN SELECT RAISE(ROLLBACK,'interrupted'); END",
    );
    assert_eq!(
        reason(mark_review_attempts_lost(&mut w, "desk", LATER, |_| "gone".into())),
        "storage-failure"
    );
    let rows = query_review_attempts(&snapshot(&w), &Query::default()).unwrap();
    assert_eq!(rows.attempts.len(), 2);
    assert!(rows.attempts.iter().all(|v| v["state"] == "requested"));
}

#[test]
fn forbidden_moves_and_heartbeats_do_not_free_a_lost_row() {
    let (_temp, mut w) = store();
    let a = attempt("a", "/a");
    insert(&mut w, &a);
    let mut step: ai_usage_store_writer::reviews::Transition = change(json!({"state":"starting"}));
    step.from_states = Some(vec![AttemptState::Running]);
    assert_eq!(reason(transition_review_attempt(&mut w, "a", &step)), "invalid-input");
    for patch in [json!({"state":"refused"}), json!({"state":"requested"})] {
        assert_eq!(
            transition_review_attempt(&mut w, "a", &change(patch)).unwrap()["applied"],
            false
        );
    }
    assert_eq!(
        release_review_attempt_reservation(&mut w, "a", AT, Evidence::ProcessAbsent, None).unwrap(),
        json!({"applied":false})
    );
    for next in ["starting", "running", "running", "lost"] {
        assert_eq!(
            transition_review_attempt(&mut w, "a", &change(json!({"state":next}))).unwrap()["applied"],
            true
        );
    }
    assert_eq!(
        transition_review_attempt(&mut w, "a", &change(json!({}))).unwrap()["applied"],
        false
    );
    let mut heartbeat: ai_usage_store_writer::reviews::Transition = change(json!({}));
    heartbeat.from_states = Some(vec![AttemptState::Lost]);
    assert_eq!(
        transition_review_attempt(&mut w, "a", &heartbeat).unwrap()["applied"],
        true
    );
    assert!(matches!(
        request_review_attempt(&mut w, &a),
        Ok(RequestResult::Reused { .. })
    ));
    edit(
        &mut w,
        "UPDATE review_attempts SET release_evidence='operator-declared-ended'",
    );
    let first = release_review_attempt_reservation(&mut w, "a", AT, Evidence::ProcessAbsent, None).unwrap();
    assert_eq!(
        first,
        json!({"applied":true,"recorded":true,"releasedAt":AT,"releaseEvidence":"process-absent"})
    );
    edit(&mut w, "UPDATE review_attempts SET release_evidence=NULL");
    let outcome = decode(&json!({"exitCode":0}));
    let second =
        release_review_attempt_reservation(&mut w, "a", LATER, Evidence::OutcomeRecordedLate, Some(&outcome)).unwrap();
    assert_eq!(second["releasedAt"], AT);
    assert_eq!(second["recorded"], true);
    let row = &query_review_attempts(&snapshot(&w), &Query::default())
        .unwrap()
        .attempts[0];
    assert_eq!(row["state"], "lost");
    assert!(row["startedAt"].is_null() && row["scope"].is_null() && row["guarantee"].is_null());
    assert_eq!(row["exitCode"], 0);
}

#[test]
fn a_refused_shape_can_be_released_and_bad_json_still_blocks() {
    let (_temp, mut w) = store();
    let a = attempt("a", "/a");
    insert(&mut w, &a);
    edit(
        &mut w,
        "UPDATE review_attempts SET validations_json='{}',launch_session_id='bad',ended_at='bad',state='lost'",
    );
    let page = query_review_attempts(&snapshot(&w), &Query::default()).unwrap();
    assert_eq!(page.skipped, 1);
    assert_eq!(
        page.unreadable,
        vec![
            json!({"attemptId":"a","state":"lost","executorHarness":"claude-code","endedAt":null,"releasedAt":null,"launchSessionId":null})
        ]
    );
    edit(
        &mut w,
        "UPDATE review_attempts SET scope_json='bad',declaration_json='null',base_sha=NULL,head_sha=NULL",
    );
    assert_eq!(
        reason(query_review_attempts(&snapshot(&w), &Query::default())),
        "corrupt"
    );
    assert!(matches!(
        request_review_attempt(&mut w, &a),
        Ok(RequestResult::TargetReserved { .. })
    ));
    let holders = query_review_reservations(&snapshot(&w), "desk").unwrap().holders;
    assert!(matches!(holders[0].scope, Scope::Checkout { .. }));
    let counts = count_review_reservations_by_pool(
        &holders,
        &[
            Pool {
                harness: "claude-code",
                pool_id: "one",
            },
            Pool {
                harness: "codex",
                pool_id: "two",
            },
        ],
    );
    assert_eq!(counts["one"], 1);
    assert_eq!(counts["two"], 0);
    edit(
        &mut w,
        "UPDATE review_attempts SET scope_json=json_object('baseSha',replace(hex(zeroblob(20)),'0','a'),'headSha',replace(hex(zeroblob(20)),'0','b'))",
    );
    let holders = query_review_reservations(&snapshot(&w), "desk").unwrap().holders;
    assert!(matches!(
        holders[0].scope,
        Scope::Revision {
            provenance: Provenance::RecordedScope,
            ..
        }
    ));
    edit(&mut w, "UPDATE review_attempts SET checkout_path=NULL");
    assert!(matches!(
        query_review_reservations(&snapshot(&w), "desk").unwrap().holders[0].scope,
        Scope::Machine
    ));
    release_review_attempt_reservation(&mut w, "a", LATER, Evidence::OperatorDeclaredEnded, None).unwrap();
    assert!(
        query_review_reservations(&snapshot(&w), "desk")
            .unwrap()
            .holders
            .is_empty()
    );
}

#[test]
fn held_rows_displace_the_oldest_refusals_and_filters_still_apply() {
    let (_temp, mut w) = store();
    insert(&mut w, &attempt("a", "/a"));
    for i in 0..50 {
        let mut a = attempt(&format!("r{i:02}"), "/a");
        a.state = State::Refused;
        insert(&mut w, &a);
    }
    let s = snapshot(&w);
    for n in [0, 1, 49, 50, 51] {
        let q = decode(&json!({"limit":n,"target":{"harness":"claude","sourceSessionId":"one"},"machineId":"desk"}));
        let page = query_review_attempts(&s, &q);
        if n == 0 || n > 50 {
            assert_eq!(reason(page), "invalid-input");
            continue;
        }
        let page = page.unwrap();
        assert!(page.truncated);
        assert_eq!(page.attempts.len(), n);
        assert_eq!(page.attempts.last().unwrap()["attemptId"], "a");
    }
    let filtered = query_review_attempts(&s, &decode(&json!({"states":["refused"],"limit":1}))).unwrap();
    assert_eq!(filtered.attempts[0]["attemptId"], "r49");
    let facts = query_review_target_resolution(&s, "desk", "claude", "one", None).unwrap();
    assert_eq!(facts, json!({"desktop":null,"session":null}));
}

#[test]
fn review_text_and_list_bounds_use_utf16_units() {
    for delta in [-1, 0, 1] {
        let (_temp, mut w) = store();
        let size = |n: usize| n.checked_add_signed(delta).unwrap();
        let mut a = attempt("a", "/a");
        a.target.session_title = Some("x".repeat(size(256)));
        a.failure_reason = Some("x".repeat(size(512)));
        let row = insert(&mut w, &a);
        assert_eq!(
            row["target"]["sessionTitle"].as_str().unwrap().len(),
            size(256).min(256)
        );
        assert_eq!(row["failureReason"].as_str().unwrap().len(), size(512).min(512));
        let patch = json!({"validations":vec!["x";size(32)],"resultExcerpt":format!("{}🦀","x".repeat(size(4000)-2))});
        transition_review_attempt(&mut w, "a", &change(patch)).unwrap();
        let row = &query_review_attempts(&snapshot(&w), &Query::default())
            .unwrap()
            .attempts[0];
        let excerpt = row["resultExcerpt"].as_str().unwrap();
        assert_eq!(excerpt.encode_utf16().count(), size(4000).min(4000));
        assert_eq!(excerpt.ends_with('�'), delta == 1);
        assert_eq!(row["validations"].as_array().unwrap().len(), size(32).min(32));
        let mut b = attempt("b", "/b");
        b.state = State::Refused;
        b.declaration = Some(json!("x".repeat(size(8192) - 2)));
        assert_eq!(request_review_attempt(&mut w, &b).is_ok(), delta <= 0);
    }
}

#[test]
fn desktop_target_requires_the_transcript_even_with_an_explicit_desktop_id() {
    let (_temp, mut w) = store();
    edit(
        &mut w,
        "INSERT INTO claude_desktop_sessions (
        machine_id,desktop_session_id,account_directory,organization_directory,cli_session_id,
        prior_cli_session_ids_json,file_path,file_modified_at,observed_at,format,content_hash,title,title_source,
        created_at,last_activity_at,archived,cwd,written_branches_json,open_suggestions_json,resolved_suggestions_json,
        declared_pull_requests_json,side_session_notes_json,first_imported_at,last_imported_at)
        VALUES ('desk','desktop','a','o','transcript','[]','/fixture','','','known','hash','Example','title','','',
            0,'/cwd','[]','[]','[]','[]','[]','','')",
    );
    let s = snapshot(&w);
    let resolve =
        |harness, source, desktop| query_review_target_resolution(&s, "desk", harness, source, desktop).unwrap();
    assert_eq!(resolve("claude", "transcript", None)["desktop"]["cwd"], "/cwd");
    assert_eq!(
        resolve("claude", "transcript", Some("desktop"))["desktop"]["title"],
        "Example"
    );
    assert!(resolve("codex", "transcript", None)["desktop"].is_null());
    assert!(resolve("claude", "transcript", Some("other"))["desktop"].is_null());
    assert!(resolve("claude", "other", Some("desktop"))["desktop"].is_null());
}

#[test]
fn stores_before_frozen_revisions_widen_reservations_and_report_missing_columns() {
    let (_temp, mut w) = store();
    insert(&mut w, &attempt("a", "/a"));
    edit(
        &mut w,
        "DROP TABLE delegation_jobs; ALTER TABLE review_attempts DROP COLUMN head_sha",
    );
    let holders = query_review_reservations(&snapshot(&w), "desk").unwrap().holders;
    assert!(matches!(holders[0].scope, Scope::Checkout { .. }));
    edit(&mut w, "ALTER TABLE review_attempts DROP COLUMN native_turn_id");
    assert_eq!(
        reason(query_review_attempts(&snapshot(&w), &Query::default())),
        "schema-too-old"
    );
}

#[test]
fn the_complete_read_limit_never_allows_the_next_holder_to_be_lost() {
    use ai_usage_store::reviews::MAX_RECORDS;
    let (_temp, mut w) = store();
    w.transaction("fixture", |db| {
        db.execute(
            "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?)
          INSERT INTO review_attempts(attempt_id,machine_id,idempotency_key,action,target_harness,source_session_id,
            checkout_path,candidate_id,executor_harness,state,requested_at,updated_at)
          SELECT n,'desk',n,'read-only-review','claude','one','/other','c','claude-code','requested',?2,?2 FROM seq",
            (MAX_RECORDS - 1, AT),
        )?;
        Ok(())
    })
    .unwrap();
    let mut a = attempt("a", "/a");
    a.reservation.as_mut().unwrap().max_concurrent = 50_000;
    insert(&mut w, &a);
    assert_eq!(
        query_review_reservations(&snapshot(&w), "desk").unwrap().holders.len(),
        MAX_RECORDS
    );
    a.attempt_id = Some("b".into());
    a.idempotency_key = "next".into();
    a.target.checkout_path = Some("/b".into());
    assert_eq!(reason(request_review_attempt(&mut w, &a)), "storage-failure");
    edit(
        &mut w,
        "INSERT INTO review_attempts(attempt_id,machine_id,idempotency_key,action,target_harness,source_session_id,
        candidate_id,executor_harness,state,requested_at,updated_at) VALUES('extra','desk','extra','read-only-review',
        'claude','one','c','claude-code','requested','t','t')",
    );
    assert_eq!(
        reason(query_review_reservations(&snapshot(&w), "desk")),
        "storage-failure"
    );
    assert_eq!(
        reason(mark_review_attempts_lost(&mut w, "desk", AT, |_| "gone".into())),
        "storage-failure"
    );
}

#[test]
fn review_scope_and_guarantee_have_strict_nested_shapes() {
    let (_temp, mut w) = store();
    insert(&mut w, &attempt("a", "/a"));
    let file =
        json!({"additions":1,"deletions":0,"coverage":"complete","path":"file","previousPath":null,"status":"added"});
    let scope = json!({"base":"first-parent","baseSha":"a".repeat(40),"fileCount":65,"files":[file],"headSha":"b".repeat(40),
        "includedBytes":10,"includedLines":1,"kind":"commit","parentCount":1,"patchBytes":10,"patchLines":1,
        "patchSha256":"a".repeat(64),"repositoryPrefix":"src/","subject":null,"truncated":false,"workingTreeDirty":false});
    let guarantee = json!({"cliVersion":"1","effort":null,"managedSettings":"absent","model":null,"safeMode":true,"settingSources":[],"tools":["Read"]});
    let mut patch = json!({"scope":scope,"guarantee":guarantee,"nativeSessionId":"native","nativeTurnId":"turn","stopRequestedAt":AT,"stopConfirmedAt":LATER});
    let mut check = |patch: &Value, valid: bool| {
        transition_review_attempt(&mut w, "a", &change(patch.clone())).unwrap();
        let page = query_review_attempts(&snapshot(&w), &Query::default()).unwrap();
        assert_eq!(page.skipped, usize::from(!valid));
    };
    for n in [63, 64, 65] {
        patch["scope"]["files"] = json!(vec![&file; n]);
        check(&patch, n <= 64);
    }
    patch["scope"] = scope;
    for n in [1023, 1024, 1025] {
        patch["scope"]["files"][0]["path"] = json!("f".repeat(n));
        check(&patch, n <= 1024);
    }
    patch["scope"] = Value::Null;
    for n in [511, 512, 513] {
        patch["validations"] = json!(["v".repeat(n)]);
        check(&patch, n <= 512);
    }
    patch["validations"] = json!([]);
    patch["guarantee"]["tools"] = json!(["Read", "Read"]);
    check(&patch, false);
    patch["guarantee"] = json!({"kind":"codex-app-server","approvalPolicy":"never","sandbox":"read-only","model":"m","effort":null,
        "networkAccess":false,"managedPolicy":"inherited","externalTools":"disabled","cliVersion":"1","accountFingerprint":"a".repeat(16)});
    check(&patch, true);
    patch["guarantee"]["networkAccess"] = json!(true);
    check(&patch, false);
}

#[test]
fn an_interrupted_insert_leaves_neither_a_key_nor_a_pool_slot() {
    let (_temp, mut w) = store();
    let a = attempt("a", "/a");
    edit(
        &mut w,
        "CREATE TRIGGER stop AFTER INSERT ON review_attempts BEGIN SELECT RAISE(ROLLBACK,'interrupted'); END",
    );
    assert_eq!(reason(request_review_attempt(&mut w, &a)), "storage-failure");
    assert!(
        query_review_reservations(&snapshot(&w), "desk")
            .unwrap()
            .holders
            .is_empty()
    );
    edit(&mut w, "DROP TRIGGER stop");
    insert(&mut w, &a);
}

#[test]
fn an_attempt_key_is_held_even_if_the_frozen_target_has_changed() {
    let (_temp, mut w) = store();
    let mut a = attempt("a", "/a");
    insert(&mut w, &a);
    a.reservation.as_mut().unwrap().head_sha = "c".repeat(40);
    edit(
        &mut w,
        "CREATE TRIGGER stop BEFORE UPDATE ON review_attempts BEGIN SELECT RAISE(ABORT,'no write'); END",
    );
    assert!(matches!(
        request_review_attempt(&mut w, &a),
        Ok(RequestResult::Reused { .. })
    ));
    edit(
        &mut w,
        "DROP TRIGGER stop; UPDATE review_attempts SET state='lost',validations_json='{}'",
    );
    let result = json!(request_review_attempt(&mut w, &a).unwrap());
    assert_eq!(result["kind"], "target-reserved");
    assert!(
        result["message"]
            .as_str()
            .unwrap()
            .contains("already holds this review identity")
    );
    a.machine_id = "other".into();
    assert_eq!(reason(request_review_attempt(&mut w, &a)), "corrupt");
}

#[test]
fn the_busy_message_names_eight_occupants_but_the_count_includes_everyone() {
    let (_temp, mut w) = store();
    for n in 1..=9 {
        let mut a = attempt(&format!("row{n}"), &format!("/path{n}"));
        a.reservation.as_mut().unwrap().max_concurrent = n;
        insert(&mut w, &a);
        if n >= 7 {
            let result = json!(request_review_attempt(&mut w, &attempt("new", "/new")).unwrap());
            assert_eq!(result["count"], n);
            assert_eq!(result["holders"].as_array().unwrap().len(), usize::try_from(n).unwrap());
            assert_eq!(
                result["message"].as_str().unwrap().matches("review attempt").count(),
                usize::try_from(n.min(8)).unwrap()
            );
        }
    }
}

#[test]
fn invalid_declarations_make_the_pool_unknown_without_hiding_the_attempt() {
    let (_temp, mut w) = store();
    for n in [7, 8, 9, 31, 32, 33] {
        let mut a = attempt(&format!("row{n}"), "/a");
        a.state = State::Refused;
        let declaration = a.declaration.as_mut().unwrap();
        if n < 10 {
            declaration["model"] = json!("main");
            declaration["alternateModels"] = json!((0..n).map(|i| format!("alt{i}")).collect::<Vec<_>>());
        } else {
            declaration["targets"] = json!(vec![json!({"kind":"any-local-session"}); n]);
        }
        let row = insert(&mut w, &a);
        assert_eq!(row["declaration"].is_null(), matches!(n, 9 | 33));
    }
}

#[test]
fn target_and_identity_bounds_are_enforced_by_insert_readback() {
    let (_temp, mut w) = store();
    for n in [511, 512, 513, 4095, 4096, 4097] {
        let mut a = attempt(&format!("row{n}"), "/a");
        a.state = State::Refused;
        if n <= 513 {
            a.candidate_id = "x".repeat(n);
        } else {
            a.target.checkout_path = Some(format!("/{}", "x".repeat(n - 1)));
        }
        assert_eq!(request_review_attempt(&mut w, &a).is_ok(), !matches!(n, 513 | 4097));
    }
}

#[test]
fn resolution_takes_the_first_matching_native_session_of_the_current_revision() {
    let (_temp, mut w) = store();
    w.transaction("fixture",|db|{
        db.execute_batch("INSERT INTO served_report_revisions (
            revision,capture_fingerprint,private_capture_fingerprint,config_fingerprint,usage_store_generation,
            machine_fleet_generation,projection_schema_version,generated_at,published_at,expires_at,complete,
            row_count,segment_count,filter_key_count,rows_bytes,support_bytes,projection_bytes)
            VALUES('current','c','p','f',0,0,1,'2026-10-25T10:00:00.000Z',0,1,1,2,0,0,0,0,0);
            INSERT INTO served_report_current(singleton,revision) VALUES(1,'current')")?;
        // The sorting keys and counters play no part in locating the native transcript.
        let mut columns=db.prepare("SELECT name,type FROM pragma_table_info('served_report_rows')
            WHERE [notnull]=1 ORDER BY cid LIMIT 128")?;
        let mut names=Vec::new();
        let mut expressions=Vec::new();
        let mut rows=columns.query([])?;
        while let Some(row)=rows.next()?{
            let name:String=row.get(0)?;
            expressions.push(match name.as_str(){
                "revision"=>"'current'",
                "ordinal"=> "?1",
                "row_id"=>"CAST(?1 AS TEXT)",
                "source_row_json"=>"?2",
                "source_authority"=>"'local-observed'",
                "machine_id"=>"'desk'",
                "project_label"=>"'Fixture'",
                _ if row.get::<_,String>(1)?=="TEXT"=>"''",
                _=>"0",
            });
            names.push(name);
        }
        let sql=format!("INSERT INTO served_report_rows({}) VALUES({})",names.join(", "),expressions.join(", "));
        for ordinal in [2,1]{
            let source=json!({"name":format!("row{ordinal}"),"source":{"harnessKey":"codex","sourceSessionId":"native","sourcePath":"/fixture"}});
            db.execute(&sql,(ordinal,source.to_string()))?;
        }
        Ok(())
    }).unwrap();
    let s = snapshot(&w);
    let resolve = |machine, source| query_review_target_resolution(&s, machine, "codex", source, None).unwrap();
    assert_eq!(
        resolve("desk", "native")["session"],
        json!({"name":"row1","projectLabel":"Fixture","sourcePath":"/fixture"})
    );
    assert!(resolve("desk", "different")["session"].is_null());
    assert!(resolve("other", "native")["session"].is_null());
}
