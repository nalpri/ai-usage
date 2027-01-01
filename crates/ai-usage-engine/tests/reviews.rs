//! Reviews with the engine as a program: what whoever asks is told, what the engine says of them, and what is left when it
//! dies at the worst moment. The rules themselves are tested beside the code.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "an answer nobody expects fails its test"
)]

mod handed;
#[path = "reviewed/machine.rs"]
mod machine;
mod reviewed;
mod support;

use ai_usage_control::command::Command;
use ai_usage_control::envelope::Cancellation;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::output::{Attempt, AttemptRefusal, AttemptStop, Output, ReleaseEvidence, ReservationRelease};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::review::AttemptState;
use handed::ask;
use machine::{MACHINE, holds_the_store, is, is_gone, lets, review, reviewable, reviewer, root, rows};
use reviewed::{BEGAN, FINDING, INIT, RESULT, TITLE, alone_until, answers_late, claude, git, route, until};
use rusqlite::Connection;
use rustix::process::Signal;
use serde_json::{Value, json};
use support::{Engine, Machine};
use tokio_util::sync::CancellationToken;

/// The attempt that began, or that was there already.
async fn begun(machine: &Machine) -> Attempt {
    match ask(machine, review()).await {
        Ok(Output::ReviewAttempt { attempt, refusal: None }) => attempt,
        other => panic!("{other:?}"),
    }
}

async fn refused(machine: &Machine) -> (AttemptRefusal, String) {
    match ask(machine, review()).await {
        Ok(Output::ReviewAttempt {
            refusal: Some(refusal), ..
        }) => (refusal.reason, refusal.message),
        other => panic!("{other:?}"),
    }
}

async fn stopped(machine: &Machine, attempt_id: &str) -> AttemptStop {
    let command = Command::StopReviewAttempt {
        attempt_id: attempt_id.to_owned(),
    };
    match ask(machine, command).await {
        Ok(Output::ReviewAttemptStop { result, .. }) => result,
        other => panic!("{other:?}"),
    }
}

/// How the reservation ended, on what evidence, and the processes that stood against it.
async fn released(machine: &Machine, attempt_id: &str) -> (ReservationRelease, Option<ReleaseEvidence>, Vec<u64>) {
    let command = Command::ReleaseReviewReservation {
        attempt_id: attempt_id.to_owned(),
    };
    match ask(machine, command).await {
        Ok(Output::ReviewReservationRelease {
            result, evidence, pids, ..
        }) => (result, evidence, pids),
        other => panic!("{other:?}"),
    }
}

/// Ends it as a host that goes down does.
async fn dies(engine: Engine) {
    engine.signal(Signal::KILL);
    assert_eq!(engine.ended().await.0, None);
}

/// What an engine that is ready said first. What it says of the files that were left behind comes later.
fn first_line(engine: &Engine) -> String {
    engine.errors().lines().next().unwrap_or_default().to_owned()
}

/// The state of a review and why, and what let go of its place.
fn told(row: &Value) -> Value {
    json!([row["state"], row["failureReason"], row["releaseEvidence"]])
}

/// The answer to the first one was lost, so the same command comes again.
#[tokio::test]
async fn a_command_that_is_told_twice_starts_one_review_which_the_log_only_names() {
    let machine = reviewable(&format!("say 'a private word'\n{}{INIT}{RESULT}", until("go")));
    let engine = machine.serve().await;
    let (client, never) = (machine.client(), CancellationToken::new());
    let run = Execution::new(review(), 5);
    let first = client.complete(&run, &never).await.unwrap().output;
    assert_eq!(client.complete(&run, &never).await.unwrap().output, first);
    let Output::ReviewAttempt { attempt, refusal: None } = first else {
        panic!("{first:?}");
    };
    assert_eq!((attempt.reused, attempt.state), (false, AttemptState::Starting));
    // So does another command that asks for the same.
    let again = Attempt {
        reused: true,
        ..attempt.clone()
    };
    assert_eq!(begun(&machine).await, again);
    assert_eq!(
        released(&machine, &attempt.attempt_id).await.0,
        ReservationRelease::NotHeld
    );
    assert_eq!(stopped(&machine, "unknown").await, AttemptStop::NotOwned);

    lets(&machine, "go");
    let row = is(&machine, "finished").await;
    assert_eq!(
        (&row["attemptId"], &row["resultExcerpt"]),
        (&json!(attempt.attempt_id), &json!(FINDING))
    );
    assert_eq!(stopped(&machine, &attempt.attempt_id).await, AttemptStop::AlreadyEnded);
    assert_eq!((machine.noted("launches").len(), rows(&machine).len()), (1, 1));

    let (code, said) = engine.stop().await;
    let route = route(MACHINE, ExecutorHarness::ClaudeCode);
    let head = git(&root(&machine).join("work/checkout"), &["rev-parse", "HEAD"]);
    let (id, pid) = (&attempt.attempt_id, &row["pid"]);
    let expected = format!(
        "usage-engine delegation=admitted-review route={route} pool={route} head={head}\n\
         usage-engine review-attempt=starting attempt={id} pid={pid}\n\
         usage-engine review-attempt=finished attempt={id} exit=0 turns=4 applied=true late=false\n"
    );
    assert_eq!((code, said), (Some(0), expected));
    // Neither what the client was told nor what it said is in the log of events.
    let prompt = machine.noted("prompt");
    let logs = machine.names_in("logs").into_iter();
    let logs: String = logs
        .map(|name| std::fs::read_to_string(machine.path("logs").join(name)).unwrap())
        .collect();
    assert!(prompt.len() > 3 && logs.contains("start-review-attempt"), "{logs}");
    let said = prompt.iter().map(String::as_str).filter(|line| line.len() > 8);
    for private in said.chain([FINDING, TITLE, "a private word", "native-engine-1"]) {
        assert!(!logs.contains(private), "{private}");
    }
}

/// The web page is closed, or its server is gone.
#[tokio::test]
async fn a_review_goes_on_when_nobody_waits_for_its_start_any_more() {
    let machine = reviewable("");
    machine.behaves_always(&answers_late(&format!("{INIT}{RESULT}")));
    let _engine = machine.serve().await;
    let run = Execution::new(review(), 5);
    let id = run.command_id.clone();
    let client = machine.client();
    let asking = tokio::spawn(async move { client.complete(&run, &CancellationToken::new()).await });
    machine.has("home/asked").await;
    asking.abort();
    assert!(asking.await.unwrap_err().is_cancelled());
    // It is past the point where it could be taken back.
    let cancelled = machine.client().cancel(&id).await.unwrap();
    assert_eq!(cancelled.disposition, Cancellation::Finishing);

    lets(&machine, "answer");
    let row = is(&machine, "finished").await;
    assert_eq!(
        (&row["resultExcerpt"], &row["pid"]),
        (&json!(FINDING), &json!(reviewer(&machine)))
    );
    assert_eq!(machine.noted("launches").len(), 1);
}

#[tokio::test]
async fn an_engine_that_ends_stops_its_review_and_writes_its_end_first() {
    let machine = reviewable(&format!("{INIT}stay"));
    let engine = machine.serve().await;
    let id = begun(&machine).await.attempt_id;
    is(&machine, "running").await;
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0), "{said}");
    machine.has_no_client_left().await;
    let row = is(&machine, "failed").await;
    let reason =
        "stopped at engine shutdown: the engine terminated its process and saw it exit (terminated by the engine)";
    assert_eq!(told(&row), json!(["failed", reason, null]));
    assert_eq!(row["pid"], reviewer(&machine));
    let said: Vec<&str> = said.lines().skip(2).collect();
    assert_eq!(said.len(), 2, "{said:?}");
    let begins = format!("usage-engine review-attempt=stopped attempt={id} exit=");
    assert!(
        said[0].starts_with(&begins) && said[0].ends_with(" turns=null applied=true late=false"),
        "{said:?}"
    );
    assert_eq!(said[1], "usage-engine review-attempt=stopped count=1 phase=shutdown");

    // The next engine has nothing to make up for.
    let engine = machine.serve().await;
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    assert_eq!(told(&rows(&machine)[0]), told(&row));
}

/// It is written down before the client is asked anything, and no client has begun.
#[tokio::test]
async fn a_review_that_was_only_reserved_when_the_engine_died_is_free_after_a_restart() {
    let machine = reviewable("");
    machine.behaves_always(&answers_late(&format!("{INIT}{RESULT}")));
    let engine = machine.serve().await;
    let run = Execution::new(review(), 5);
    let client = machine.client();
    let asking = tokio::spawn(async move { client.complete(&run, &CancellationToken::new()).await });
    machine.has("home/asked").await;
    is(&machine, "requested").await;
    dies(engine).await;
    asking.abort();

    let engine = machine.serve().await;
    let row = &rows(&machine)[0];
    let reason =
        "engine restarted while requested; no process carries its launch marker, so the reservation is released";
    assert_eq!(told(row), json!(["lost", reason, "process-absent"]));
    assert_eq!(
        first_line(&engine),
        "usage-engine review-attempt=lost count=1 held=0 phase=startup"
    );
    lets(&machine, "answer");
    assert!(!begun(&machine).await.reused);
    is(&machine, "finished").await;
    // Only what was asked for afterwards was started.
    assert_eq!((machine.noted("launches").len(), rows(&machine).len()), (1, 2));
}

/// The engine dies once the client has begun, and could not write down yet that it is there.
#[tokio::test]
async fn a_client_that_was_started_right_before_the_engine_died_keeps_the_place_of_its_review() {
    let machine = reviewable("");
    machine.behaves_always(&answers_late(&alone_until("go", BEGAN)));
    let engine = machine.serve().await;
    let run = Execution::new(review(), 5);
    let client = machine.client();
    let asking = tokio::spawn(async move { client.complete(&run, &CancellationToken::new()).await });
    machine.has("home/asked").await;
    let store = holds_the_store(&machine);
    lets(&machine, "answer");
    machine.has("home/began").await;
    dies(engine).await;
    store.execute_batch("ROLLBACK").unwrap();
    asking.abort();
    let row = &rows(&machine)[0];
    assert_eq!((&row["state"], &row["pid"]), (&json!("requested"), &Value::Null));
    keeps_its_place_until_it_is_gone(&machine, "requested").await;
}

#[tokio::test]
async fn a_client_that_ran_when_the_engine_died_keeps_the_place_of_its_review() {
    let machine = reviewable(&alone_until("go", INIT));
    let engine = machine.serve().await;
    begun(&machine).await;
    is(&machine, "running").await;
    dies(engine).await;
    keeps_its_place_until_it_is_gone(&machine, "running").await;
}

/// The client of the last review goes on without an engine, and ends when it is let `go`.
async fn keeps_its_place_until_it_is_gone(machine: &Machine, state: &str) {
    let pid = reviewer(machine);
    let engine = machine.serve().await;
    let row = &rows(machine)[0];
    let reason = format!(
        "engine restarted while {state}; a process carrying its launch marker still runs (pid {pid}); it is not adopted \
         or stopped, and the target stays reserved"
    );
    assert_eq!(told(row), json!(["lost", reason, null]));
    assert_eq!(
        first_line(&engine),
        "usage-engine review-attempt=lost count=1 held=1 phase=startup"
    );
    let id = row["attemptId"].as_str().unwrap();
    let (reason, message) = refused(machine).await;
    assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
    assert!(message.contains(&format!("still runs (pid {pid})")), "{message}");
    let found = (ReservationRelease::ProcessFound, None, vec![u64::from(pid)]);
    assert_eq!(released(machine, id).await, found);
    assert_eq!(stopped(machine, id).await, AttemptStop::NotOwned);
    assert_eq!(machine.noted("launches").len(), 1);

    lets(machine, "go");
    is_gone(pid).await;
    machine.behaves_always(&claude(&format!("{INIT}{RESULT}")));
    assert!(!begun(machine).await.reused);
    is(machine, "finished").await;
    let old = rows(machine).into_iter().find(|row| row["attemptId"] == id).unwrap();
    assert_eq!(
        (&old["state"], &old["releaseEvidence"]),
        (&json!("lost"), &json!("process-absent"))
    );
    assert_eq!(machine.noted("launches").len(), 2);
}

/// What it answered is lost with the engine. It is not asked again by itself, and its place is free.
#[tokio::test]
async fn a_review_that_ended_without_being_written_down_is_lost_and_free_after_a_restart() {
    let machine = reviewable(&format!("{INIT}{}{RESULT}", until("go")));
    let engine = machine.serve().await;
    begun(&machine).await;
    is(&machine, "running").await;
    let store = holds_the_store(&machine);
    lets(&machine, "go");
    is_gone(reviewer(&machine)).await;
    dies(engine).await;
    store.execute_batch("ROLLBACK").unwrap();
    is(&machine, "running").await;

    let engine = machine.serve().await;
    let row = &rows(&machine)[0];
    let reason = "engine restarted while running; no process carries its launch marker, so the reservation is released";
    assert_eq!(told(row), json!(["lost", reason, "process-absent"]));
    assert_eq!(row["resultExcerpt"], Value::Null);
    assert_eq!(
        first_line(&engine),
        "usage-engine review-attempt=lost count=1 held=0 phase=startup"
    );
    assert_eq!(machine.noted("launches").len(), 1);
    begun(&machine).await;
    is(&machine, "finished").await;
    assert_eq!(machine.noted("launches").len(), 2);
}

/// Another program writes for longer than the engine waits. Whoever asked can ask again, and no client was started.
#[tokio::test]
async fn a_store_that_stays_busy_fails_the_command_and_starts_nothing() {
    let machine = reviewable(&format!("{INIT}{RESULT}"));
    let engine = machine.serve().await;
    let store = holds_the_store(&machine);
    let refused = ask(&machine, review()).await.unwrap_err();
    let expected = (ErrorCode::CommandFailed.as_str(), "Usage engine command failed.");
    assert_eq!((refused.0.as_str(), refused.1.as_str()), expected);
    store.execute_batch("ROLLBACK").unwrap();
    assert_eq!((rows(&machine).len(), machine.noted("launches").len()), (0, 0));
    begun(&machine).await;
    is(&machine, "finished").await;
    drop(engine);
}

/// The store takes everything but what is said of a review. The client is stopped all the same, and the next engine puts
/// right what is written of it.
#[tokio::test]
async fn an_engine_that_cannot_write_the_end_of_its_review_does_not_end_well() {
    let machine = reviewable(&format!("{INIT}stay"));
    let engine = machine.serve().await;
    begun(&machine).await;
    is(&machine, "running").await;
    // Nothing but this may keep the engine from closing its store, such as a connection that stays open.
    let refuse = "CREATE TRIGGER refuse BEFORE UPDATE ON review_attempts
        BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END; COMMIT";
    holds_the_store(&machine).execute_batch(refuse).unwrap();
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(1), "{said}");
    for line in ["review-attempt=write-failed", "cleanupFailure=runtime"] {
        assert!(said.contains(&format!("usage-engine {line}")), "{said}");
    }
    is_gone(reviewer(&machine)).await;
    is(&machine, "running").await;
    let accept = "DROP TRIGGER refuse; COMMIT";
    holds_the_store(&machine).execute_batch(accept).unwrap();

    machine.serve().await;
    let reason = "engine restarted while running; no process carries its launch marker, so the reservation is released";
    assert_eq!(told(&rows(&machine)[0]), json!(["lost", reason, "process-absent"]));
    assert_eq!(machine.noted("launches").len(), 1);
}

/// It would have to guess which reviews still run.
#[tokio::test]
async fn an_engine_does_not_start_when_the_reviews_of_the_last_one_cannot_be_read() {
    let machine = reviewable(&format!("{INIT}stay"));
    let engine = machine.serve().await;
    begun(&machine).await;
    is(&machine, "running").await;
    dies(engine).await;
    let store = Connection::open(machine.path(machine.database)).unwrap();
    let read = |column: &str| {
        let read = format!("SELECT {column} FROM review_attempts");
        store.query_row(&read, [], |row| row.get::<_, String>(0)).unwrap()
    };
    let write = |scope: &str| {
        let written = store.execute("UPDATE review_attempts SET scope_json = ?", [scope]);
        assert_eq!(written.unwrap(), 1);
    };
    let scope = read("scope_json");
    write("{");
    let (code, said) = machine.start(&["serve", "--port", "0"]).ended().await;
    assert_eq!(code, Some(1));
    assert!(
        said.contains("startupPhase=recovery") && said.contains("startupReason=corrupt"),
        "{said}"
    );
    assert_eq!(read("state"), "running");

    // Nothing of it stays in the way of the next one.
    write(&scope);
    machine.serve().await;
    assert_eq!(read("state"), "lost");
}
