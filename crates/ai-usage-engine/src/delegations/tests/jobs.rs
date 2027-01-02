//! What the answers to one command after the other do not show: two who want the same place at once, a store or a caller
//! that does not do its part, and a client that is there when the engine ends. `reference` has the rest.

use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::PathBuf;

use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::{AttemptRefusal, Job, JobCancellation};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_sources::reviews::workers::{Event, Events as _};
use futures_util::poll;
use tokio::task::JoinHandle;

use super::delegated::{REVIEW, TABLES, both, choice, request, rows};
use super::*;
use crate::delegations::worker::Telling;
use crate::reviews::tests::reviewed::{INIT, answers_late, claude, git, until};
use crate::reviews::tests::{
    CLIENTS, Fixture, NOW, PATIENCE, clients, ends, has_variable, is_gone, is_patient, is_there, looks_at_the_clock,
    route, start, time_goes_on, within,
};

const CLAUDE: ExecutorHarness = ExecutorHarness::ClaudeCode;
const CODEX: ExecutorHarness = ExecutorHarness::Codex;

/// What somebody wants to have done, and the route that was chosen for it.
struct Work {
    request: Map<String, Value>,
    selection: Map<String, Value>,
}

type Told = (Option<Job>, Option<Refused<JobRefusal>>);

/// A machine where nothing stands in the way of a job for this client, which does this with one.
async fn machine(harness: ExecutorHarness, what: &str) -> Fixture {
    let fixture = Fixture::unseen(harness).await;
    fs::create_dir(state(&fixture)).unwrap();
    // One script stands for both clients. It says nothing of an account, so none is named.
    let codex = state(&fixture).with_file_name("bin").join("codex");
    fs::remove_file(&codex).unwrap();
    symlink(Path::new(CLIENTS).join("client"), codex).unwrap();
    fixture.change_settings(|settings| {
        let declared = settings["routing"]["executors"][0].as_object_mut().unwrap();
        declared.remove("accountFingerprint");
    });
    fixture.sees(harness, None, "2026-10-22T09:58:00Z").await;
    fixture.reads_limits(harness, &[], "2026-10-22T09:57:00Z").await;
    does(&fixture, what);
    fixture
}

fn does(fixture: &Fixture, what: &str) {
    fs::write(fixture.home.join("behaviour"), both(&claude(what))).unwrap();
}

/// Neither client says what it can do before the test lets it `answer`. That is asked right before a job starts.
fn does_late(fixture: &Fixture, what: &str) {
    let late = format!("--help') echo > \"$HOME/asked\"\n{}say '", until("answer"));
    let clients = both(&answers_late(what)).replacen("--help') say '", &late, 1);
    fs::write(fixture.home.join("behaviour"), clients).unwrap();
}

/// Where the engine keeps its own files.
fn state(fixture: &Fixture) -> PathBuf {
    fixture.home.with_file_name("state")
}

/// The jobs of an engine that starts now.
fn unshared(fixture: &Fixture) -> Delegations {
    let mut engine = Delegations::new(Arc::new(fixture.host()), &state(fixture));
    is_patient(&mut engine.limits);
    engine
}

/// Has a review of this commit judged, and takes the route of this client.
async fn chosen(fixture: &Fixture, engine: &Delegations, harness: ExecutorHarness, commit: &str) -> Work {
    let request = request(&fixture.checkout, commit);
    let qualified = engine.qualify(QualificationPurpose::Delegation, &request, None).await;
    let Ok(Output::DelegationQualification { qualification }) = qualified else {
        panic!("{qualified:?}");
    };
    let id = qualification.document()["qualificationId"].as_str().unwrap();
    let selection = choice(id, &route(harness));
    Work { request, selection }
}

/// An engine, and a job for this client that it may start.
async fn ready(fixture: &Fixture, harness: ExecutorHarness) -> (Arc<Delegations>, Work) {
    let engine = Arc::new(unshared(fixture));
    let work = chosen(fixture, &engine, harness, "HEAD").await;
    (engine, work)
}

async fn ask(engine: &Arc<Delegations>, name: &str, work: &Work) -> Told {
    let key = format!("caller:{name}");
    match engine.start(&key, &work.request, &work.selection).await {
        Ok(Output::DelegationStart { job, refusal }) => (job, refusal),
        other => panic!("{other:?}"),
    }
}

/// Asks from somewhere else.
fn asking(engine: &Arc<Delegations>, work: Work) -> JoinHandle<Outcome> {
    let engine = Arc::clone(engine);
    tokio::spawn(async move { engine.start("caller:one", &work.request, &work.selection).await })
}

/// The id of a job that was started, and its state in the answer.
fn started(answer: Outcome) -> (String, JobState) {
    match answer {
        Ok(Output::DelegationStart {
            job: Some(job),
            refusal: None,
        }) => (job.job_id, job.state),
        other => panic!("{other:?}"),
    }
}

/// The id of a job that has begun.
async fn begun(engine: &Arc<Delegations>, work: &Work) -> String {
    let (job, refusal) = ask(engine, "one", work).await;
    let Job { job_id, reused, state } = job.unwrap();
    assert_eq!((refusal, reused), (None, false));
    assert!(
        matches!(state, JobState::Starting | JobState::Running | JobState::Finished),
        "{state:?}"
    );
    job_id
}

async fn cancel(engine: &Delegations, id: &str) -> (JobCancellation, Option<JobState>) {
    match engine.cancel(id).await {
        Ok(Output::DelegationCancel { job_id, result, state }) if job_id == id => (result, state),
        other => panic!("{other:?}"),
    }
}

async fn shut_down(engine: &Delegations) {
    let ending = tokio::time::timeout(PATIENCE, engine.shut_down()).await;
    ending.expect("the engine never ends").unwrap();
}

fn ending(engine: &Arc<Delegations>) -> JoinHandle<()> {
    let engine = Arc::clone(engine);
    tokio::spawn(async move { shut_down(&engine).await })
}

fn row(fixture: &Fixture, id: &str) -> Map<String, Value> {
    let mut jobs = rows(fixture.store.database(), TABLES[0]).into_iter();
    jobs.find(|row| row["job_id"] == id)
        .unwrap_or_else(|| panic!("there is no job {id}"))
}

/// The only job, as soon as it is there.
async fn only(fixture: &Fixture) -> Map<String, Value> {
    let job = within("a job", async || rows(fixture.store.database(), TABLES[0]).pop()).await;
    assert_eq!(rows(fixture.store.database(), TABLES[0]).len(), 1);
    job
}

/// The row once it is in this state.
async fn is(fixture: &Fixture, id: &str, state: &str) -> Map<String, Value> {
    within("the state of the job", async || {
        Some(row(fixture, id)).filter(|row| row["state"] == state)
    })
    .await
}

/// The row once the engine is done with it.
async fn ended(fixture: &Fixture, engine: &Delegations, id: &str) -> Map<String, Value> {
    within("the end of the job", async || {
        engine.host.jobs.pid_of(id).is_none().then_some(())
    })
    .await;
    row(fixture, id)
}

/// Lets both wait for the store, so that neither hears of the other before it is asked. It has its turn for `one` first.
async fn at_once<One, Other>(
    fixture: &Fixture,
    one: impl Future<Output = One>,
    other: impl Future<Output = Other>,
) -> (One, Other) {
    let held = fixture.holds_the_store(|_| ()).await;
    let other = async {
        fixture.store_is_wanted_by(1).await;
        other.await
    };
    let release = async {
        fixture.store_is_wanted_by(2).await;
        held.ends().await;
    };
    let (one, other, ()) = tokio::join!(one, other, release);
    (one, other)
}

#[tokio::test]
async fn of_two_jobs_that_want_one_place_at_once_one_starts_and_the_other_is_told_which() {
    for (commit, taken) in [("HEAD", JobRefusal::TargetReserved), ("HEAD~1", JobRefusal::PoolBusy)] {
        let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
        fs::write(fixture.checkout.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        git(&fixture.checkout, &["commit", "-q", "-a", "-m", "third"]);
        let (engine, work) = ready(&fixture, CLAUDE).await;
        let other = chosen(&fixture, &engine, CLAUDE, commit).await;
        let (one, other) = at_once(&fixture, ask(&engine, "one", &work), ask(&engine, "other", &other)).await;
        let id = &one.0.unwrap().job_id;
        assert_eq!(one.1, None);
        let Refused { message, reason } = other.1.unwrap();
        assert_eq!(reason, taken);
        assert!(message.contains(id), "{message}");
        assert_eq!(other.0.unwrap().state, JobState::Refused);
        assert_eq!(engine.host.jobs.followed(), 1);

        fixture.lets("go");
        assert_eq!(ended(&fixture, &engine, id).await["state"], "finished");
    }
}

#[tokio::test]
async fn of_a_review_and_a_job_that_want_one_target_at_once_one_starts_and_the_other_is_told_which() {
    for is_job_first in [true, false] {
        let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
        let ((engine, work), reviews) = (ready(&fixture, CLAUDE).await, fixture.engine());
        let ((job, no_job), (attempt, no_review)) = if is_job_first {
            at_once(&fixture, ask(&engine, "one", &work), start(&reviews)).await
        } else {
            let (review, job) = at_once(&fixture, start(&reviews), ask(&engine, "one", &work)).await;
            (job, review)
        };
        let id = job.unwrap().job_id;
        let (reason, message, holder) = match (is_job_first, no_job, no_review) {
            (true, None, Some(refusal)) => (refusal.reason.as_str(), refusal.message, &id),
            (false, Some(refusal), None) => (refusal.reason.as_str(), refusal.message, &attempt.attempt_id),
            all => panic!("{all:?}"),
        };
        assert_eq!(reason, AttemptRefusal::TargetReserved.as_str());
        assert!(message.contains(holder), "{message}");
        let followed = (engine.host.jobs.followed(), clients(&reviews));
        assert_eq!(followed, if is_job_first { (1, 0) } else { (0, 1) });
        within("the start of the client", async || {
            (fixture.noted("launches").len() == 1).then_some(())
        })
        .await;
        fixture.lets("go");
        shut_down(&engine).await;
        reviews.shut_down().await.unwrap();
    }
}

/// The answer to the first one was lost, and whoever asked did not wait for long.
#[tokio::test]
async fn one_request_that_comes_twice_at_once_is_one_job() {
    let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let (one, other) = at_once(&fixture, ask(&engine, "one", &work), ask(&engine, "one", &work)).await;
    assert_eq!((one.1, other.1), (None, None));
    let [one, other] = [one.0, other.0].map(Option::unwrap);
    assert_eq!(one.job_id, other.job_id);
    assert_eq!((one.reused, other.reused), (false, true));
    assert_eq!(engine.host.jobs.followed(), 1);
    fixture.lets("go");
    ended(&fixture, &engine, &one.job_id).await;
    only(&fixture).await;
}

/// There is nothing to stop yet, and whoever asks is told so. The job goes on.
#[tokio::test]
async fn a_job_whose_client_is_still_asked_what_it_can_do_cannot_be_cancelled() {
    let fixture = machine(CLAUDE, "").await;
    does_late(&fixture, &format!("{INIT}{REVIEW}"));
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let asking = asking(&engine, work);
    fixture.has("asked").await;
    let id = only(&fixture).await["job_id"].as_str().unwrap().to_owned();
    let told = (JobCancellation::NotCancellableLost, Some(JobState::Requested));
    assert_eq!(cancel(&engine, &id).await, told);
    fixture.lets("answer");
    asking.await.unwrap().unwrap();
    let row = ended(&fixture, &engine, &id).await;
    assert_eq!(
        json!([row["state"], row["cancel_requested_at"]]),
        json!(["finished", null])
    );
}

/// Nothing stops a client that is not there yet. It is stopped as soon as it is.
#[tokio::test]
async fn a_client_that_is_still_asked_what_it_can_do_when_the_engine_ends_does_not_outlive_it() {
    for harness in ExecutorHarness::ALL {
        let fixture = machine(harness, "").await;
        does_late(&fixture, &format!("{INIT}stay"));
        let (engine, work) = ready(&fixture, harness).await;
        let asking = asking(&engine, work);
        fixture.has("asked").await;
        let ending = ending(&engine);
        within("the end", async || engine.host.jobs.is_stopping().then_some(())).await;
        fixture.lets("answer");
        ending.await.unwrap();
        // It was started, and its end is written.
        assert_eq!(started(asking.await.unwrap()).1, JobState::Starting);
        let row = only(&fixture).await;
        assert_eq!(row["state"], "failed");
        let reason = row["failure_reason"].as_str().unwrap();
        assert!(reason.starts_with("stopped at engine shutdown: "), "{reason}");
        is_gone(row["pid"].as_u64().unwrap().try_into().unwrap()).await;
        assert_eq!(fs::read_dir(state(&fixture).join("delegation")).unwrap().count(), 0);
    }
}

/// The job waits for the store while the engine is told to end.
#[tokio::test]
async fn a_start_that_the_end_of_the_engine_overtakes_leaves_no_client() {
    let fixture = machine(CLAUDE, &format!("{INIT}stay")).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let held = fixture.holds_the_store(|_| ()).await;
    let asking = asking(&engine, work);
    fixture.store_is_wanted_by(1).await;
    let ending = ending(&engine);
    within("the end", async || engine.host.jobs.is_stopping().then_some(())).await;
    held.ends().await;
    ending.await.unwrap();
    assert_eq!(started(asking.await.unwrap()).1, JobState::Failed);
    let row = only(&fixture).await;
    let reason = "executor-unavailable: the engine is stopping; the worker was not launched";
    assert_eq!(
        json!([row["state"], row["failure_reason"], row["pid"]]),
        json!(["failed", reason, null])
    );
    assert_eq!(engine.host.jobs.followed(), 0);
}

/// The store had no room for the end of the job, and has some again.
#[tokio::test]
async fn a_job_whose_end_could_not_be_written_keeps_its_place_and_is_lost_with_the_engine() {
    let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let id = begun(&engine, &work).await;
    is(&fixture, &id, "running").await;
    fixture.change_rows(
        "CREATE TRIGGER refuse BEFORE UPDATE OF ended_at ON delegation_jobs WHEN NEW.ended_at IS NOT NULL
         BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
    );
    fixture.said();
    fixture.lets("go");
    assert_eq!(ended(&fixture, &engine, &id).await["state"], "running");
    assert_eq!(
        fixture.said(),
        [format!(
            "usage-engine delegation=write-failed job={id} reason=storage-failure operation=transitionDelegationJob \
             sqlite=SQLITE_CONSTRAINT"
        )]
    );
    fixture.change_rows("DROP TRIGGER refuse");
    let (_, refusal) = ask(&engine, "other", &work).await;
    assert_eq!(refusal.unwrap().reason, JobRefusal::TargetReserved);

    fixture.said();
    shut_down(&engine).await;
    let row = row(&fixture, &id);
    let reason =
        "engine stopped before this job had a tracked process; verify in the harness (the target stays reserved)";
    assert_eq!(
        json!([row["state"], row["failure_reason"], row["released_at"]]),
        json!(["lost", reason, null])
    );
    assert_eq!(
        fixture.said(),
        ["usage-engine delegation=lost count=1 stopped=0 phase=shutdown"]
    );
    assert_eq!(engine.host.jobs.followed(), 1);
}

/// They are two things for the store, as in the TypeScript engine.
#[tokio::test]
async fn the_end_of_a_job_is_kept_though_the_check_of_its_answer_cannot_be() {
    let fixture = machine(CLAUDE, &format!("{INIT}{REVIEW}")).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    fixture.change_rows(
        "CREATE TRIGGER refuse BEFORE INSERT ON delegation_evaluations
         BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
    );
    fixture.said();
    let id = begun(&engine, &work).await;
    let row = ended(&fixture, &engine, &id).await;
    assert_eq!((&row["state"], &row["ended_at"]), (&json!("finished"), &json!(NOW)));
    assert_eq!(
        fixture.said()[1..],
        [format!(
            "usage-engine delegation=write-failed job={id} reason=storage-failure operation=recordDelegationEvaluation \
             sqlite=SQLITE_CONSTRAINT"
        )]
    );
}

/// The store refuses what follows the start of the client. The command fails, but the client is one of this engine.
#[tokio::test]
async fn a_client_that_cannot_be_written_down_can_still_be_stopped() {
    let fixture = machine(CLAUDE, "").await;
    let goes_on = format!("{}echo > \"$HOME/goes-on\"\n{INIT}stay", until("go"));
    does_late(&fixture, &format!("echo > \"$HOME/ready\"\n{goes_on}"));
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let asking = asking(&engine, work);
    fixture.has("asked").await;
    let held = fixture
        .holds_the_store(|writer| {
            let refuse = "CREATE TRIGGER refuse BEFORE UPDATE OF pid ON delegation_jobs WHEN NEW.pid IS NOT NULL
                BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END";
            let made = writer.transaction("fixture", |store| Ok(store.execute_batch(refuse)?));
            made.unwrap();
        })
        .await;
    fixture.lets("answer");
    fixture.has("ready").await;
    held.ends().await;
    let failed = asking.await.unwrap();
    assert!(matches!(failed, Err(CommandFailure::NotStored(_))), "{failed:?}");
    // Nobody stops it for that.
    fixture.lets("go");
    fixture.has("goes-on").await;
    let row = only(&fixture).await;
    let id = row["job_id"].as_str().unwrap();
    let pid = engine.host.jobs.pid_of(id).unwrap();
    assert!(is_there(pid) && row["pid"].is_null(), "{row:?}");

    assert_eq!(cancel(&engine, id).await.0, JobCancellation::Cancelling);
    assert_eq!(ended(&fixture, &engine, id).await["state"], "cancelled");
    is_gone(pid).await;
}

/// It hears of none that the store refuses.
#[tokio::test]
async fn a_cancellation_is_written_before_the_client_hears_of_it() {
    let fixture = machine(CLAUDE, &format!("{INIT}stay")).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let id = begun(&engine, &work).await;
    is(&fixture, &id, "running").await;
    fixture.change_rows(
        "CREATE TRIGGER refuse BEFORE UPDATE OF cancel_requested_at ON delegation_jobs WHEN NEW.cancel_requested_at IS NOT NULL
         BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
    );
    let failed = engine.cancel(&id).await;
    assert!(matches!(failed, Err(CommandFailure::NotStored(_))), "{failed:?}");
    assert!(!engine.host.jobs.is_told_to_stop(&id));
    fixture.change_rows("DROP TRIGGER refuse");
    let told = (JobCancellation::Cancelling, Some(JobState::Running));
    assert_eq!(cancel(&engine, &id).await, told);
    let row = ended(&fixture, &engine, &id).await;
    assert_eq!(
        json!([row["state"], row["cancel_requested_at"]]),
        json!(["cancelled", NOW])
    );
}

/// It can be faster than the store.
#[tokio::test]
async fn a_client_that_runs_or_ends_before_it_is_written_down_is_never_set_back() {
    let ended_first = format!("state = 'finished', ended_at = '{NOW}', exit_code = 77");
    for (known, answered) in [
        ("state = 'running'", JobState::Running),
        (ended_first.as_str(), JobState::Finished),
    ] {
        let fixture = machine(CLAUDE, &format!("{}{INIT}{REVIEW}", until("go"))).await;
        fixture.change_rows(&format!(
            "CREATE TRIGGER says AFTER INSERT ON delegation_jobs BEGIN
             UPDATE delegation_jobs SET {known} WHERE job_id = NEW.job_id; END"
        ));
        let (engine, work) = ready(&fixture, CLAUDE).await;
        fixture.said();
        let (job, refusal) = ask(&engine, "one", &work).await;
        let Job { job_id, reused, state } = job.unwrap();
        assert_eq!((state, reused, refusal), (answered, false, None));
        let pid = engine.host.jobs.pid_of(&job_id).unwrap();
        let state = state.as_str();
        let line = format!("usage-engine delegation={state} job={job_id} harness=claude-code pid={pid}");
        assert_eq!(fixture.said(), [line]);
        let found = row(&fixture, &job_id);
        assert_eq!(found["state"], answered.as_str());
        if answered == JobState::Running {
            // Which process it is and what it is shown is added.
            assert_eq!((&found["pid"], &found["started_at"]), (&json!(pid), &json!(NOW)));
            assert!(
                found["executed_scope_json"].is_string() && found["guarantee_json"].is_string(),
                "{found:?}"
            );
        }
        fixture.lets("go");
        let found = ended(&fixture, &engine, &job_id).await;
        let exit = if answered == JobState::Running { 0 } else { 77 };
        assert_eq!(
            (&found["state"], &found["exit_code"]),
            (&json!("finished"), &json!(exit))
        );
    }
}

/// It can be done at once, and whoever reads what is told may take their time.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_end_of_a_client_is_written_and_told_after_its_start() {
    let fixture = machine(CLAUDE, "").await;
    does_late(&fixture, &format!("{}exit 3", until("go")));
    let (host, go_on) = fixture.host_whose_reader_waits_at("=starting ");
    let mut engine = Delegations::new(Arc::new(host), &state(&fixture));
    is_patient(&mut engine.limits);
    let engine = Arc::new(engine);
    let work = chosen(&fixture, &engine, CLAUDE, "HEAD").await;
    fixture.said();
    let asking = asking(&engine, work);
    fixture.has("asked").await;
    let holders = Arc::strong_count(&engine);
    fixture.lets("answer");
    fixture.has("reads").await;
    ends(&fixture, &engine, holders).await;
    // Whatever was asked of the store before is done after this.
    fixture.holds_the_store(|_| ()).await.ends().await;
    assert_eq!(only(&fixture).await["ended_at"], Value::Null);
    go_on.send(()).unwrap();
    let (job_id, state) = started(asking.await.unwrap());
    assert_eq!(state, JobState::Starting);
    let row = ended(&fixture, &engine, &job_id).await;
    assert_eq!((&row["state"], &row["exit_code"]), (&json!("failed"), &json!(3)));
    let told = [
        format!("starting job={job_id} harness=claude-code pid={}", row["pid"]),
        format!("output-check job={job_id} verdict=inconclusive recorded=recorded"),
        format!("failed job={job_id} result=error exit=3 turns=null applied=true late=false"),
    ];
    assert_eq!(
        fixture.said(),
        told.map(|told| format!("usage-engine delegation={told}"))
    );
}

/// It had said that it runs, and was done, before the store knew its process.
#[tokio::test]
async fn a_client_that_is_over_before_it_is_written_down_is_answered_with_its_end() {
    let fixture = machine(CLAUDE, "").await;
    does_late(&fixture, &format!("{}exit 3", until("go")));
    fixture.change_rows(
        "CREATE TRIGGER says AFTER INSERT ON delegation_jobs BEGIN
         UPDATE delegation_jobs SET state = 'running' WHERE job_id = NEW.job_id; END",
    );
    let (engine, work) = ready(&fixture, CLAUDE).await;
    fixture.said();
    let asking = asking(&engine, work);
    fixture.has("asked").await;
    let (held, holders) = (fixture.holds_the_store(|_| ()).await, Arc::strong_count(&engine));
    fixture.lets("answer");
    fixture.has("reviewers").await;
    ends(&fixture, &engine, holders).await;
    held.ends().await;
    let (job_id, state) = started(asking.await.unwrap());
    assert_eq!(state, JobState::Failed);
    let row = ended(&fixture, &engine, &job_id).await;
    let told = [
        format!("failed job={job_id} harness=claude-code pid={}", row["pid"]),
        format!("output-check job={job_id} verdict=inconclusive recorded=recorded"),
        format!("failed job={job_id} result=error exit=3 turns=null applied=true late=false"),
    ];
    assert_eq!(
        fixture.said(),
        told.map(|told| format!("usage-engine delegation={told}"))
    );
}

/// The store was busy when the client was done, and still is when the engine is told to end.
#[tokio::test]
async fn a_job_that_was_done_before_the_engine_ends_keeps_its_own_end() {
    let fixture = machine(CLAUDE, &format!("{INIT}{}exit 3", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let id = begun(&engine, &work).await;
    is(&fixture, &id, "running").await;
    fixture.said();
    let held = fixture.holds_the_store(|_| ()).await;
    time_goes_on();
    fixture.lets("go");
    // Nobody but the end of the job asks what time it is.
    within("the end of the client", async || {
        (looks_at_the_clock() > 0).then_some(())
    })
    .await;
    let ending = ending(&engine);
    within("the end", async || engine.host.jobs.is_stopping().then_some(())).await;
    held.ends().await;
    ending.await.unwrap();
    let row = row(&fixture, &id);
    assert_eq!((&row["state"], &row["exit_code"]), (&json!("failed"), &json!(3)));
    let reason = row["failure_reason"].as_str().unwrap();
    assert!(!reason.contains("shutdown"), "{reason}");
    let told = [
        format!("output-check job={id} verdict=inconclusive recorded=recorded"),
        format!("failed job={id} result=error exit=3 turns=null applied=true late=false"),
        "stopped count=1 phase=shutdown".to_owned(),
    ];
    assert_eq!(
        fixture.said(),
        told.map(|told| format!("usage-engine delegation={told}"))
    );
}

/// The page is closed, or the engine gave up the command. Half of a start would leave a client that nobody follows.
#[tokio::test]
async fn a_start_goes_on_when_whoever_asked_for_it_is_gone() {
    let fixture = machine(CLAUDE, &format!("{INIT}{REVIEW}")).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let held = fixture.holds_the_store(|_| ()).await;
    let mut asking = Box::pin(ask(&engine, "one", &work));
    assert!(poll!(&mut asking).is_pending());
    drop(asking);
    held.ends().await;
    let row = within("the end of the job", async || {
        let row = rows(fixture.store.database(), TABLES[0]).pop();
        row.filter(|row| row["state"] == "finished")
    })
    .await;
    assert_eq!(fixture.noted("reviewers"), [row["pid"].to_string()]);
}

fn telling(engine: &Arc<Delegations>, id: &str) -> Telling {
    Telling {
        delegations: Arc::clone(engine),
        job_id: id.to_owned(),
    }
}

fn has_begun(session: &str) -> Event {
    Event::Init {
        native_session_id: session.to_owned(),
        resolved_model: None,
    }
}

/// The launcher is done with a client that has ended, whatever the store still has to do.
#[tokio::test]
async fn what_a_client_said_is_written_though_nobody_waits_for_it_any_more() {
    let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let id = begun(&engine, &work).await;
    is(&fixture, &id, "running").await;
    let (held, telling) = (fixture.holds_the_store(|_| ()).await, telling(&engine, &id));
    let mut said = Box::pin(telling.record(has_begun("native-late")));
    assert!(poll!(&mut said).is_pending());
    drop(said);
    held.ends().await;
    within("the session", async || {
        (row(&fixture, &id)["native_session_id"] == "native-late").then_some(())
    })
    .await;
    fixture.lets("go");
    ended(&fixture, &engine, &id).await;
}

/// Then the launcher stops the client, for nobody would know which session it has.
#[tokio::test]
async fn what_a_client_says_and_the_store_refuses_is_told_to_the_launcher() {
    let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let id = begun(&engine, &work).await;
    is(&fixture, &id, "running").await;
    let telling = telling(&engine, &id);
    assert!(telling.record(Event::Heartbeat).await);
    fixture.change_rows(
        "CREATE TRIGGER refuse BEFORE UPDATE ON delegation_jobs BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
    );
    for event in [has_begun("native"), Event::Heartbeat] {
        assert!(!telling.record(event).await);
    }
    fixture.change_rows("DROP TRIGGER refuse");
    fixture.lets("go");
    assert_eq!(ended(&fixture, &engine, &id).await["state"], "finished");
}

/// The launcher waits for this answer without a limit, and the end of the engine waits for the launcher.
#[tokio::test]
async fn what_a_client_says_while_the_engine_ends_is_answered_without_the_store() {
    let fixture = machine(CLAUDE, &format!("{INIT}{}{REVIEW}", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    let id = begun(&engine, &work).await;
    is(&fixture, &id, "running").await;
    fixture.notes_what_is_written(TABLES[0]);
    let (held, telling) = (fixture.holds_the_store(|_| ()).await, telling(&engine, &id));
    let mut said = std::pin::pin!(telling.record(has_begun("native-late")));
    assert!(poll!(&mut said).is_pending());
    let ending = ending(&engine);
    within("the end", async || engine.host.jobs.is_stopping().then_some(())).await;
    for event in [has_begun("native-later"), Event::Heartbeat] {
        assert_eq!(
            poll!(std::pin::pin!(telling.record(event))),
            std::task::Poll::Ready(true)
        );
    }
    held.ends().await;
    assert!(said.await);
    ending.await.unwrap();
    // What waited for the store already is written, and nothing of what came later. The client called its session so itself.
    let expected = json!([["running", "native-late"], ["failed", "native-engine-1"]]);
    assert_eq!(fixture.written(), expected);
}

/// The client says that it has begun, and the store has no time for it before the engine is told to end.
#[tokio::test]
async fn the_end_of_the_engine_waits_for_what_a_client_says_and_not_the_other_way_round() {
    let fixture = machine(CLAUDE, &format!("{}{INIT}stay", until("go"))).await;
    let (engine, work) = ready(&fixture, CLAUDE).await;
    begun(&engine, &work).await;
    fixture.notes_what_is_written(TABLES[0]);
    let held = fixture.holds_the_store(|_| ()).await;
    time_goes_on();
    fixture.lets("go");
    // Nobody else asks what time it is, and whoever does so waits for the store at once.
    within("what the client says", async || {
        (looks_at_the_clock() > 0).then_some(())
    })
    .await;
    let ending = ending(&engine);
    within("the end", async || engine.host.jobs.is_stopping().then_some(())).await;
    held.ends().await;
    ending.await.unwrap();
    let expected = json!([["running", "native-engine-1"], ["failed", "native-engine-1"]]);
    assert_eq!(fixture.written(), expected);
}

/// A client can leave its answer there, and nobody else may read it.
#[tokio::test]
async fn a_job_has_a_private_directory_for_as_long_as_its_client_works() {
    let fixture = machine(CODEX, &format!("{INIT}{}{REVIEW}", until("go"))).await;
    let (engine, work) = ready(&fixture, CODEX).await;
    let id = begun(&engine, &work).await;
    let directories = state(&fixture).join("delegation");
    let mode = |directory: &Path| fs::metadata(directory).unwrap().permissions().mode() & 0o777;
    let own = directories.join(&id);
    assert_eq!([mode(&directories), mode(&own)], [0o700; 2]);
    let other = directories.join("another");
    for directory in [&own, &other] {
        fs::create_dir_all(directory).unwrap();
        fs::write(directory.join("kept"), "").unwrap();
    }
    fixture.lets("go");
    ended(&fixture, &engine, &id).await;
    assert!(!own.exists() && other.join("kept").exists());
}

/// A row says when it was changed last. Were that after the end of its job, something would have happened since.
#[tokio::test]
async fn every_date_of_a_change_is_the_time_of_the_change() {
    for harness in ExecutorHarness::ALL {
        let fixture = machine(harness, &format!("{INIT}stay")).await;
        let dates = ["started_at", "cancel_requested_at", "ended_at", "released_at"];
        let is_another = dates.map(|date| format!("NEW.{date} IS NOT OLD.{date} AND NEW.{date} <> NEW.updated_at"));
        fixture.change_rows(&format!(
            "CREATE TRIGGER once BEFORE UPDATE ON delegation_jobs WHEN {}
             BEGIN SELECT RAISE(ABORT, 'a change has two dates'); END",
            is_another.join(" OR ")
        ));
        time_goes_on();

        let mut missing = unshared(&fixture);
        for program in ["AI_USAGE_CLAUDE_EXECUTABLE", "AI_USAGE_CODEX_EXECUTABLE"] {
            has_variable(&mut missing.host, program, fixture.home.join("no-such-program"));
        }
        let missing = Arc::new(missing);
        let work = chosen(&fixture, &missing, harness, "HEAD").await;
        if harness == CLAUDE {
            let (job, _) = ask(&missing, "missing", &work).await;
            let row = row(&fixture, &job.unwrap().job_id);
            assert_eq!(row["state"], "failed");
            assert!(row["ended_at"].as_str() > row["requested_at"].as_str(), "{row:?}");
        }

        let (engine, work) = ready(&fixture, harness).await;
        let id = begun(&engine, &work).await;
        // Codex does not say that it has begun in the words of Claude Code.
        if harness == CLAUDE {
            is(&fixture, &id, "running").await;
        }
        assert_eq!(cancel(&engine, &id).await.0, JobCancellation::Cancelling);
        let row = ended(&fixture, &engine, &id).await;
        assert_eq!(row["state"], "cancelled");
        let dates = ["requested_at", "started_at", "cancel_requested_at", "ended_at"].map(|name| row[name].as_str());
        assert!(dates.is_sorted_by(|one, next| one.is_some() && one < next), "{row:?}");
        // The request, the judgment on it and the choice are of one moment.
        let judged: Value = serde_json::from_str(row["qualification_json"].as_str().unwrap()).unwrap();
        assert_eq!(judged["qualifiedAt"], row["requested_at"]);
    }
}
