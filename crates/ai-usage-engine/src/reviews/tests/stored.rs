//! Reviews that an engine before this one left in the store, some of them in rows that cannot be read any more.

use std::process::{Child, Stdio};

use super::*;

const OLD: &str = "attempt-old";

/// A review of the session that began in another checkout, so that only its session stands in the way of the next one.
pub(super) fn left(harness: ExecutorHarness, mark: Option<&str>) -> NewReviewAttempt {
    NewReviewAttempt {
        attempt_id: Some(OLD.to_owned()),
        candidate_id: route(harness),
        declaration: None,
        executor_harness: harness.as_str().to_owned(),
        failure_reason: None,
        idempotency_key: "f".repeat(64),
        launch_session_id: mark.map(str::to_owned),
        machine_id: MACHINE.to_owned(),
        requested_at: NOW.to_owned(),
        reservation: Some(Reservation {
            base_sha: "b".repeat(40),
            head_sha: "a".repeat(40),
            max_concurrent: 8,
            pool_id: route(harness),
        }),
        state: State::Requested,
        target: StoredTarget {
            checkout_origin: Some("desktop-cwd".to_owned()),
            checkout_path: Some("/elsewhere".to_owned()),
            desktop_session_id: None,
            harness: "claude".to_owned(),
            project_label: None,
            session_title: None,
            source_session_id: SESSION.to_owned(),
        },
    }
}

/// One of the same checkout: it is the review that is asked for now.
pub(super) fn left_here(fixture: &Fixture, harness: ExecutorHarness, mark: Option<&str>) -> NewReviewAttempt {
    let place = NamedCheckout {
        origin: "desktop-cwd",
        path: fixture.checkout.to_str().unwrap().to_owned(),
    };
    let left = left(harness, mark);
    NewReviewAttempt {
        idempotency_key: idempotency_key(MACHINE, &session(), Some(&place)),
        target: StoredTarget {
            checkout_path: Some(place.path),
            ..left.target
        },
        ..left
    }
}

impl Fixture {
    /// Leaves this review running, then changes its row as no version of the store would.
    async fn left_running(&self, attempt: NewReviewAttempt, spoilt: &str) {
        self.write(move |writer| {
            let inserted = request_review_attempt(writer, &attempt).unwrap();
            assert!(matches!(inserted, RequestResult::Inserted { .. }));
            let running = Transition {
                at: NOW.to_owned(),
                from_states: None,
                patch: Patch {
                    state: Field::Set(AttemptState::Running),
                    ..Patch::default()
                },
            };
            assert!(change(writer, OLD, &running).unwrap());
        })
        .await;
        if !spoilt.is_empty() {
            self.change_rows(&format!(
                "UPDATE review_attempts SET {spoilt} WHERE attempt_id = '{OLD}'"
            ));
        }
    }

    fn held(&self) -> [Option<String>; 3] {
        self.columns(OLD, ["state", "released_at", "release_evidence"])
    }
}

fn is(state: &str, at: Option<&str>, evidence: Option<&str>) -> [Option<String>; 3] {
    [Some(state), at, evidence].map(|text| text.map(str::to_owned))
}

/// A process with these arguments, for as long as its input is held. It starts no other one, which would have the same
/// arguments until it is a program of its own.
pub(super) fn carries(arguments: &[&str]) -> Child {
    let mut shell = std::process::Command::new("/bin/sh");
    shell.args(["-c", "read -r line", "client"]).args(arguments);
    shell.stdin(Stdio::piped()).spawn().unwrap()
}

/// A process with the mark of the old review.
async fn carries_the_mark(fixture: &Fixture) -> Child {
    let child = carries(&["--session-id", &fixture.mark]);
    let engine = fixture.engine();
    within("the start of a process", async || {
        let scan = find_processes(ExecutorHarness::ClaudeCode, &fixture.mark, &engine.host.environment).await;
        (scan == ProcessScan::Found { pids: vec![child.id()] }).then_some(())
    })
    .await;
    child
}

pub(super) fn end(mut child: Child) {
    child.kill().unwrap();
    child.wait().unwrap();
}

/// The words are those of the other application, which reads the same rows.
const UNREADABLE: &str = r#"scope_json = '{"x":1}'"#;

#[tokio::test]
async fn a_review_whose_process_is_gone_gives_its_place_back_at_the_start() {
    for spoilt in ["", UNREADABLE] {
        let fixture = Fixture::new().await;
        fixture
            .left_running(left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)), spoilt)
            .await;
        let engine = fixture.engine();
        engine.recover().await.unwrap();
        assert_eq!(fixture.held(), is("lost", Some(NOW), Some("process-absent")));
        let [reason] = fixture.columns(OLD, ["failure_reason"]);
        assert_eq!(
            reason.unwrap(),
            "engine restarted while running; no process carries its launch marker, so the reservation is released"
        );
        // Nobody starts it again, and somebody can ask for another one.
        assert_eq!(fixture.reviewers(), Vec::<u32>::new());
        fixture.does(&format!("{INIT}{RESULT}"));
        let next = begun(&engine, ExecutorHarness::ClaudeCode).await;
        ended(&fixture, &engine, &next).await;
    }
}

#[tokio::test]
async fn a_review_whose_process_runs_keeps_its_place_whatever_its_row_says() {
    for spoilt in ["", UNREADABLE] {
        let fixture = Fixture::new().await;
        fixture
            .left_running(left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)), spoilt)
            .await;
        let running = carries_the_mark(&fixture).await;
        let engine = fixture.engine();
        engine.recover().await.unwrap();
        assert_eq!(fixture.held(), is("lost", None, None));
        fixture.does(&format!("{INIT}{RESULT}"));
        let (reason, message) = refused(&fixture, &engine, &route(ExecutorHarness::ClaudeCode)).await;
        assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
        let begins = format!(
            "attempt {OLD} lost contact at {NOW}, and a process carrying --session-id {}",
            fixture.mark
        );
        assert!(message.starts_with(&begins), "{message}");
        // A person cannot say that it has ended either.
        let found = release_of(OLD, "process-found", None, &[running.id()], None);
        assert_eq!(release(&engine, OLD).await, found);
        assert_eq!(fixture.held(), is("lost", None, None));

        end(running);
        let next = begun(&engine, ExecutorHarness::ClaudeCode).await;
        assert_eq!(fixture.held(), is("lost", Some(NOW), Some("process-absent")));
        ended(&fixture, &engine, &next).await;
    }
}

/// Whoever asks could not read an answer that names more.
#[tokio::test]
async fn an_answer_names_no_more_processes_than_it_has_room_for() {
    let fixture = Fixture::new().await;
    fixture
        .left_running(left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)), "")
        .await;
    let most = bounds::RESERVATION_PROCESSES;
    let running: Vec<Child> = (0..=most).map(|_| carries(&["--session-id", &fixture.mark])).collect();
    let engine = fixture.engine();
    within("the start of the processes", async || {
        let scan = find_processes(ExecutorHarness::ClaudeCode, &fixture.mark, &engine.host.environment).await;
        matches!(scan, ProcessScan::Found { pids } if pids.len() > most).then_some(())
    })
    .await;
    engine.recover().await.unwrap();
    let answer = release(&engine, OLD).await;
    assert_eq!(answer["result"], "process-found");
    assert_eq!(answer["pids"].as_array().unwrap().len(), most);
    running.into_iter().for_each(end);
}

/// An attempt of an old version has no mark, one of Codex has none that its process would carry, and one that is no id is
/// none either.
#[tokio::test]
async fn a_review_that_nothing_tells_apart_is_freed_by_the_word_of_a_person_alone() {
    let no_id = format!("{UNREADABLE}, launch_session_id = launch_session_id || '0'");
    for (harness, is_marked, spoilt) in [
        (ExecutorHarness::ClaudeCode, false, ""),
        (ExecutorHarness::Codex, true, ""),
        (ExecutorHarness::Codex, true, UNREADABLE),
        (ExecutorHarness::ClaudeCode, true, &no_id),
    ] {
        let fixture = Fixture::new().await;
        let mark = is_marked.then_some(fixture.mark.as_str());
        fixture.left_running(left(harness, mark), spoilt).await;
        // It would be found, if somebody looked for it.
        let running = carries_the_mark(&fixture).await;
        let engine = fixture.engine();
        engine.recover().await.unwrap();
        assert_eq!(fixture.held(), is("lost", None, None));
        let [reason] = fixture.columns(OLD, ["failure_reason"]);
        assert_eq!(
            reason.unwrap(),
            "engine restarted while running; no independently verifiable process marker is available for this harness; the \
             target stays reserved"
        );
        fixture.does(&format!("{INIT}{RESULT}"));
        let (reason, message) = refused(&fixture, &engine, &route(ExecutorHarness::ClaudeCode)).await;
        assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
        let expected = format!(
            "attempt {OLD} lost contact at {NOW}, and no independently verifiable process marker is available for this \
             harness, so its end cannot be established. If no such review is still running, use “Declare the review ended”"
        );
        assert!(message.starts_with(&expected), "{message}");

        let released = release_of(OLD, "released", Some("operator-declared-ended"), &[], Some(NOW));
        assert_eq!(release(&engine, OLD).await, released);
        assert_eq!(fixture.held(), is("lost", Some(NOW), Some("operator-declared-ended")));
        assert_eq!(
            release(&engine, OLD).await,
            release_of(OLD, "not-held", None, &[], None)
        );
        assert_eq!(
            release(&engine, "unknown").await,
            release_of("unknown", "not-held", None, &[], None)
        );
        let next = begun(&engine, ExecutorHarness::ClaudeCode).await;
        ended(&fixture, &engine, &next).await;
        end(running);
    }
}

/// Its checkout is another one, so it is not the review that is asked for. A session has one at a time.
#[tokio::test]
async fn a_review_of_the_session_that_goes_on_elsewhere_stands_in_the_way() {
    let fixture = Fixture::new().await;
    fixture
        .left_running(left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)), "")
        .await;
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::AttemptAlreadyLive);
    let expected = format!("a review is already running (attempt {OLD}); wait for it to end");
    assert_eq!(message, expected);
    assert_eq!(fixture.held(), is("running", None, None));
}

/// It is not reused, since nobody can say what it is about. Its commits are others and its account is one of Codex, so only
/// the store finds it.
#[tokio::test]
async fn a_review_that_goes_on_and_cannot_be_read_is_named_to_whoever_asks_for_it_again() {
    let fixture = Fixture::new().await;
    let same = left_here(&fixture, ExecutorHarness::Codex, None);
    fixture.left_running(same, UNREADABLE).await;
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::TargetReserved);
    let begins = format!("review attempt {OLD} (running) already holds this review identity");
    assert!(message.starts_with(&begins), "{message}");
    assert_eq!(fixture.held(), is("running", None, None));
}

/// Until then nobody knows which process has ended, and what the start says would be written over the end.
#[tokio::test]
async fn the_end_of_a_client_is_written_after_its_start() {
    let fixture = Fixture::new().await;
    fixture
        .left_running(left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)), "")
        .await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let chosen = Chosen {
        checkout: "unused".to_owned(),
        declaration: reviews.host.rules().await.unwrap().declarations[0].clone(),
        model: None,
    };
    let spec = Spec {
        checkout: fixture.checkout.clone(),
        launch_session_id: fixture.mark.clone(),
        model: None,
        effort: None,
        session_title: None,
        revision: None,
        limits: Limits::default(),
    };
    let stopping = reviews.runs.token();
    let launch = reviews.start_client(OLD, &chosen, &spec, &stopping).await.unwrap();
    let pid = launch.pid;
    let (beginning, ending) = one_after_the_other();
    let followed = reviews.runs.follow(OLD, pid, stopping.clone());
    let following = tokio::spawn(Arc::clone(&reviews).follow(followed, launch, ending));
    // The test holds the service, and so does whoever waits for the end.
    ends(&fixture, &reviews, 2).await;
    is_gone(pid).await;
    // Whatever was asked of the store before is done after this.
    fixture.holds_the_store(|_| ()).await.ends().await;
    assert_eq!(fixture.held(), is("running", None, None));
    drop(beginning);
    following.await.unwrap();
    assert_eq!(fixture.held(), is("finished", None, None));

    // Nobody would know which account pays for it. The decision refuses it before, and the start does so too.
    let codex = Chosen {
        declaration: Declaration {
            harness: ExecutorHarness::Codex,
            ..chosen.declaration.clone()
        },
        ..chosen
    };
    let refused = reviews.start_client(OLD, &codex, &spec, &stopping).await;
    assert_eq!(
        refused.err().unwrap(),
        "identity-changed: Codex requires a pinned account"
    );
}

/// Whoever started it can lose sight of it too, and then it may still run. Only an end that was seen frees its place.
#[tokio::test]
async fn a_review_that_nobody_saw_the_end_of_keeps_its_place() {
    let outcome = |kind| clients::Outcome {
        kind,
        duration_ms: 7,
        exit_code: None,
        failure_reason: Some("the app server is gone".to_owned()),
        native_session_id: None,
        num_turns: None,
        result_excerpt: Some("Half of it".to_owned()),
        result_kind: ResultKind::Error,
        codex: None,
    };
    let fixture = Fixture::new().await;
    fixture.left_running(left(ExecutorHarness::Codex, None), "").await;
    let engine = fixture.engine();
    // Whoever started it waits for nothing any more.
    let ending = || one_after_the_other().1;
    // A defect of the engine itself ends no client.
    engine.write_end(OLD, None, false, ending()).await;
    assert_eq!(fixture.held(), is("lost", None, None));
    let row = fixture.columns(OLD, ["failure_reason", "ended_at", "result_kind"]);
    let reason = "executor-unavailable: the process supervisor stopped unexpectedly";
    assert_eq!(row, [Some(reason.to_owned()), Some(NOW.to_owned()), None]);

    engine.write_end(OLD, Some(outcome(Kind::Lost)), false, ending()).await;
    engine.write_end(OLD, None, true, ending()).await;
    assert_eq!(fixture.held(), is("lost", None, None));
    engine
        .write_end(OLD, Some(outcome(Kind::Failed)), false, ending())
        .await;
    assert_eq!(fixture.held(), is("lost", Some(NOW), Some("outcome-recorded-late")));
    let row = fixture.columns(OLD, ["result_kind", "result_excerpt"]);
    assert_eq!(row, ["error", "Half of it"].map(|text| Some(text.to_owned())));
}

/// Only what a person can declare is asked of them: a review that runs here is no such thing.
#[tokio::test]
async fn what_is_not_lost_is_not_released() {
    let fixture = Fixture::new().await;
    fixture.left_running(left(ExecutorHarness::ClaudeCode, None), "").await;
    assert_eq!(
        release(&fixture.engine(), OLD).await,
        release_of(OLD, "not-held", None, &[], None)
    );
    assert_eq!(fixture.held(), is("running", None, None));
}

/// The time at which contact was lost is told as far as it is one.
#[tokio::test]
async fn a_lost_review_with_a_spoilt_end_still_stands_in_the_way_and_the_refusal_can_be_read() {
    let fixture = Fixture::new().await;
    let spoilt = format!("{UNREADABLE}, state = 'lost', ended_at = '2026-12-06T09:' || char(1) || '00:00.000Z'");
    fixture
        .left_running(left(ExecutorHarness::Codex, Some(&fixture.mark)), &spoilt)
        .await;
    let (reason, message) = refused(&fixture, &fixture.engine(), &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
    assert!(
        message.starts_with(&format!("attempt {OLD} lost contact, and no")),
        "{message}"
    );
}

/// A row that is no JSON any more is no review that somebody could take for lost.
#[tokio::test]
async fn a_store_that_is_damaged_there_stops_the_start_and_nothing_is_changed() {
    let fixture = Fixture::new().await;
    fixture
        .left_running(
            left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)),
            "scope_json = '{'",
        )
        .await;
    let failed = fixture.engine().recover().await;
    assert_eq!(failed.unwrap_err().reason(), "corrupt");
    assert_eq!(fixture.held(), is("running", None, None));
}

/// The process table of this host is read by a program that is looked for on the path of the engine.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_host_that_does_not_show_its_processes_frees_nothing() {
    let fixture = Fixture::new().await;
    fixture
        .left_running(left(ExecutorHarness::ClaudeCode, Some(&fixture.mark)), "")
        .await;
    let mut reviews = fixture.unshared();
    has_variable(&mut reviews.host, "PATH", &fixture.home);
    let engine = Arc::new(reviews);
    engine.recover().await.unwrap();
    assert_eq!(fixture.held(), is("lost", None, None));
    let [reason] = fixture.columns(OLD, ["failure_reason"]);
    let reason = reason.unwrap();
    let begins =
        "engine restarted while running; the process table is not readable (no readable process table on darwin";
    assert!(
        reason.starts_with(begins) && reason.ends_with("; the target stays reserved"),
        "{reason}"
    );

    let (reason, message) = refused(&fixture, &engine, &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
    assert!(
        message.contains("so it cannot tell whether its harness process still runs"),
        "{message}"
    );
    let released = release_of(OLD, "released", Some("operator-declared-ended"), &[], Some(NOW));
    assert_eq!(release(&engine, OLD).await, released);
}

/// Somebody else releases it between the look at it and the word of the person.
#[tokio::test]
async fn a_release_tells_what_the_store_holds_and_not_what_it_wanted_to_write() {
    let before = "2026-10-22T09:59:00.000Z";
    let not_held = release_of(OLD, "not-held", None, &[], None);
    let declared = Some("operator-declared-ended");
    for (elsewhere, expected, kept) in [
        // It was known that no process is left. The declaration is not kept, and it is not told either.
        ("'process-absent'", not_held.clone(), Some("process-absent")),
        // Half of a release holds no place. The declaration completes it, with the time that it has.
        (
            "NULL",
            release_of(OLD, "released", declared, &[], Some(before)),
            declared,
        ),
    ] {
        let began = Moment::now();
        let mut wait = SHORT;
        loop {
            let fixture = Fixture::new().await;
            fixture.left_running(left(ExecutorHarness::ClaudeCode, None), "").await;
            let engine = fixture.engine();
            engine.recover().await.unwrap();
            let statement = format!(
                "UPDATE review_attempts SET released_at = '{before}', release_evidence = {elsewhere}, updated_at = '{before}'"
            );
            let held = fixture
                .holds_the_store(move |writer| {
                    let changed = writer.transaction("fixture", |store| Ok(store.execute(&statement, [])?));
                    assert_eq!(changed.unwrap(), 1);
                })
                .await;
            let releasing = tokio::spawn({
                let engine = Arc::clone(&engine);
                async move { release(&engine, OLD).await }
            });
            tokio::time::sleep(wait).await;
            held.ends().await;
            let told = releasing.await.unwrap();
            let [updated] = fixture.columns(OLD, ["updated_at"]);
            if updated.as_deref() == Some(NOW) {
                // It wrote after the other one, so it had looked before.
                assert_eq!(told, expected);
                assert_eq!(fixture.held(), is("lost", Some(before), kept));
                break;
            }
            // A slow machine looked too late, and then there is nothing to release. It gets more time.
            assert_eq!(told, not_held);
            assert!(began.elapsed() < PATIENCE, "the look at the review takes too long");
            wait *= 2;
        }
    }
}
