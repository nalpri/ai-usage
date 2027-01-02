//! Delegated work with the engine as a program: what whoever asks is told, what both logs say of it, and what is left when
//! the engine dies at the worst moment. The rules themselves are tested beside the code.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "an answer nobody expects fails its test"
)]

mod delegated;
mod handed;
#[path = "delegated/machine.rs"]
mod jobs;
#[path = "reviewed/machine.rs"]
mod machine;
mod reviewed;
mod story;
mod support;

use std::fs;
use std::process::Stdio;
use std::time::Duration;

use ai_usage_control::command::{Command, ReviewTarget};
use ai_usage_control::envelope::Cancellation;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::output::{Job, JobCancellation, Output, Refused};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::review::{JobRefusal, JobState};
use ai_usage_platform::clock::Clock;
use delegated::{REVIEW, UNKNOWN, both, choice};
use handed::ask;
use jiff::SignedDuration;
use jobs::{
    clients, delegable, directories, has_no_directory, is_job, jobs as rows, qualify, request, route_of, settings,
    start,
};
use machine::{has_settings, holds_the_store, is, is_gone, lets, review, reviewer, rows as reviews};
use reviewed::{BEGAN, INIT, SESSION, alone_until, answers_late, until};
use rusqlite::Connection;
use rustix::process::Signal;
use serde_json::{Map, Value, json};
use support::{Engine, Machine};
use tokio_util::sync::CancellationToken;

const CLAUDE: ExecutorHarness = ExecutorHarness::ClaudeCode;
const CODEX: ExecutorHarness = ExecutorHarness::Codex;
/// Says as Codex does that the job has begun.
const THREAD: &str = r#"say '{"type":"thread.started","thread_id":"native-thread"}'
"#;

/// Has this work judged, and gives what starts it with this client.
async fn wanted_of(machine: &Machine, name: &str, harness: ExecutorHarness, request: Map<String, Value>) -> Command {
    let answer = ask(machine, qualify(request.clone())).await;
    let Ok(Output::DelegationQualification { qualification }) = answer else {
        panic!("{answer:?}");
    };
    let id = qualification.document()["qualificationId"].as_str().unwrap();
    start(name, request, choice(id, &route_of(harness)))
}

/// The same for the review of the last commit.
async fn wanted(machine: &Machine, name: &str, harness: ExecutorHarness) -> Command {
    wanted_of(machine, name, harness, request(machine, "HEAD")).await
}

/// The job that began, or that was there already.
async fn begun(machine: &Machine, command: Command) -> Job {
    match ask(machine, command).await {
        Ok(Output::DelegationStart {
            job: Some(job),
            refusal: None,
        }) => job,
        other => panic!("{other:?}"),
    }
}

async fn refused(machine: &Machine, command: Command) -> Refused<JobRefusal> {
    match ask(machine, command).await {
        Ok(Output::DelegationStart {
            refusal: Some(refusal), ..
        }) => refusal,
        other => panic!("{other:?}"),
    }
}

async fn cancelled(machine: &Machine, id: &str) -> JobCancellation {
    let command = Command::CancelDelegation { job_id: id.to_owned() };
    match ask(machine, command).await {
        Ok(Output::DelegationCancel { result, .. }) => result,
        other => panic!("{other:?}"),
    }
}

/// Sends the command and does not wait for its answer.
fn asking(machine: &Machine, command: Command) -> tokio::task::JoinHandle<()> {
    let client = machine.client();
    tokio::spawn(async move {
        let run = Execution::new(command, 5);
        drop(client.complete(&run, &CancellationToken::new()).await);
    })
}

/// Its Claude Code only says what it can do once it is let `answer`, right before a job starts.
fn delegable_late(what: &str) -> Machine {
    let machine = delegable("");
    machine.behaves_always(&both(&answers_late(what)));
    machine
}

/// Ends it as a host that goes down does.
async fn dies(engine: Engine) {
    engine.signal(Signal::KILL);
    assert_eq!(engine.ended().await.0, None);
}

/// What an engine that is ready said first. What it says of the files that were left behind comes later.
fn first_lines(engine: &Engine, count: usize) -> Vec<String> {
    engine.errors().lines().take(count).map(str::to_owned).collect()
}

/// The state of a job and why, and what let go of its place.
fn told(row: &Map<String, Value>) -> Value {
    json!([row["state"], row["failure_reason"], row["release_evidence"]])
}

#[tokio::test]
async fn delegation_commands_use_the_machine_and_reach_both_logs() {
    let suite: Value = json_input::from_str_apart(include_str!("golden/delegation-settings.json")).unwrap();
    let steps = suite["steps"].as_array().unwrap();
    let duplicate = steps
        .iter()
        .find(|step| {
            let entries = &step["command"]["executors"];
            entries[0]["machineId"].is_null() && entries[1]["machineId"] == suite["machine"]["id"]
        })
        .unwrap();
    let evaluation = steps
        .iter()
        .find(|step| step["command"]["jobId"] == "finished" && step["completion"]["output"]["evaluationId"].is_number())
        .unwrap();
    let machine = Machine::new("exit 3");
    let directory = machine.path("home/.config/ai-usage");
    fs::write(directory.join("machine.json"), suite["machine"].to_string()).unwrap();
    for step in [duplicate, evaluation] {
        let id = &step["completion"]["commandId"];
        let command = &step["command"];
        let file = directory.join("config.json");
        fs::write(&file, step["before"].as_str().unwrap()).unwrap();
        // The first start made the store. Only the second command needs a job.
        if command["jobId"].is_string() {
            let db = Connection::open(machine.path(machine.database)).unwrap();
            db.execute(suite["seed"].as_str().unwrap(), ["finished"]).unwrap();
        }
        let request = json!({ "command": command, "commandId": id, "protocolVersion": 5 });
        let ran = machine.run(&["once", &request.to_string()]).await;
        assert!(ran.status.success(), "{ran:?}");
        let answer: Value = serde_json::from_slice(&ran.stdout).unwrap();
        let mut output = answer["completion"]["output"].clone();
        if let Some(random) = output["evaluationId"].as_str() {
            uuid::Uuid::try_parse(random).unwrap();
            output["evaluationId"] = step["completion"]["output"]["evaluationId"].clone();
        }
        assert_eq!(output, step["completion"]["output"]);
        assert_eq!(fs::read_to_string(file).unwrap(), step["after"]);
        let words = support::own_words(std::str::from_utf8(&ran.stderr).unwrap());
        let lines = words
            .strip_prefix(support::NOTHING_LEFT)
            .unwrap()
            .lines()
            .collect::<Vec<_>>();
        assert_eq!(json!(lines), step["log"]);
        let events = story::events(&machine);
        let matching = events
            .iter()
            .filter(|event| event["boundary"] == "engine.command" && event["annotations"]["commandId"] == *id)
            .collect::<Vec<_>>();
        assert_eq!(matching.len(), 1);
        assert_eq!(matching[0]["annotations"]["command"], command["command"]);
        assert_eq!(matching[0]["outcome"], "success");
    }
}

/// What is known of a client can be older than what its user did a moment ago.
#[tokio::test]
async fn the_clients_are_looked_at_before_a_request_or_a_session_is_judged() {
    let machine = delegable("");
    let mut settings = settings(&machine);
    settings["sourcePolicies"]["executors.capabilities"] = json!({ "enabled": true });
    has_settings(&machine, &settings);
    // It does not say which account that is, for one that is told has to be declared as well.
    let is_signed_in = |is_signed_in: bool| {
        let account = json!({ "authMethod": "claude.ai", "loggedIn": is_signed_in });
        fs::write(machine.path("home/account"), account.to_string()).unwrap();
    };
    is_signed_in(true);
    let engine = machine.serve().await;
    for is_there in [true, false, true] {
        is_signed_in(is_there);
        let answer = ask(&machine, qualify(request(&machine, "HEAD"))).await;
        let Ok(Output::DelegationQualification { qualification }) = answer else {
            panic!("{answer:?}");
        };
        let admissible = qualification.document()["admissibleRouteIds"].as_array().unwrap();
        assert_eq!(
            admissible.contains(&json!(route_of(CLAUDE))),
            is_there,
            "{admissible:?}"
        );
        let target = ReviewTarget {
            desktop_session_id: None,
            harness: "claude".to_owned(),
            source_session_id: SESSION.to_owned(),
        };
        let answer = ask(&machine, Command::QualifyReviewRouting { target }).await;
        let Ok(Output::RoutingQualification { qualification }) = answer else {
            panic!("{answer:?}");
        };
        assert!(qualification.executors.refreshed, "{qualification:?}");
        let mut candidates = qualification.candidates.iter();
        let candidate = candidates.find(|candidate| candidate.candidate_id == route_of(CLAUDE));
        assert_eq!(candidate.unwrap().eligible, is_there, "{qualification:?}");
    }
    let (code, said) = engine.stop().await;
    assert_eq!((code, said.contains("executors=not-run")), (Some(0), false), "{said}");
    // Nobody was given anything to do.
    assert_eq!((machine.noted("launches").len(), rows(&machine).len()), (0, 0));
}

/// The answer to the first one was lost, so the same command comes again.
#[tokio::test]
async fn a_command_that_is_told_twice_starts_one_job_which_the_log_only_names() {
    let machine = delegable(&format!("say 'a private word'\n{}{INIT}{REVIEW}", until("go")));
    let engine = machine.serve().await;
    let command = wanted(&machine, "first", CLAUDE).await;
    let (client, never) = (machine.client(), CancellationToken::new());
    let run = Execution::new(command.clone(), 5);
    let first = client.complete(&run, &never).await.unwrap().output;
    assert_eq!(client.complete(&run, &never).await.unwrap().output, first);
    let Output::DelegationStart {
        job: Some(job),
        refusal: None,
    } = first
    else {
        panic!("{first:?}");
    };
    assert_eq!((job.reused, job.state), (false, JobState::Starting));
    // So does another command by the same name.
    let again = Job {
        reused: true,
        ..job.clone()
    };
    assert_eq!(begun(&machine, command).await, again);
    assert_eq!(directories(&machine), [job.job_id.as_str()]);
    assert_eq!(cancelled(&machine, UNKNOWN).await, JobCancellation::NotFound);

    lets(&machine, "go");
    has_no_directory(&machine).await;
    let row = is_job(&machine, &job.job_id, "finished").await;
    assert_eq!(cancelled(&machine, &job.job_id).await, JobCancellation::AlreadyEnded);
    assert_eq!((machine.noted("launches").len(), rows(&machine).len()), (1, 1));

    let (code, said) = engine.stop().await;
    let (id, pid) = (&job.job_id, &row["pid"]);
    let judged = row["qualification_json"].as_str().unwrap();
    // The one of the start is not kept by itself. The first one is told.
    let selection: Value = serde_json::from_str(row["selection_json"].as_str().unwrap()).unwrap();
    let chosen = selection["qualificationId"].as_str().unwrap();
    assert!(!judged.contains(chosen));
    let expected = format!(
        "usage-engine delegation=qualified id={chosen} purpose=delegation outcome=routes-available routes=2/2 \
         executors=not-run inserted=true pruned=0\n\
         usage-engine delegation=starting job={id} harness=claude-code pid={pid}\n\
         usage-engine delegation=output-check job={id} verdict=confirmed recorded=recorded\n\
         usage-engine delegation=finished job={id} result=review exit=0 turns=4 applied=true late=false\n"
    );
    assert_eq!((code, said), (Some(0), expected));
    // Neither what the client was told nor what it said is in the log of events.
    let prompt = machine.noted("prompt");
    let logs = machine.names_in("logs").into_iter();
    let logs: String = logs
        .map(|name| fs::read_to_string(machine.path("logs").join(name)).unwrap())
        .collect();
    assert!(prompt.len() > 3 && logs.contains("start-delegation"), "{logs}");
    let said = prompt.iter().map(String::as_str).filter(|line| line.len() > 8);
    for private in said.chain(["A private", "a private word", "native-engine-1"]) {
        assert!(!logs.contains(private), "{private}");
    }
}

/// The web page is closed, or its server is gone.
#[tokio::test]
async fn a_job_goes_on_when_nobody_waits_for_its_start_any_more() {
    let machine = delegable_late(&format!("{INIT}{REVIEW}"));
    let _engine = machine.serve().await;
    let run = Execution::new(wanted(&machine, "first", CLAUDE).await, 5);
    let id = run.command_id.clone();
    let client = machine.client();
    let asking = tokio::spawn(async move { client.complete(&run, &CancellationToken::new()).await });
    machine.has("home/asked").await;
    asking.abort();
    assert!(asking.await.unwrap_err().is_cancelled());
    // It is past the point where it could be taken back.
    let taken_back = machine.client().cancel(&id).await.unwrap();
    assert_eq!(taken_back.disposition, Cancellation::Finishing);

    lets(&machine, "answer");
    let job = rows(&machine)[0]["job_id"].as_str().unwrap().to_owned();
    let row = is_job(&machine, &job, "finished").await;
    assert_eq!(row["pid"], reviewer(&machine));
    assert_eq!(machine.noted("launches").len(), 1);
}

#[tokio::test]
async fn an_engine_that_ends_stops_its_job_and_writes_its_end_first() {
    let machine = delegable(&format!("{INIT}stay"));
    let engine = machine.serve().await;
    let id = begun(&machine, wanted(&machine, "first", CLAUDE).await).await.job_id;
    is_job(&machine, &id, "running").await;
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(0), "{said}");
    machine.has_no_client_left().await;
    let row = &rows(&machine)[0];
    let reason = "stopped at engine shutdown: the engine terminated its worker and saw it exit (terminated at engine \
                  shutdown)";
    assert_eq!(told(row), json!(["failed", reason, null]));
    assert_eq!(row["pid"], reviewer(&machine));
    let said: Vec<&str> = said.lines().skip(2).collect();
    let exit = &row["exit_code"];
    let expected = [
        format!("usage-engine delegation=output-check job={id} verdict=inconclusive recorded=recorded"),
        format!("usage-engine delegation=stopped job={id} result=error exit={exit} turns=null applied=true late=false"),
        "usage-engine delegation=stopped count=1 phase=shutdown".to_owned(),
    ];
    assert_eq!(said, expected);
    assert_eq!(directories(&machine), Vec::<String>::new());

    // The next engine has nothing to make up for.
    let engine = machine.serve().await;
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    assert_eq!(told(&rows(&machine)[0]), told(row));
}

/// It is written down before the client is asked anything, and no client has begun.
#[tokio::test]
async fn a_job_that_was_only_reserved_when_the_engine_died_is_free_after_a_restart() {
    let machine = delegable_late(&format!("{INIT}{REVIEW}"));
    let engine = machine.serve().await;
    let command = wanted(&machine, "first", CLAUDE).await;
    let asking = asking(&machine, command.clone());
    machine.has("home/asked").await;
    let id = rows(&machine)[0]["job_id"].as_str().unwrap().to_owned();
    is_job(&machine, &id, "requested").await;
    assert_eq!(directories(&machine), [id.as_str()]);
    dies(engine).await;
    asking.abort();

    let engine = machine.serve().await;
    let reason =
        "engine restarted while requested; no process carries its launch marker, so the reservation is released";
    assert_eq!(told(&rows(&machine)[0]), json!(["lost", reason, "process-absent"]));
    assert_eq!(
        first_lines(&engine, 1),
        ["usage-engine delegation=lost count=1 held=0 phase=startup"]
    );
    assert_eq!(directories(&machine), Vec::<String>::new());
    lets(&machine, "answer");
    // The same name still names the job that was lost.
    let again = begun(&machine, command).await;
    assert_eq!((again.job_id, again.reused, again.state), (id, true, JobState::Lost));
    let next = begun(&machine, wanted(&machine, "second", CLAUDE).await).await.job_id;
    is_job(&machine, &next, "finished").await;
    // Only what was asked for afterwards was started.
    assert_eq!((machine.noted("launches").len(), rows(&machine).len()), (1, 2));
}

/// The engine dies once the client has begun, and could not write down yet that it is there.
#[tokio::test]
async fn a_client_that_was_started_right_before_the_engine_died_keeps_the_place_of_its_job() {
    let machine = delegable_late(&alone_until("go", BEGAN));
    let engine = machine.serve().await;
    let (command, other) = (
        wanted(&machine, "first", CLAUDE).await,
        wanted(&machine, "other", CLAUDE).await,
    );
    let asking = asking(&machine, command);
    machine.has("home/asked").await;
    let store = holds_the_store(&machine);
    lets(&machine, "answer");
    machine.has("home/began").await;
    dies(engine).await;
    store.execute_batch("ROLLBACK").unwrap();
    asking.abort();
    let row = &rows(&machine)[0];
    assert_eq!((&row["state"], &row["pid"]), (&json!("requested"), &Value::Null));
    keeps_its_place_until_it_is_gone(&machine, "requested", other).await;
}

#[tokio::test]
async fn a_client_that_ran_when_the_engine_died_keeps_the_place_of_its_job() {
    for harness in ExecutorHarness::ALL {
        let begins = match harness {
            ExecutorHarness::ClaudeCode => INIT,
            ExecutorHarness::Codex => THREAD,
        };
        let machine = delegable(&alone_until("go", begins));
        let engine = machine.serve().await;
        let other = wanted(&machine, "other", CLAUDE).await;
        let id = begun(&machine, wanted(&machine, "first", harness).await).await.job_id;
        is_job(&machine, &id, "running").await;
        dies(engine).await;
        keeps_its_place_until_it_is_gone(&machine, "running", other).await;
    }
}

/// The client of the last job goes on without an engine, and ends when it is let `go`. `other` asks for the same commit,
/// and was let do so while nobody was at it.
async fn keeps_its_place_until_it_is_gone(machine: &Machine, state: &str, other: Command) {
    let pid = reviewer(machine);
    let engine = machine.serve().await;
    let row = &rows(machine)[0];
    let reason = format!(
        "engine restarted while {state}; a process carrying its launch marker still runs (pid {pid}); it is not adopted \
         or stopped, and the target stays reserved"
    );
    assert_eq!(told(row), json!(["lost", reason, null]));
    assert_eq!(
        first_lines(&engine, 1),
        ["usage-engine delegation=lost count=1 held=1 phase=startup"]
    );
    // Nobody reads any more what it leaves there.
    assert_eq!(directories(machine), Vec::<String>::new());
    let id = row["job_id"].as_str().unwrap();
    let refusal = refused(machine, other).await;
    assert_eq!(refusal.reason, JobRefusal::TargetReserved);
    assert!(
        refusal.message.contains(&format!("delegation job {id} (lost)")),
        "{refusal:?}"
    );
    assert_eq!(cancelled(machine, id).await, JobCancellation::NotCancellableLost);
    assert_eq!(machine.noted("launches").len(), 1);

    lets(machine, "go");
    is_gone(pid).await;
    assert_eq!(cancelled(machine, id).await, JobCancellation::AlreadyEnded);
    assert_eq!(told(&rows(machine)[0]), json!(["lost", reason, "process-absent"]));
    machine.behaves_always(&clients(&format!("{INIT}{REVIEW}")));
    let next = begun(machine, wanted(machine, "next", CLAUDE).await).await.job_id;
    is_job(machine, &next, "finished").await;
    assert_eq!(machine.noted("launches").len(), 2);
}

/// What it answered is lost with the engine. It is not asked again by itself, and its place is free.
#[tokio::test]
async fn a_job_that_ended_without_being_written_down_is_lost_and_free_after_a_restart() {
    let machine = delegable(&format!("{INIT}{}{REVIEW}", until("go")));
    let engine = machine.serve().await;
    let id = begun(&machine, wanted(&machine, "first", CLAUDE).await).await.job_id;
    is_job(&machine, &id, "running").await;
    let store = holds_the_store(&machine);
    lets(&machine, "go");
    is_gone(reviewer(&machine)).await;
    dies(engine).await;
    store.execute_batch("ROLLBACK").unwrap();
    is_job(&machine, &id, "running").await;

    let engine = machine.serve().await;
    let row = &rows(&machine)[0];
    let reason = "engine restarted while running; no process carries its launch marker, so the reservation is released";
    assert_eq!(told(row), json!(["lost", reason, "process-absent"]));
    assert_eq!(row["result_json"], Value::Null);
    assert_eq!(
        first_lines(&engine, 1),
        ["usage-engine delegation=lost count=1 held=0 phase=startup"]
    );
    assert_eq!(machine.noted("launches").len(), 1);
    let next = begun(&machine, wanted(&machine, "second", CLAUDE).await).await.job_id;
    is_job(&machine, &next, "finished").await;
    assert_eq!(machine.noted("launches").len(), 2);
}

/// Another program writes for longer than the engine waits. Whoever asked can ask again, and no client was started.
#[tokio::test]
async fn a_store_that_stays_busy_fails_the_command_and_starts_nothing() {
    let machine = delegable(&format!("{INIT}{REVIEW}"));
    let _engine = machine.serve().await;
    let command = wanted(&machine, "first", CLAUDE).await;
    let store = holds_the_store(&machine);
    let failed = ask(&machine, command.clone()).await.unwrap_err();
    let expected = (ErrorCode::CommandFailed.as_str(), "Usage engine command failed.");
    assert_eq!((failed.0.as_str(), failed.1.as_str()), expected);
    store.execute_batch("ROLLBACK").unwrap();
    assert_eq!((rows(&machine).len(), machine.noted("launches").len()), (0, 0));
    let id = begun(&machine, command).await.job_id;
    is_job(&machine, &id, "finished").await;
}

/// The store takes everything but what is said of a job. The client is stopped all the same, and the next engine puts
/// right what is written of it.
#[tokio::test]
async fn an_engine_that_cannot_write_the_end_of_its_job_does_not_end_well() {
    let machine = delegable(&format!("{INIT}stay"));
    let engine = machine.serve().await;
    let id = begun(&machine, wanted(&machine, "first", CLAUDE).await).await.job_id;
    is_job(&machine, &id, "running").await;
    // Nothing but this may keep the engine from closing its store, such as a connection that stays open.
    let refuse = "CREATE TRIGGER refuse BEFORE UPDATE ON delegation_jobs
        BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END; COMMIT";
    holds_the_store(&machine).execute_batch(refuse).unwrap();
    let (code, said) = engine.stop().await;
    assert_eq!(code, Some(1), "{said}");
    for line in ["delegation=write-failed", "cleanupFailure=runtime"] {
        assert!(said.contains(&format!("usage-engine {line}")), "{said}");
    }
    is_gone(reviewer(&machine)).await;
    is_job(&machine, &id, "running").await;
    let accept = "DROP TRIGGER refuse; COMMIT";
    holds_the_store(&machine).execute_batch(accept).unwrap();

    machine.serve().await;
    let reason = "engine restarted while running; no process carries its launch marker, so the reservation is released";
    assert_eq!(told(&rows(&machine)[0]), json!(["lost", reason, "process-absent"]));
    assert_eq!(machine.noted("launches").len(), 1);
}

/// It would have to guess which jobs still run.
#[tokio::test]
async fn an_engine_does_not_start_when_the_jobs_of_the_last_one_cannot_be_read() {
    let machine = delegable(&format!("{INIT}stay"));
    let engine = machine.serve().await;
    let id = begun(&machine, wanted(&machine, "first", CLAUDE).await).await.job_id;
    is_job(&machine, &id, "running").await;
    dies(engine).await;
    let store = Connection::open(machine.path(machine.database)).unwrap();
    let write = |result: Option<&str>| {
        let written = store.execute("UPDATE delegation_jobs SET result_json = ?", [result]);
        assert_eq!(written.unwrap(), 1);
    };
    write(Some("{"));
    let (code, said) = machine.start(&["serve", "--port", "0"]).ended().await;
    assert_eq!(code, Some(1));
    assert!(
        said.contains("startupPhase=recovery") && said.contains("startupReason=corrupt"),
        "{said}"
    );
    assert_eq!(rows(&machine)[0]["state"], "running");

    // Nothing of it stays in the way of the next one.
    write(None);
    machine.serve().await;
    assert_eq!(rows(&machine)[0]["state"], "lost");
}

/// Starts a review of the last commit by Claude Code, and a job for the one before it by Codex: another target, and
/// another account. Gives the id of the job once both run.
async fn both_run(machine: &Machine) -> String {
    ask(machine, review()).await.unwrap();
    is(machine, "running").await;
    let command = wanted_of(machine, "beside", CODEX, request(machine, "HEAD~1")).await;
    let id = begun(machine, command).await.job_id;
    is_job(machine, &id, "running").await;
    id
}

#[tokio::test]
async fn an_engine_tells_of_the_reviews_that_it_finds_before_the_jobs() {
    let machine = delegable(&alone_until("go", &format!("{INIT}{THREAD}")));
    let engine = machine.serve().await;
    both_run(&machine).await;
    dies(engine).await;
    let engine = machine.serve().await;
    assert_eq!(
        first_lines(&engine, 2),
        [
            "usage-engine review-attempt=lost count=1 held=1 phase=startup",
            "usage-engine delegation=lost count=1 held=1 phase=startup",
        ]
    );
    lets(&machine, "go");
    for pid in machine.noted("reviewers") {
        is_gone(pid.parse().unwrap()).await;
    }
    assert_eq!((reviews(&machine).len(), rows(&machine).len()), (1, 1));
}

/// What an engine tells that ends while a review takes its time. A job is done as soon as this review has heard that it has
/// to end. `None` when this machine is so slow that the time of the job was over before.
async fn told_of_a_job_that_is_done_meanwhile() -> Option<String> {
    let answer = r#"say '{"type":"item.completed","item":{"type":"agent_message","text":"It looks fine to me."}}'
say '{"type":"turn.completed","usage":{"cached_input_tokens":50,"input_tokens":100,"output_tokens":20}}'"#;
    // The review waits for the test.
    let work = format!(
        "case \"$(basename \"$0\")\" in
claude) trap 'echo > \"$HOME/told\"
{}exit 1' TERM
{INIT}stay ;;
codex) {THREAD}{}{answer} ;;
esac",
        until("go"),
        until("told")
    );
    let machine = delegable(&work);
    let engine = machine.serve().await;
    both_run(&machine).await;
    let told_at = Clock::from_environment().unwrap().now();
    engine.signal(Signal::TERM);
    has_no_directory(&machine).await;
    lets(&machine, "go");
    let (code, said) = engine.ended().await;
    assert_eq!(code, Some(0), "{said}");
    let row = &rows(&machine)[0];
    if row["state"] == "finished" {
        return Some(said);
    }
    let earliest = Instant::from(told_at + SignedDuration::from_secs(3)).to_string();
    assert!(
        row["ended_at"].as_str() >= Some(&*earliest),
        "told at {told_at}, and at {}: {}",
        row["ended_at"],
        row["failure_reason"]
    );
    None
}

/// The engine tells the reviews to end first. The jobs go on meanwhile, for a few seconds at most.
#[tokio::test]
async fn a_job_that_is_done_while_a_review_still_ends_was_not_stopped() {
    const TOLD: [&str; 4] = [
        "delegation=output-check job=",
        "delegation=finished job=",
        "review-attempt=stopped attempt=",
        "review-attempt=stopped count=1 phase=shutdown",
    ];
    // Where its time was over nothing is known yet, and it takes more than a slow moment for that to be so each time.
    let mut said = None;
    for _ in 0..5 {
        said = told_of_a_job_that_is_done_meanwhile().await;
        if said.is_some() {
            break;
        }
    }
    let said = said.expect("no job was done in its time");
    let places = TOLD.map(|told| {
        said.lines()
            .position(|line| line.starts_with(&format!("usage-engine {told}")))
    });
    assert!(places.iter().all(Option::is_some) && places.is_sorted(), "{said}");
}

/// Neither client ends when it is asked to, and whoever stops the engine will not wait until they are killed for that.
#[tokio::test]
async fn an_engine_that_is_forced_to_end_kills_what_it_has_started() {
    for _ in 0..4 {
        let machine = delegable(&format!("trap '' TERM\n{INIT}{THREAD}stay"));
        let engine = machine.serve().await;
        both_run(&machine).await;
        engine.signal(Signal::TERM);
        machine.has_no("state/rendezvous.json").await;
        engine.signal(Signal::TERM);
        let (code, said) = engine.ended().await;
        assert_eq!(code, Some(143));
        assert!(said.contains("forced shutdown"), "{said}");
        for pid in machine.noted("reviewers") {
            is_gone(pid.parse().unwrap()).await;
        }
    }
}

/// Somebody closes the window that the engine runs in. The host tells it, and so does the shell. The clients have no part in
/// that, and what the engine says goes nowhere.
#[tokio::test]
async fn an_engine_whose_terminal_is_closed_ends_what_it_has_started() {
    // Neither ends before it is let, so the engine is still at it when it is told again.
    let ends = format!("trap 'echo > \"$HOME/told\"\n{}exit 1' TERM\n", until("go"));
    let work = format!("{ends}{INIT}{THREAD}stay");
    for is_read in [true, false] {
        let machine = delegable(&work);
        let mut engine = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
        engine.args(["serve", "--port", "0"]).stdout(Stdio::null());
        let (reader, errors) = std::io::pipe().unwrap();
        let engine = if is_read {
            machine.start_program(engine)
        } else {
            machine.start_program_with(engine, errors)
        };
        let engine = machine.ready(engine).await;
        both_run(&machine).await;
        drop(reader);
        engine.signal(Signal::HUP);
        engine.signal(Signal::HUP);
        machine.has("home/told").await;
        engine.signal(Signal::HUP);
        tokio::time::sleep(Duration::from_millis(100)).await;
        lets(&machine, "go");
        let (code, said) = engine.ended().await;
        assert_eq!(code, Some(0), "{said}");
        for pid in machine.noted("reviewers") {
            is_gone(pid.parse().unwrap()).await;
        }
        let (review, job) = (&reviews(&machine)[0], &rows(&machine)[0]);
        for (state, reason) in [
            (&review["state"], &review["failureReason"]),
            (&job["state"], &job["failure_reason"]),
        ] {
            assert_eq!(state, "failed");
            let reason = reason.as_str().unwrap();
            assert!(reason.starts_with("stopped at engine shutdown: "), "{reason}");
        }
        for line in ["review-attempt=stopped count=1", "delegation=stopped count=1"] {
            assert_eq!(
                said.contains(&format!("usage-engine {line} phase=shutdown")),
                is_read,
                "{said}"
            );
        }
        assert!(!said.contains("forced shutdown"), "{said}");
    }
}
