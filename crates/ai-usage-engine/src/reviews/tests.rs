//! Reviews of a real checkout with a real store and the real process table. Only the clients are scripts. The cases are
//! those of `review-attempts.test.ts`, `review-policy-common.test.ts` and `review-policy-integration.test.ts`, and what
//! an engine must not do besides.

mod policy;
#[path = "../../tests/reviewed/mod.rs"]
pub(crate) mod reviewed;
mod stored;

use std::cell::Cell;
use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant as Moment};

use jiff::{SignedDuration, Timestamp};
use rustix::process::{Pid, test_kill_process};
use tempfile::TempDir;
use tokio::sync::oneshot;

use super::*;
use crate::own_machine::OwnMachine;
use crate::store::Store;
use ai_usage_config::files::ConfigFiles;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_store_writer::reviews::Reservation;
use reviewed::{
    CODEX_ACCOUNT, DESKTOP, FINDING, INIT, RESULT, SESSION, TITLE, alone_until, answers_late, claude, git, settings,
    until,
};

pub(crate) const NOW: &str = "2026-10-22T10:00:00.000Z";
pub(crate) const MACHINE: &str = "engine-machine";
pub(crate) const CLIENTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ai-usage-sources/tests/clients");
/// Far longer than a busy machine needs for anything that is waited for here.
pub(crate) const PATIENCE: Duration = Duration::from_secs(60);
/// Long enough for what most machines do at once. No test fails where that takes longer.
const SHORT: Duration = Duration::from_millis(250);

thread_local! {
    /// How many milliseconds a test has let go by.
    static AHEAD: Cell<i64> = const { Cell::new(0) };
    /// The same, in a test where time goes on.
    static GONE_BY: Cell<Option<i64>> = const { Cell::new(None) };
}

/// How far the time of a test is ahead of its clock: as far as the test says, and in some one millisecond more with each
/// look at it.
pub(crate) fn gone_by() -> SignedDuration {
    let gone_by = GONE_BY.get().map(|gone_by| gone_by + 1);
    GONE_BY.set(gone_by);
    SignedDuration::from_millis(AHEAD.get() + gone_by.unwrap_or_default())
}

/// Lets time go on from now, with each look at the clock.
pub(crate) fn time_goes_on() {
    GONE_BY.set(Some(0));
}

/// How often the clock was looked at since then.
pub(crate) fn looks_at_the_clock() -> i64 {
    GONE_BY.get().unwrap_or_default()
}

/// Lets this much time have gone by since the beginning of the test, in milliseconds.
pub(crate) fn has_gone_by(time: i64) {
    AHEAD.set(time);
}

/// A machine with one session, whose Claude Code does what the test wrote.
pub(crate) struct Fixture {
    pub(crate) checkout: PathBuf,
    /// The home of the clients too.
    pub(crate) home: PathBuf,
    /// What a process that began before the engine carries, once the test starts one. The tests see the processes of each
    /// other, so each one has its own.
    pub(crate) mark: String,
    /// What was told of reviews and jobs.
    said: Arc<Mutex<Vec<String>>>,
    pub(crate) store: Store,
    /// What the checkout is in may be reviewed.
    work: PathBuf,
    _place: TempDir,
}

impl Fixture {
    /// One where nothing stands in the way of a review.
    pub(crate) async fn new() -> Self {
        Self::of(ExecutorHarness::ClaudeCode).await
    }

    /// The same one for the reviews of this client.
    pub(crate) async fn of(harness: ExecutorHarness) -> Self {
        let fixture = Self::unseen(harness).await;
        let account = (harness == ExecutorHarness::Codex).then_some(CODEX_ACCOUNT);
        fixture.sees(harness, account, "2026-10-22T09:58:00Z").await;
        fixture.reads_limits(harness, &[], "2026-10-22T09:57:00Z").await;
        fixture
    }

    /// One where no source has found out anything of the clients.
    pub(crate) async fn unseen(harness: ExecutorHarness) -> Self {
        // One thread may run every test.
        GONE_BY.set(None);
        AHEAD.set(0);
        let place = TempDir::new().unwrap();
        let root = place.path().canonicalize().unwrap();
        let home = root.join("home");
        let (work, checkout) = reviewed::work(&root);
        fs::create_dir_all(home.join(".config/ai-usage")).unwrap();
        fs::create_dir(root.join("bin")).unwrap();
        for (program, name) in [("client", "claude"), ("reviewer", "codex")] {
            symlink(Path::new(CLIENTS).join(program), root.join("bin").join(name)).unwrap();
        }
        fs::write(home.join("tools"), format!("PATH='{}'\n", tools().to_str().unwrap())).unwrap();
        let machine = json!({ "id": MACHINE, "label": "Engine Machine" });
        fs::write(home.join(".config/ai-usage/machine.json"), machine.to_string()).unwrap();
        reviewed::check_out(&checkout);
        let store = Store::open(root.join("store/usage.sqlite"), clock()).await.unwrap();
        let fixture = Self {
            checkout,
            home,
            mark: Uuid::new_v4().to_string(),
            said: Arc::default(),
            store,
            work,
            _place: place,
        };
        let mut settings = settings(harness, &fixture.work);
        if harness == ExecutorHarness::Codex {
            let executor = &mut settings["routing"]["executors"][0];
            executor["accountFingerprint"] = json!(CODEX_ACCOUNT);
            executor["model"] = json!("fixture-model");
            executor["effort"] = json!("high");
        }
        fixture.has_settings(&settings);
        let directory = fixture.checkout.to_str().unwrap().to_owned();
        fixture
            .write(move |writer| reviewed::works_in(writer, MACHINE, &directory))
            .await;
        fixture
    }

    pub(crate) async fn write(&self, work: impl FnOnce(&mut StoreWriter) + Send + 'static) {
        let written = self.store.write(|writer| {
            work(writer);
            Ok(())
        });
        written.await.unwrap();
    }

    pub(crate) async fn sees(&self, harness: ExecutorHarness, account: Option<&str>, at: &str) {
        let (account, at) = (account.map(str::to_owned), at.parse().unwrap());
        self.write(move |writer| reviewed::sees(writer, MACHINE, harness, account.as_deref(), at))
            .await;
    }

    pub(crate) async fn reads_limits(&self, harness: ExecutorHarness, others: &[Value], at: &str) {
        let (others, at) = (others.to_vec(), at.parse().unwrap());
        self.write(move |writer| reviewed::reads_limits(writer, MACHINE, harness, &others, at))
            .await;
    }

    pub(crate) fn has_settings(&self, settings: &Value) {
        self.has_settings_that_say(&settings.to_string());
    }

    pub(crate) fn has_settings_that_say(&self, text: &str) {
        fs::write(self.home.join(".config/ai-usage/config.json"), text).unwrap();
    }

    pub(crate) fn settings(&self) -> Value {
        let text = fs::read_to_string(self.home.join(".config/ai-usage/config.json")).unwrap();
        serde_json::from_str(&text).unwrap()
    }

    pub(crate) fn change_settings(&self, change: impl FnOnce(&mut Value)) {
        let mut settings = self.settings();
        change(&mut settings);
        self.has_settings(&settings);
    }

    /// What Claude Code does with a review from now on.
    pub(crate) fn does(&self, review: &str) {
        fs::write(self.home.join("behaviour"), claude(review)).unwrap();
    }

    /// Lets a client go on that waits for this.
    pub(crate) fn lets(&self, file: &str) {
        fs::write(self.home.join(file), "").unwrap();
    }

    /// Waits until a client has made this.
    pub(crate) async fn has(&self, file: &str) {
        within(file, async || self.home.join(file).exists().then_some(())).await;
    }

    pub(crate) fn noted(&self, name: &str) -> Vec<String> {
        let text = fs::read_to_string(self.home.join(name)).unwrap_or_default();
        text.lines().map(str::to_owned).collect()
    }

    /// The clients that were started to review.
    fn reviewers(&self) -> Vec<u32> {
        let started = self.noted("reviewers");
        started.iter().map(|pid| pid.parse().unwrap()).collect()
    }

    /// The first of them, as soon as it is there.
    async fn reviewer(&self) -> u32 {
        within("the start of a client", async || self.reviewers().first().copied()).await
    }

    /// The reviews of an engine that starts now.
    pub(crate) fn engine(&self) -> Arc<Reviews> {
        Arc::new(self.unshared())
    }

    fn unshared(&self) -> Reviews {
        let mut reviews = Reviews::new(Arc::new(self.host()));
        is_patient(&mut reviews.limits);
        reviews
    }

    /// What an engine works with that starts now.
    pub(crate) fn host(&self) -> Host {
        let root = self.home.parent().unwrap();
        let environment = Environment::default()
            .with("AI_USAGE_CLAUDE_EXECUTABLE", root.join("bin/claude"))
            .with("AI_USAGE_CODEX_EXECUTABLE", root.join("bin/codex"))
            .with("CODEX_HOME", root.join("codex"))
            .with("HOME", &self.home)
            .with("PATH", tools());
        let files = ConfigFiles::new(&self.home, &root.join("installation"));
        let machine = OwnMachine::new(files.ensure_machine(&clock()).unwrap());
        let said = Arc::clone(&self.said);
        Host {
            clock: clock(),
            environment,
            files,
            jobs: Runs::default(),
            machine,
            report: Box::new(move |line| said.lock().unwrap().push(line.to_string())),
            store: self.store.clone(),
        }
    }

    /// The same, and whoever reads what is told `reads` a line like this one, but takes it only once they are let go on.
    pub(crate) fn host_whose_reader_waits_at(&self, line: &'static str) -> (Host, std::sync::mpsc::Sender<()>) {
        let (go_on, may_go_on) = std::sync::mpsc::channel();
        let (said, may_go_on) = (Arc::clone(&self.said), Mutex::new(may_go_on));
        let reads = self.home.join("reads");
        let mut host = self.host();
        host.report = Box::new(move |told| {
            let told = told.to_string();
            if told.contains(line) {
                fs::write(&reads, "").unwrap();
                // What this thread has let go on before does so elsewhere meanwhile.
                tokio::task::block_in_place(|| may_go_on.lock().unwrap().recv().unwrap());
            }
            said.lock().unwrap().push(told);
        });
        (host, go_on)
    }

    /// What was told since this was asked last.
    pub(crate) fn said(&self) -> Vec<String> {
        std::mem::take(&mut *self.said.lock().unwrap())
    }

    fn rows(&self) -> Vec<Value> {
        reviewed::attempts(self.store.database())
    }

    fn row(&self, id: &str) -> Value {
        let row = self.rows().into_iter().find(|row| row["attemptId"] == id);
        row.unwrap_or_else(|| panic!("there is no attempt {id}"))
    }

    /// The row once it is in this state.
    async fn is(&self, id: &str, state: &str) -> Value {
        within("the state of the review", async || {
            Some(self.row(id)).filter(|row| row["state"] == state)
        })
        .await
    }

    /// The columns of an attempt as they are, whether it can be read or not.
    fn columns<const N: usize>(&self, id: &str, columns: [&str; N]) -> [Option<String>; N] {
        let store = rusqlite::Connection::open(self.store.database()).unwrap();
        let read = format!(
            "SELECT {} FROM review_attempts WHERE attempt_id = ?",
            columns.join(", ")
        );
        store
            .query_row(&read, [id], |row| {
                let mut found = [const { None }; N];
                for (index, column) in found.iter_mut().enumerate() {
                    *column = row.get(index)?;
                }
                Ok(found)
            })
            .unwrap()
    }

    pub(crate) fn change_rows(&self, statement: &str) {
        let store = rusqlite::Connection::open(self.store.database()).unwrap();
        store.busy_timeout(PATIENCE).unwrap();
        store.execute_batch(statement).unwrap();
    }

    /// Has the store note every state and session that a row of this table is given from now on. The row only shows the last
    /// ones, and the launcher tells the session once more at the end of the client.
    pub(crate) fn notes_what_is_written(&self, table: &str) {
        self.change_rows(&format!(
            "CREATE TABLE noted (state TEXT, session TEXT);
             CREATE TRIGGER notes AFTER UPDATE ON {table}
             WHEN NEW.state IS NOT OLD.state OR NEW.native_session_id IS NOT OLD.native_session_id
             BEGIN INSERT INTO noted VALUES (NEW.state, NEW.native_session_id); END"
        ));
    }

    /// The state and the session after each of these changes.
    pub(crate) fn written(&self) -> Value {
        let store = rusqlite::Connection::open(self.store.database()).unwrap();
        let mut noted = store
            .prepare("SELECT state, session FROM noted ORDER BY rowid")
            .unwrap();
        let noted = noted.query_map([], |row| {
            let (state, session): (String, Option<String>) = row.try_into()?;
            Ok(json!([state, session]))
        });
        noted.unwrap().map(Result::unwrap).collect()
    }

    /// Holds the thread of the store, until it is told to go on and has done this first.
    pub(crate) async fn holds_the_store(&self, first: impl FnOnce(&mut StoreWriter) + Send + 'static) -> HeldStore {
        let (begin, has_begun) = oneshot::channel();
        let (end, has_ended) = std::sync::mpsc::channel::<()>();
        let store = self.store.clone();
        let holding = tokio::spawn(async move {
            let holding = store.write(move |writer| {
                begin.send(()).unwrap();
                has_ended.recv().unwrap();
                first(writer);
                Ok(())
            });
            holding.await.unwrap();
        });
        has_begun.await.unwrap();
        HeldStore { end, holding }
    }

    /// Waits until this many requests wait for the store that is held, or more of them.
    pub(crate) async fn store_is_wanted_by(&self, many: usize) {
        within("whoever wants the store", async || {
            (self.store.waiting() >= many).then_some(())
        })
        .await;
    }
}

pub(crate) struct HeldStore {
    end: std::sync::mpsc::Sender<()>,
    holding: tokio::task::JoinHandle<()>,
}

impl HeldStore {
    pub(crate) async fn ends(self) {
        self.end.send(()).unwrap();
        self.holding.await.unwrap();
    }
}

/// A busy machine is no reason for a client to end otherwise.
pub(crate) fn is_patient(limits: &mut Limits) {
    for limit in [&mut limits.heartbeat, &mut limits.request, &mut limits.stop_grace] {
        *limit = 2 * PATIENCE;
    }
}

/// What nobody else has yet.
fn own(host: &mut Arc<Host>) -> &mut Host {
    Arc::get_mut(host).unwrap()
}

/// Gives the clients another variable than the one of the fixture.
pub(crate) fn has_variable(host: &mut Arc<Host>, name: &str, value: impl Into<OsString>) {
    let host = own(host);
    host.environment = host.environment.clone().with(name, value);
}

pub(crate) fn clock() -> Clock {
    Clock::frozen(NOW.parse().unwrap())
}

/// Where the own path of the tests leads: some systems have nothing in `/usr/bin`.
pub(crate) fn tools() -> OsString {
    let path = std::env::var_os("PATH").unwrap();
    std::env::join_paths(std::env::split_paths(&path).filter(|directory| directory.is_absolute())).unwrap()
}

/// Asks until there is an answer.
pub(crate) async fn within<T>(what: &str, mut ask: impl AsyncFnMut() -> Option<T>) -> T {
    let began = Moment::now();
    loop {
        if let Some(answer) = ask().await {
            return answer;
        }
        assert!(began.elapsed() < PATIENCE, "{what} takes too long");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

pub(crate) fn is_there(pid: u32) -> bool {
    test_kill_process(Pid::from_raw(pid.cast_signed()).unwrap()).is_ok()
}

pub(crate) async fn is_gone(pid: u32) {
    within("the end of a client", async || (!is_there(pid)).then_some(())).await;
}

pub(crate) fn route(harness: ExecutorHarness) -> String {
    reviewed::route(MACHINE, harness)
}

fn session() -> ReviewTarget {
    ReviewTarget {
        desktop_session_id: None,
        harness: "claude".to_owned(),
        source_session_id: SESSION.to_owned(),
    }
}

pub(crate) type Told = (Attempt, Option<Refusal>);

async fn ask(reviews: &Arc<Reviews>, candidate: &str) -> Told {
    match reviews.start(candidate, &session()).await {
        Ok(Output::ReviewAttempt { attempt, refusal }) => (attempt, refusal),
        other => panic!("{other:?}"),
    }
}

/// Asks Claude Code for a review of the session.
pub(crate) async fn start(reviews: &Arc<Reviews>) -> Told {
    ask(reviews, &route(ExecutorHarness::ClaudeCode)).await
}

/// Asks from somewhere else.
fn asking(reviews: &Arc<Reviews>) -> tokio::task::JoinHandle<Told> {
    let reviews = Arc::clone(reviews);
    tokio::spawn(async move { start(&reviews).await })
}

/// The id of a review that has begun. A client can be done with it before the answer is given.
async fn begun(reviews: &Arc<Reviews>, harness: ExecutorHarness) -> String {
    let (attempt, refusal) = ask(reviews, &route(harness)).await;
    assert_eq!((refusal, attempt.reused), (None, false));
    assert_ne!(attempt.state, AttemptState::Refused);
    attempt.attempt_id
}

/// How often Codex was given something to do, which is what costs something.
fn turns(fixture: &Fixture) -> usize {
    let asked = fixture.noted("trace");
    let turns = asked.iter().filter(|line| line.contains(r#""method":"turn/start""#));
    turns.count()
}

/// Why there is no review. That is kept with the session, and nothing was started.
async fn refused(fixture: &Fixture, reviews: &Arc<Reviews>, candidate: &str) -> (AttemptRefusal, String) {
    let before = reviews.runs.followed();
    let (attempt, refusal) = ask(reviews, candidate).await;
    assert_eq!(reviews.runs.followed(), before);
    let Refused { message, reason } = refusal.unwrap();
    assert_eq!((attempt.state, attempt.reused), (AttemptState::Refused, false));
    let row = fixture.row(&attempt.attempt_id);
    let kept = row["failureReason"].as_str().unwrap();
    // Each of them is cut where its own limit is.
    let (told, begins) = (message.trim_end_matches('…'), format!("{reason}: "));
    let kept = kept.strip_prefix(&begins).unwrap_or_else(|| panic!("{kept}"));
    assert!(kept.starts_with(told) || told.starts_with(kept), "{kept}");
    let nothing = ["declaration", "guarantee", "pid", "scope", "startedAt"];
    assert!(nothing.iter().all(|name| row[*name].is_null()), "{row}");
    assert_eq!(
        (row["state"].as_str(), row["candidateId"].as_str()),
        (Some("refused"), Some(candidate))
    );
    (reason, message)
}

/// How many clients these reviews had so far, whatever each of them has done by now.
pub(crate) fn clients(reviews: &Reviews) -> usize {
    reviews.runs.followed()
}

/// Lets a client end that waits for `go`, and returns once whoever waits for its end has heard of it. `holders` is how many
/// hold the service without that one: whoever starts the client does, and so do whoever waits for its end, from the moment
/// that it is there, and whoever watches over it, until it is over.
///
/// One thread has to do all that is not the test.
pub(crate) async fn ends<T>(fixture: &Fixture, service: &Arc<T>, holders: usize) {
    within("whoever waits for the end of the client", async || {
        (Arc::strong_count(service) == holders + 1).then_some(())
    })
    .await;
    fixture.lets("go");
    // There are fewer once the end is written and told.
    within("the end of the client", async || {
        (Arc::strong_count(service) <= holders).then_some(())
    })
    .await;
    // Whoever watched over it wakes whoever waits for its end before that thread does anything else, and whoever is woken
    // has had their turn before the last of these.
    for _ in 0..3 {
        tokio::spawn(async {}).await.unwrap();
    }
}

/// The row of a review once its end is written.
async fn ended(fixture: &Fixture, reviews: &Reviews, id: &str) -> Value {
    within("the end of the review", async || {
        reviews.runs.pid_of(id).is_none().then_some(())
    })
    .await;
    fixture.row(id)
}

async fn release(reviews: &Reviews, id: &str) -> Value {
    json!(reviews.release(id).await.unwrap())
}

fn release_of(id: &str, result: &str, evidence: Option<&str>, pids: &[u32], at: Option<&str>) -> Value {
    json!({
        "kind": "review-reservation-release",
        "attemptId": id,
        "evidence": evidence,
        "pids": pids,
        "releasedAt": at,
        "result": result,
    })
}

async fn stop(reviews: &Reviews, id: &str) -> AttemptStop {
    match reviews.stop(id).await {
        Ok(Output::ReviewAttemptStop { attempt_id, result }) if attempt_id == id => result,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_review_is_started_followed_and_ended_and_whoever_asks_again_meanwhile_gets_the_same_one() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{}{INIT}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let (first, refusal) = start(&reviews).await;
    assert_eq!(
        (first.reused, first.state, refusal),
        (false, AttemptState::Starting, None)
    );
    let id = &first.attempt_id;
    let again = Attempt {
        reused: true,
        ..first.clone()
    };
    assert_eq!(start(&reviews).await, (again, None));
    let pid = fixture.reviewer().await;
    assert_eq!(reviews.runs.pid_of(id), Some(pid));

    fixture.lets("go");
    let row = ended(&fixture, &reviews, id).await;
    let [base, head] = ["HEAD^", "HEAD"].map(|commit| git(&fixture.checkout, &["rev-parse", commit]));
    let expected = json!({
        "acceptance": "pending",
        "attemptId": id,
        "candidateId": route(ExecutorHarness::ClaudeCode),
        "durationMs": 2222,
        "endedAt": NOW,
        "executorHarness": "claude-code",
        "exitCode": 0,
        "failureReason": null,
        "nativeSessionId": "native-engine-1",
        "nativeTurnId": null,
        "numTurns": 4,
        "pid": pid,
        "releasedAt": null,
        "requestedAt": NOW,
        "resultExcerpt": FINDING,
        "resultKind": "review",
        "startedAt": NOW,
        "state": "finished",
        "stopConfirmedAt": null,
        "stopRequestedAt": null,
        "validations": [],
        "declaration": {
            "accountScope": "personal",
            "authorization": "allowed",
            "capabilities": ["read-only-review"],
            "declaredAt": "2026-10-21T08:00:00.000Z",
            "effort": null,
            "harness": "claude-code",
            "machineId": MACHINE,
            "model": null,
            "quality": "review-capable",
            "subscription": "verified",
            "targets": [{ "kind": "any-local-session" }],
        },
        "target": {
            "checkoutOrigin": "desktop-cwd",
            "checkoutPath": fixture.checkout,
            "desktopSessionId": DESKTOP,
            "harness": "claude",
            "projectLabel": null,
            "sessionTitle": TITLE,
            "sourceSessionId": SESSION,
        },
    });
    for (name, expected) in expected.as_object().unwrap() {
        assert_eq!(&row[name], expected, "{name}");
    }
    for (name, expected) in [
        ("base", "first-parent"),
        ("baseSha", &base),
        ("headSha", &head),
        ("subject", "second"),
    ] {
        assert_eq!(row["scope"][name], expected, "{name}");
    }
    assert_eq!(row["guarantee"]["tools"], json!(["Read", "Grep", "Glob"]));
    // Its own number is in the arguments of its client, and tells it from any other process.
    let session = row["launchSessionId"].as_str().unwrap();
    assert!(Uuid::parse_str(session).is_ok());
    let launches = fixture.noted("launches");
    assert!(launches[0].contains(&format!("--session-id {session}")), "{launches:?}");
    assert_eq!((launches.len(), reviews.runs.followed()), (1, 1));
    // The client is told what the session is called.
    assert!(fixture.noted("prompt").join("\n").contains(TITLE));
    assert_eq!(fixture.columns(id, ["base_sha", "head_sha"]), [Some(base), Some(head)]);
    assert_eq!(fixture.rows().len(), 1);

    // It holds nothing any more.
    let next = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    assert_ne!(&next, id);
    ended(&fixture, &reviews, &next).await;
}

#[tokio::test]
async fn a_client_that_hands_in_no_review_has_failed_and_the_reason_is_kept() {
    let fixture = Fixture::new().await;
    let mut reviews = fixture.unshared();
    let result = r#"say '{"type":"result","is_error":true,"subtype":"error_max_turns","result":"Max turns"}'"#;
    fixture.does(&format!("{INIT}{result}"));
    let shared = fixture.engine();
    let id = begun(&shared, ExecutorHarness::ClaudeCode).await;
    let row = ended(&fixture, &shared, &id).await;
    let told = |row: &Value| json!([row["state"], row["resultKind"], row["exitCode"], row["resultExcerpt"]]);
    assert_eq!(told(&row), json!(["failed", "error", 0, "Max turns"]));
    assert!(row["failureReason"].as_str().unwrap().contains("error result"), "{row}");

    fixture.does(&format!("{INIT}exit 1"));
    let id = begun(&shared, ExecutorHarness::ClaudeCode).await;
    let row = ended(&fixture, &shared, &id).await;
    assert_eq!(told(&row), json!(["failed", "error", 1, null]));
    assert_eq!(row["failureReason"], "exit 1 without a result message");

    fixture.does(&format!("{INIT}stay"));
    reviews.limits.timeout = SHORT;
    let reviews = Arc::new(reviews);
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    let row = ended(&fixture, &reviews, &id).await;
    assert_eq!(
        (&row["state"], &row["resultKind"]),
        (&json!("failed"), &json!("timeout"))
    );
    assert!(row["failureReason"].as_str().unwrap().contains("timed out"), "{row}");
    assert_eq!(fixture.rows().len(), 3);
}

/// Then nothing runs, and the attempt that was written before says why.
#[tokio::test]
async fn a_client_that_cannot_be_started_has_failed() {
    let fixture = Fixture::new().await;
    let mut reviews = fixture.unshared();
    let missing = fixture.home.join("no-such-claude");
    has_variable(&mut reviews.host, "AI_USAGE_CLAUDE_EXECUTABLE", missing);
    let (attempt, refusal) = start(&Arc::new(reviews)).await;
    assert_eq!(
        (attempt.state, attempt.reused, refusal),
        (AttemptState::Failed, false, None)
    );
    let row = fixture.row(&attempt.attempt_id);
    assert_eq!(
        (&row["endedAt"], &row["resultKind"], &row["pid"]),
        (&json!(NOW), &json!("error"), &Value::Null)
    );
    let reason = row["failureReason"].as_str().unwrap();
    assert!(reason.starts_with("executor-unavailable"), "{reason}");
}

/// A row says when it was changed last. Were that after the end of its review, something would have happened since.
#[tokio::test]
async fn every_date_of_a_change_is_the_time_of_the_change() {
    for harness in ExecutorHarness::ALL {
        let fixture = Fixture::of(harness).await;
        let dates = [
            "started_at",
            "stop_requested_at",
            "stop_confirmed_at",
            "ended_at",
            "released_at",
        ];
        let is_another = dates.map(|date| format!("NEW.{date} IS NOT OLD.{date} AND NEW.{date} <> NEW.updated_at"));
        fixture.change_rows(&format!(
            "CREATE TRIGGER once BEFORE UPDATE ON review_attempts WHEN {}
             BEGIN SELECT RAISE(ABORT, 'a change has two dates'); END",
            is_another.join(" OR ")
        ));
        time_goes_on();

        let mut reviews = fixture.unshared();
        for program in ["AI_USAGE_CLAUDE_EXECUTABLE", "AI_USAGE_CODEX_EXECUTABLE"] {
            let missing = fixture.home.join("no-such-program");
            has_variable(&mut reviews.host, program, missing);
        }
        let (attempt, refusal) = ask(&Arc::new(reviews), &route(harness)).await;
        assert_eq!((attempt.state, refusal), (AttemptState::Failed, None));
        let row = fixture.row(&attempt.attempt_id);
        assert!(row["endedAt"].as_str() > row["requestedAt"].as_str(), "{row}");

        fixture.does(&format!("{INIT}stay"));
        fs::write(fixture.home.join("mode"), "wait").unwrap();
        let reviews = fixture.engine();
        let id = begun(&reviews, harness).await;
        fixture.is(&id, "running").await;
        assert_eq!(stop(&reviews, &id).await, AttemptStop::Requested);
        let row = ended(&fixture, &reviews, &id).await;
        let dates = ["requestedAt", "startedAt", "stopRequestedAt", "endedAt"].map(|name| row[name].as_str());
        assert!(dates.is_sorted_by(|one, next| one.is_some() && one < next), "{row}");
    }
}

/// It can be faster than the store. What it said is kept, and the answer says it.
#[tokio::test]
async fn a_client_that_runs_or_ends_before_it_is_written_down_is_never_set_back() {
    let ended_first = format!("state = 'finished', ended_at = '{NOW}', result_excerpt = 'Done before'");
    for (said, answered, kept) in [
        ("state = 'running'", AttemptState::Running, FINDING),
        (ended_first.as_str(), AttemptState::Finished, "Done before"),
    ] {
        let fixture = Fixture::new().await;
        fixture.does(&format!("{}{INIT}{RESULT}", until("go")));
        // The store hears it before the engine writes that the client has started.
        fixture.change_rows(&format!(
            "CREATE TRIGGER says AFTER INSERT ON review_attempts BEGIN
             UPDATE review_attempts SET {said} WHERE attempt_id = NEW.attempt_id; END"
        ));
        let reviews = fixture.engine();
        let (attempt, refusal) = start(&reviews).await;
        assert_eq!((attempt.state, attempt.reused, refusal), (answered, false, None));
        let row = fixture.row(&attempt.attempt_id);
        assert_eq!(row["state"], answered.as_str());
        if answered == AttemptState::Running {
            // Which process it is and what it reviews is added.
            assert_eq!(
                (&row["pid"], &row["startedAt"]),
                (&json!(fixture.reviewer().await), &json!(NOW))
            );
            assert!(row["scope"].is_object() && row["guarantee"].is_object(), "{row}");
        }
        fixture.lets("go");
        let row = ended(&fixture, &reviews, &attempt.attempt_id).await;
        assert_eq!(
            (&row["state"], &row["resultExcerpt"]),
            (&json!("finished"), &json!(kept))
        );
    }
}

/// It can be done at once, and whoever reads what is told may take their time.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_end_of_a_client_is_written_and_told_after_its_start() {
    let fixture = Fixture::new().await;
    let review = format!("{}exit 3", until("go"));
    fs::write(fixture.home.join("behaviour"), answers_late(&review)).unwrap();
    let (host, go_on) = fixture.host_whose_reader_waits_at("=starting ");
    let mut reviews = Reviews::new(Arc::new(host));
    is_patient(&mut reviews.limits);
    let reviews = Arc::new(reviews);
    let asking = asking(&reviews);
    fixture.has("asked").await;
    let holders = Arc::strong_count(&reviews);
    fixture.lets("answer");
    let pid = fixture.reviewer().await;
    fixture.has("reads").await;
    ends(&fixture, &reviews, holders).await;
    // Whatever was asked of the store before is done after this.
    fixture.holds_the_store(|_| ()).await.ends().await;
    assert_eq!(fixture.rows()[0]["endedAt"], Value::Null);
    go_on.send(()).unwrap();
    let (attempt, refusal) = asking.await.unwrap();
    assert_eq!((attempt.state, refusal), (AttemptState::Starting, None));
    let id = &attempt.attempt_id;
    let row = ended(&fixture, &reviews, id).await;
    assert_eq!((&row["state"], &row["exitCode"]), (&json!("failed"), &json!(3)));
    assert_eq!(
        fixture.said()[1..],
        [
            format!("usage-engine review-attempt=starting attempt={id} pid={pid}"),
            format!("usage-engine review-attempt=failed attempt={id} exit=3 turns=null applied=true late=false"),
        ]
    );
}

/// Codex says that it runs before anybody knows its process, and can be over by the time that the store does. What it says
/// is in the store here from the beginning, and Claude Code stands for it.
#[tokio::test]
async fn a_client_that_is_over_before_it_is_written_down_is_answered_with_its_end() {
    let fixture = Fixture::new().await;
    let review = format!("{}exit 3", until("go"));
    fs::write(fixture.home.join("behaviour"), answers_late(&review)).unwrap();
    fixture.change_rows(
        "CREATE TRIGGER says AFTER INSERT ON review_attempts BEGIN
         UPDATE review_attempts SET state = 'running' WHERE attempt_id = NEW.attempt_id; END",
    );
    let reviews = fixture.engine();
    let asking = asking(&reviews);
    fixture.has("asked").await;
    let (held, holders) = (fixture.holds_the_store(|_| ()).await, Arc::strong_count(&reviews));
    fixture.lets("answer");
    let pid = fixture.reviewer().await;
    ends(&fixture, &reviews, holders).await;
    held.ends().await;
    let (attempt, refusal) = asking.await.unwrap();
    assert_eq!((attempt.state, refusal), (AttemptState::Failed, None));
    let id = &attempt.attempt_id;
    ended(&fixture, &reviews, id).await;
    assert_eq!(
        fixture.said()[1..],
        [
            format!("usage-engine review-attempt=failed attempt={id} pid={pid}"),
            format!("usage-engine review-attempt=failed attempt={id} exit=3 turns=null applied=true late=false"),
        ]
    );
}

#[tokio::test]
async fn another_model_of_an_account_is_the_one_that_the_client_is_started_with() {
    let fixture = Fixture::unseen(ExecutorHarness::ClaudeCode).await;
    fixture.change_settings(|settings| {
        let executor = &mut settings["routing"]["executors"][0];
        executor["model"] = json!("Fable");
        executor["alternateModels"] = json!(["Opus"]);
    });
    let used = json!({
        "blocked": true, "group": "weekly", "id": "model:Fable", "label": "Fable · Weekly", "limitSeconds": null,
        "remainingPercent": 0, "resetsAt": "2026-10-24T05:00:00.000Z", "scope": "model", "usedPercent": 100,
    });
    fixture
        .sees(ExecutorHarness::ClaudeCode, None, "2026-10-22T09:58:00Z")
        .await;
    fixture
        .reads_limits(ExecutorHarness::ClaudeCode, &[used], "2026-10-22T09:57:00Z")
        .await;
    fixture.does(&format!("{INIT}{RESULT}"));
    let reviews = fixture.engine();
    let first = route(ExecutorHarness::ClaudeCode);
    let (reason, _) = refused(&fixture, &reviews, &first).await;
    assert_eq!(reason, AttemptRefusal::RecommendationNotReal);

    let second = format!("{first}:model:1:Opus");
    let (attempt, refusal) = ask(&reviews, &second).await;
    assert_eq!(refusal, None);
    let row = ended(&fixture, &reviews, &attempt.attempt_id).await;
    assert_eq!(
        (&row["state"], &row["candidateId"]),
        (&json!("finished"), &json!(second))
    );
    assert_eq!(row["guarantee"]["model"], "Opus");
    // The declaration is kept as it was written, and the guarantee names the model that ran.
    assert_eq!(row["declaration"]["model"], "Fable");
    assert_eq!(row["declaration"]["alternateModels"], json!(["Opus"]));
    let launches = fixture.noted("launches");
    assert!(launches[0].contains("--model Opus"), "{launches:?}");
}

/// What was observed two minutes ago says nothing of who is signed in now.
#[tokio::test]
async fn nothing_is_started_with_another_account_than_the_one_that_is_pinned() {
    let account = |name: &str| json!({ "authMethod": "claude.ai", "email": format!("{name}@example.invalid"), "loggedIn": true, "orgId": name });
    let digest = |name: &str| {
        let identity = ai_usage_domain::executor::claude_account_identity(&account(name)).unwrap();
        let mut digest = ai_usage_domain::json_output::sha256_hex(&identity);
        digest.truncate(16);
        digest
    };
    let pin = digest("one");
    let fixture = Fixture::unseen(ExecutorHarness::ClaudeCode).await;
    fixture.change_settings(|settings| settings["routing"]["executors"][0]["accountFingerprint"] = json!(pin));
    fixture
        .sees(ExecutorHarness::ClaudeCode, Some(&pin), "2026-10-22T09:58:00Z")
        .await;
    fixture
        .reads_limits(ExecutorHarness::ClaudeCode, &[], "2026-10-22T09:57:00Z")
        .await;
    fixture.does(&format!("{INIT}{RESULT}"));
    // Codex would answer as well.
    fs::write(fixture.home.join("mode"), "success").unwrap();
    let is_signed_in = |answer: &str| fs::write(fixture.home.join("account"), answer).unwrap();
    let reviews = fixture.engine();
    let candidate = route(ExecutorHarness::ClaudeCode);

    // It is started for one question alone.
    let is_refused = async |reviews: &Arc<Reviews>, expected: String, questions: usize| {
        let before = fixture.noted("processes").len();
        let told = refused(&fixture, reviews, &candidate).await;
        assert_eq!(told, (AttemptRefusal::IdentityChanged, expected));
        assert_eq!(fixture.noted("processes").len(), before + questions);
    };

    is_signed_in(&account("other").to_string());
    let expected = format!(
        "Claude Code is now signed in to another account (fingerprint {}) than the pin {pin}: sign back in to that \
         account, or re-declare accountFingerprint and declaredAt",
        digest("other")
    );
    is_refused(&reviews, expected, 1).await;
    let unconfirmed = |evidence: &str| {
        format!(
            "the signed-in account could not be confirmed against the pin {pin} at start ({evidence}); qualify again"
        )
    };
    for (answer, evidence) in [
        (r#"{"loggedIn":false}"#, "claude auth status exit 0 loggedIn=false"),
        ("nothing", "claude auth status exit 0 without a loggedIn field"),
    ] {
        is_signed_in(answer);
        is_refused(&reviews, unconfirmed(evidence), 1).await;
    }
    // Where it was looked for is told to nobody.
    let mut elsewhere = fixture.unshared();
    let missing = fixture.home.join("no-such-claude");
    has_variable(&mut elsewhere.host, "AI_USAGE_CLAUDE_EXECUTABLE", missing);
    is_refused(&Arc::new(elsewhere), unconfirmed("claude auth status unavailable"), 0).await;

    is_signed_in(&account("one").to_string());
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    let row = ended(&fixture, &reviews, &id).await;
    assert_eq!(
        (&row["state"], &row["declaration"]["accountFingerprint"]),
        (&json!("finished"), &json!(pin))
    );
    // Nobody asked who is signed in to it: it has no part in this review.
    assert!(!fixture.home.join("leader").exists());
}

/// The client of the first engine goes on, as after its sudden death. Nobody has its pipe any more.
#[tokio::test]
async fn a_review_that_still_runs_after_a_restart_keeps_its_place_and_is_left_alone() {
    let fixture = Fixture::new().await;
    fixture.does(&alone_until("go", INIT));
    let engine = fixture.engine();
    let id = begun(&engine, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    let pid = fixture.reviewers()[0];

    let restarted = fixture.engine();
    restarted.recover().await.unwrap();
    let row = fixture.row(&id);
    let reason = format!(
        "engine restarted while running; a process carrying its launch marker still runs (pid {pid}); it is not adopted \
         or stopped, and the target stays reserved"
    );
    assert_eq!(
        json!([row["state"], row["releasedAt"], row["failureReason"], row["endedAt"]]),
        json!(["lost", null, reason, NOW])
    );
    let (reason, message) = refused(&fixture, &restarted, &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
    let marker = row["launchSessionId"].as_str().unwrap();
    let expected = format!(
        "attempt {id} lost contact at {NOW}, and a process carrying --session-id {marker} still runs (pid {pid}). The \
         engine neither adopts nor stops a process it no longer owns: end that review in the harness; a review is accepted \
         again once no process carries that marker."
    );
    assert_eq!(message, expected);
    // Nobody can say that it has ended while it runs, and only its own engine can stop it.
    let found = release_of(&id, "process-found", None, &[pid], None);
    assert_eq!(release(&restarted, &id).await, found);
    assert_eq!(release(&engine, &id).await, found);
    assert_eq!(stop(&restarted, &id).await, AttemptStop::NotOwned);
    assert!(is_there(pid) && fixture.row(&id)["releasedAt"].is_null());

    // The engine that started it stops it, and writes the end that it saw.
    engine.shut_down().await.unwrap();
    is_gone(pid).await;
    let row = fixture.row(&id);
    assert_eq!(
        json!([
            row["state"],
            row["releaseEvidence"],
            row["releasedAt"],
            row["resultKind"]
        ]),
        json!(["lost", "outcome-recorded-late", NOW, "error"])
    );
    let next = begun(&restarted, ExecutorHarness::ClaudeCode).await;
    fixture.is(&next, "running").await;
    restarted.shut_down().await.unwrap();
    let row = fixture.row(&next);
    let reason =
        "stopped at engine shutdown: the engine terminated its process and saw it exit (terminated by the engine)";
    assert_eq!(
        json!([row["state"], row["failureReason"], row["resultKind"], row["releasedAt"]]),
        json!(["failed", reason, "error", null])
    );
    is_gone(fixture.reviewers()[1]).await;
    let late = restarted.start(&route(ExecutorHarness::ClaudeCode), &session()).await;
    assert_eq!(late, Err(CommandFailure::Stopping));
    assert_eq!(fixture.rows().len(), 3);
}

/// The client replaced itself by another program, so nothing in the process table says any more that it is one.
#[tokio::test]
async fn a_lost_review_that_no_process_carries_the_mark_of_gives_its_place_back() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}exec sleep 300"));
    let engine = fixture.engine();
    let id = begun(&engine, ExecutorHarness::ClaudeCode).await;
    let row = fixture.is(&id, "running").await;
    let marker = row["launchSessionId"].as_str().unwrap();
    within("the end of the mark", async || {
        let scan = find_processes(ExecutorHarness::ClaudeCode, marker, &engine.host.environment).await;
        (scan == ProcessScan::Absent).then_some(())
    })
    .await;
    fixture
        .write(|writer| {
            mark_review_attempts_lost(writer, MACHINE, NOW, |_| "lost".to_owned()).unwrap();
        })
        .await;
    // Whoever started it knows better.
    let pid = fixture.reviewers()[0];
    let (reason, message) = refused(&fixture, &engine, &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
    assert!(message.contains(&format!("still runs (pid {pid})")), "{message}");
    let found = release_of(&id, "process-found", None, &[pid], None);
    assert_eq!(release(&engine, &id).await, found);

    fixture.does(&format!("{INIT}{RESULT}"));
    let restarted = fixture.engine();
    let next = begun(&restarted, ExecutorHarness::ClaudeCode).await;
    let row = fixture.row(&id);
    assert_eq!(
        json!([row["state"], row["releaseEvidence"], row["releasedAt"]]),
        json!(["lost", "process-absent", NOW])
    );
    assert_eq!(ended(&fixture, &restarted, &next).await["state"], "finished");
    engine.shut_down().await.unwrap();
}

#[tokio::test]
async fn what_a_lost_review_still_says_changes_nothing_but_its_end_which_frees_its_place() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let engine = fixture.engine();
    let id = begun(&engine, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    let restarted = fixture.engine();
    restarted.recover().await.unwrap();
    let lost = fixture.row(&id);
    assert_eq!((&lost["state"], &lost["releasedAt"]), (&json!("lost"), &Value::Null));

    let telling = Telling {
        attempt_id: id.clone(),
        reviews: Arc::clone(&engine),
    };
    for event in [
        Event::Heartbeat,
        Event::Init("native-late".to_owned()),
        Event::Turn("turn".to_owned()),
    ] {
        assert!(telling.record(event).await);
    }
    assert_eq!(fixture.row(&id), lost);
    let (reason, _) = refused(&fixture, &restarted, &route(ExecutorHarness::ClaudeCode)).await;
    assert_eq!(reason, AttemptRefusal::AttemptUnresolved);

    fixture.lets("go");
    let row = ended(&fixture, &engine, &id).await;
    assert_eq!(
        json!([
            row["state"],
            row["releaseEvidence"],
            row["resultExcerpt"],
            row["resultKind"]
        ]),
        json!(["lost", "outcome-recorded-late", FINDING, "review"])
    );
    let next = begun(&restarted, ExecutorHarness::ClaudeCode).await;
    ended(&fixture, &restarted, &next).await;
}

#[tokio::test]
async fn a_review_is_stopped_once_and_only_by_the_engine_that_started_it() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}stay"));
    let reviews = fixture.engine();
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    assert_eq!(stop(&fixture.engine(), &id).await, AttemptStop::NotOwned);
    assert_eq!(stop(&reviews, "unknown").await, AttemptStop::NotOwned);
    assert_eq!(fixture.row(&id)["stopRequestedAt"], Value::Null);

    assert_eq!(stop(&reviews, &id).await, AttemptStop::Requested);
    assert_eq!(fixture.row(&id)["stopRequestedAt"], NOW);
    let row = ended(&fixture, &reviews, &id).await;
    // It was a person who stopped it, and not the end of the engine.
    assert_eq!(
        json!([row["state"], row["failureReason"], row["stopRequestedAt"]]),
        json!(["failed", "terminated by the engine", NOW])
    );
    assert_eq!(stop(&reviews, &id).await, AttemptStop::AlreadyEnded);
    is_gone(fixture.reviewers()[0]).await;
}

/// Its client is gone, and the store has had no time yet to hear how it ended.
#[tokio::test]
async fn a_review_belongs_to_its_engine_until_its_end_is_written() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    let held = fixture.holds_the_store(|_| ()).await;
    // The test holds the service, and so does whoever waits for the end.
    ends(&fixture, &reviews, 2).await;
    is_gone(fixture.reviewers()[0]).await;
    // Whoever wants to stop it waits for the store after the end, and is not told that it is not there.
    let stopping = tokio::spawn({
        let (reviews, id) = (Arc::clone(&reviews), id.clone());
        async move { stop(&reviews, &id).await }
    });
    fixture.store_is_wanted_by(2).await;
    held.ends().await;
    assert_ne!(stopping.await.unwrap(), AttemptStop::NotOwned);
    assert_eq!(ended(&fixture, &reviews, &id).await["endedAt"], NOW);
}

/// The store refuses what follows the start of the client. The command fails, but the client is one of this engine, and
/// its review is kept.
#[tokio::test]
async fn a_client_that_cannot_be_written_down_is_followed_until_its_end() {
    let fixture = Fixture::new().await;
    let review = format!("echo > \"$HOME/ready\"\n{}{INIT}{RESULT}", until("go"));
    fs::write(fixture.home.join("behaviour"), answers_late(&review)).unwrap();
    let reviews = fixture.engine();
    let asking = tokio::spawn({
        let reviews = Arc::clone(&reviews);
        async move { reviews.start(&route(ExecutorHarness::ClaudeCode), &session()).await }
    });
    fixture.has("asked").await;
    // The attempt is written by now, and the client will be there before its number is.
    let held = fixture
        .holds_the_store(|writer| {
            let refuse = "CREATE TRIGGER refuse BEFORE UPDATE OF pid ON review_attempts WHEN NEW.pid IS NOT NULL
                BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END";
            let made = writer.transaction("fixture", |store| Ok(store.execute_batch(refuse)?));
            made.unwrap();
        })
        .await;
    fixture.lets("answer");
    fixture.has("ready").await;
    let pid = fixture.reviewer().await;
    held.ends().await;
    let failed = asking.await.unwrap();
    assert!(matches!(failed, Err(CommandFailure::NotStored(_))), "{failed:?}");
    let rows = fixture.rows();
    let id = rows[0]["attemptId"].as_str().unwrap();
    assert_eq!((rows.len(), reviews.runs.pid_of(id)), (1, Some(pid)));
    assert_eq!(
        (&rows[0]["state"], &rows[0]["pid"]),
        (&json!("requested"), &Value::Null)
    );

    // Nobody stops it for that.
    fixture.lets("go");
    let row = ended(&fixture, &reviews, id).await;
    assert_eq!((&row["state"], &row["pid"]), (&json!("finished"), &Value::Null));
    assert_eq!(
        (&row["resultKind"], &row["resultExcerpt"]),
        (&json!("review"), &json!(FINDING))
    );
}

/// The launcher is done with a client that has ended, whatever the store still has to do.
#[tokio::test]
async fn what_a_client_said_is_written_though_nobody_waits_for_it_any_more() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    let telling = Telling {
        attempt_id: id.clone(),
        reviews: Arc::clone(&reviews),
    };
    let held = fixture.holds_the_store(|_| ()).await;
    let mut said = Box::pin(telling.record(Event::Turn("turn-one".to_owned())));
    assert!(futures_util::poll!(&mut said).is_pending());
    drop(said);
    held.ends().await;
    within("the turn", async || {
        (fixture.row(&id)["nativeTurnId"] == "turn-one").then_some(())
    })
    .await;
    fixture.lets("go");
    ended(&fixture, &reviews, &id).await;
}

/// The page is closed, or the engine gave up the command. Half of a start would leave a client that nobody follows.
#[tokio::test]
async fn a_start_goes_on_when_whoever_asked_for_it_is_gone() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{RESULT}"));
    let reviews = fixture.engine();
    let held = fixture.holds_the_store(|_| ()).await;
    let mut asking = Box::pin(start(&reviews));
    assert!(futures_util::poll!(&mut asking).is_pending());
    drop(asking);
    held.ends().await;
    let row = within("the end of the review", async || {
        let row = fixture.rows().into_iter().next();
        row.filter(|row| row["state"] == "finished")
    })
    .await;
    assert_eq!(row["pid"], fixture.reviewers()[0]);
}

/// The launcher waits for this answer without a limit, and the end of the engine waits for the launcher.
#[tokio::test]
async fn what_a_client_says_while_the_engine_ends_is_answered_without_the_store() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    fixture.notes_what_is_written("review_attempts");
    let telling = Telling {
        attempt_id: id,
        reviews: Arc::clone(&reviews),
    };
    let held = fixture.holds_the_store(|_| ()).await;
    let mut said = std::pin::pin!(telling.record(Event::Init("native-late".to_owned())));
    assert!(futures_util::poll!(&mut said).is_pending());
    let mut ending = std::pin::pin!(reviews.shut_down());
    assert!(futures_util::poll!(&mut ending).is_pending());
    for event in [Event::Init("native-later".to_owned()), Event::Heartbeat] {
        let answer = futures_util::poll!(std::pin::pin!(telling.record(event)));
        assert_eq!(answer, std::task::Poll::Ready(true));
    }
    held.ends().await;
    assert!(said.await);
    ending.await.unwrap();
    // What waited for the store already is written, and nothing of what came later. The client called its session so itself.
    let expected = json!([["running", "native-late"], ["failed", "native-engine-1"]]);
    assert_eq!(fixture.written(), expected);
}

/// Then the launcher stops the client, for nobody would know which session it has.
#[tokio::test]
async fn what_a_client_says_and_the_store_refuses_is_told_to_the_launcher() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    fixture.change_rows(
        "CREATE TRIGGER refuse BEFORE UPDATE ON review_attempts BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
    );
    let telling = Telling {
        attempt_id: id.clone(),
        reviews: Arc::clone(&reviews),
    };
    for event in [
        Event::Init("native".to_owned()),
        Event::Heartbeat,
        Event::Turn("turn".to_owned()),
    ] {
        assert!(!telling.record(event).await);
    }
    fixture.change_rows("DROP TRIGGER refuse");
    fixture.lets("go");
    assert_eq!(ended(&fixture, &reviews, &id).await["state"], "finished");
}

/// Codex does in this mode what it does in the other tests, once the test lets it `answer`.
fn codex_answers_late(fixture: &Fixture, mode: &str) {
    fs::write(fixture.home.join("mode"), mode).unwrap();
    let codex = fixture.home.with_file_name("bin").join("codex");
    fs::remove_file(&codex).unwrap();
    symlink(Path::new(CLIENTS).join("client"), codex).unwrap();
    let wait = until("answer");
    let slowly =
        format!("if [ \"$1\" = app-server ]; then echo > \"$HOME/asked\"\n{wait}fi\nexec '{CLIENTS}/reviewer' \"$@\"");
    fs::write(fixture.home.join("behaviour"), slowly).unwrap();
}

/// The client says that it has begun, and the store has no time for it before the engine is told to end.
#[tokio::test]
async fn the_end_of_the_engine_waits_for_what_a_client_says_and_not_the_other_way_round() {
    for harness in ExecutorHarness::ALL {
        let fixture = Fixture::of(harness).await;
        // Neither says anything before it is let, nor ends before it is told to.
        match harness {
            ExecutorHarness::ClaudeCode => fixture.does(&format!("{}{INIT}stay", until("answer"))),
            ExecutorHarness::Codex => codex_answers_late(&fixture, "wait"),
        }
        let reviews = fixture.engine();
        let asking = tokio::spawn({
            let reviews = Arc::clone(&reviews);
            async move { reviews.start(&route(harness), &session()).await }
        });
        // The process of Claude Code is written down before it says anything, and the one of Codex after that.
        let before = match harness {
            ExecutorHarness::ClaudeCode => "starting",
            ExecutorHarness::Codex => {
                fixture.has("asked").await;
                "requested"
            }
        };
        within("the review", async || {
            fixture.rows().iter().any(|row| row["state"] == before).then_some(())
        })
        .await;
        fixture.notes_what_is_written("review_attempts");
        let held = fixture.holds_the_store(|_| ()).await;
        time_goes_on();
        fixture.lets("answer");
        // Nobody else asks what time it is, and whoever does so waits for the store at once.
        within("what the client says", async || {
            (looks_at_the_clock() > 0).then_some(())
        })
        .await;
        let ending = tokio::spawn({
            let reviews = Arc::clone(&reviews);
            async move { reviews.shut_down().await }
        });
        within("the end", async || reviews.runs.is_stopping().then_some(())).await;
        held.ends().await;
        let ended = tokio::time::timeout(PATIENCE, ending).await;
        ended.expect("the engine never ends").unwrap().unwrap();
        drop(asking.await.unwrap());
        let rows = fixture.rows();
        assert_eq!(rows.len(), 1);
        let session = &rows[0]["nativeSessionId"];
        assert!(session.is_string(), "{}", rows[0]);
        assert_eq!(fixture.written(), json!([["running", session], ["failed", session]]));
        // Codex has its session by then, and nothing to do in it yet.
        assert_eq!(turns(&fixture), 0);
    }
}

/// Nobody would hear of a review that begins once the engine is told to end.
#[tokio::test]
async fn a_client_that_is_still_asked_what_it_can_do_gets_nothing_to_do_once_the_engine_ends() {
    for harness in ExecutorHarness::ALL {
        let fixture = Fixture::of(harness).await;
        match harness {
            ExecutorHarness::ClaudeCode => {
                let slowly = answers_late(&format!("{INIT}{RESULT}"));
                fs::write(fixture.home.join("behaviour"), slowly).unwrap();
            }
            ExecutorHarness::Codex => codex_answers_late(&fixture, "success"),
        }
        let reviews = fixture.engine();
        let asking = tokio::spawn({
            let reviews = Arc::clone(&reviews);
            async move { ask(&reviews, &route(harness)).await }
        });
        fixture.has("asked").await;
        let ending = tokio::spawn({
            let reviews = Arc::clone(&reviews);
            async move { reviews.shut_down().await }
        });
        within("the end", async || reviews.runs.is_stopping().then_some(())).await;
        fixture.lets("answer");
        let ended = tokio::time::timeout(PATIENCE, ending).await;
        ended.expect("the engine never ends").unwrap().unwrap();

        let (attempt, refusal) = asking.await.unwrap();
        assert_eq!((attempt.state, refusal), (AttemptState::Failed, None));
        let row = fixture.row(&attempt.attempt_id);
        let reason = "executor-unavailable: launch was cancelled before generation";
        assert_eq!(
            json!([row["state"], row["failureReason"], row["endedAt"], row["pid"]]),
            json!(["failed", reason, NOW, null])
        );
        assert_eq!(reviews.runs.followed(), 0);
        for pid in fixture.noted("processes") {
            is_gone(pid.parse().unwrap()).await;
        }
        assert_eq!(turns(&fixture), 0);
    }
}

/// The store had no room for the end of the review, and has some again.
#[tokio::test]
async fn a_review_whose_end_could_not_be_written_is_lost_with_the_engine() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}{}{RESULT}", until("go")));
    let reviews = fixture.engine();
    let id = begun(&reviews, ExecutorHarness::ClaudeCode).await;
    fixture.is(&id, "running").await;
    fixture.change_rows(
        "CREATE TRIGGER refuse BEFORE UPDATE OF ended_at ON review_attempts WHEN NEW.ended_at IS NOT NULL
         BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
    );
    fixture.said();
    fixture.lets("go");
    assert_eq!(ended(&fixture, &reviews, &id).await["state"], "running");
    // Nothing of what the store says, which may hold what is stored.
    assert_eq!(
        fixture.said(),
        [format!(
            "usage-engine review-attempt=write-failed attempt={id} reason=storage-failure \
             operation=transitionReviewAttempt sqlite=SQLITE_CONSTRAINT"
        )]
    );
    fixture.change_rows("DROP TRIGGER refuse");
    // The store still has it as one that runs, and nothing is started beside it.
    let (attempt, refusal) = start(&reviews).await;
    assert_eq!((attempt.attempt_id, attempt.reused, refusal), (id.clone(), true, None));

    reviews.shut_down().await.unwrap();
    let row = fixture.row(&id);
    let reason = "engine stopped before this attempt had a tracked process; verify in the harness (the target stays \
                  reserved)";
    assert_eq!(
        json!([row["state"], row["failureReason"], row["endedAt"], row["releasedAt"]]),
        json!(["lost", reason, NOW, null])
    );
    assert_eq!(reviews.runs.followed(), 1);
}

/// An engine that ends has not started a client yet, or it stops it.
#[tokio::test]
async fn a_start_that_the_end_of_the_engine_overtakes_leaves_no_client() {
    let fixture = Fixture::new().await;
    fixture.does(&format!("{INIT}stay"));
    let reviews = fixture.engine();
    // The attempt waits for the store while the engine is told to end.
    let held = fixture.holds_the_store(|_| ()).await;
    let asking = asking(&reviews);
    fixture.store_is_wanted_by(1).await;
    let ending = tokio::spawn({
        let reviews = Arc::clone(&reviews);
        async move { reviews.shut_down().await }
    });
    within("the end", async || reviews.runs.is_stopping().then_some(())).await;
    held.ends().await;
    let (attempt, refusal) = asking.await.unwrap();
    ending.await.unwrap().unwrap();
    assert_eq!((attempt.state, refusal), (AttemptState::Failed, None));
    let row = fixture.row(&attempt.attempt_id);
    assert_eq!(
        (&row["state"], &row["failureReason"]),
        (&json!("failed"), &json!("executor-unavailable: Error"))
    );
    assert_eq!(reviews.runs.followed(), 0);
}

mod codex {
    use super::*;

    const HARNESS: ExecutorHarness = ExecutorHarness::Codex;

    async fn fixture(mode: &str) -> Fixture {
        let fixture = Fixture::of(HARNESS).await;
        fs::write(fixture.home.join("mode"), mode).unwrap();
        fixture
    }

    async fn has_its_turn(fixture: &Fixture, id: &str) {
        within("the turn", async || {
            fixture.row(id)["nativeTurnId"].is_string().then_some(())
        })
        .await;
    }

    #[tokio::test]
    async fn two_requests_at_once_start_one_turn_whose_number_is_kept() {
        // The turn goes on until somebody stops it, however late the other request is.
        let fixture = fixture("wait").await;
        let reviews = fixture.engine();
        let candidate = route(HARNESS);
        let (one, other) = tokio::join!(ask(&reviews, &candidate), ask(&reviews, &candidate));
        let is_first = one.1.is_none() && !one.0.reused;
        let ((started, refusal), other) = if is_first { (one, other) } else { (other, one) };
        assert_eq!((started.reused, refusal), (false, None));
        let id = &started.attempt_id;
        match other {
            (same, None) => assert_eq!((&same.attempt_id, same.reused), (id, true)),
            // The turn began between two looks of this one at the store. Then it is told who holds the place.
            (_, Some(refusal)) => assert!(
                refusal.reason == AttemptRefusal::TargetReserved && refusal.message.contains(id),
                "{refusal:?}"
            ),
        }
        has_its_turn(&fixture, id).await;
        assert_eq!(stop(&reviews, id).await, AttemptStop::Requested);
        let row = ended(&fixture, &reviews, id).await;
        assert_eq!((reviews.runs.followed(), turns(&fixture)), (1, 1));
        assert_eq!(
            json!([
                row["state"],
                row["executorHarness"],
                row["nativeSessionId"],
                row["nativeTurnId"]
            ]),
            json!(["failed", "codex", "native-thread", "native-turn"])
        );
        assert_eq!(
            json!([
                row["guarantee"]["model"],
                row["guarantee"]["effort"],
                row["stopConfirmedAt"]
            ]),
            json!(["fixture-model", "high", NOW])
        );
    }

    /// Nothing in the arguments of Codex says which review it does, so that no process is found proves nothing.
    #[tokio::test]
    async fn a_review_that_was_lost_keeps_its_place_until_a_person_says_that_it_has_ended() {
        let fixture = fixture("lost").await;
        let reviews = fixture.engine();
        let id = begun(&reviews, HARNESS).await;
        let row = ended(&fixture, &reviews, &id).await;
        assert_eq!(
            json!([row["state"], row["releasedAt"], row["resultExcerpt"]]),
            json!(["lost", null, "partial"])
        );
        for engine in [&reviews, &fixture.engine()] {
            engine.recover().await.unwrap();
            let (reason, message) = refused(&fixture, engine, &route(HARNESS)).await;
            assert_eq!(reason, AttemptRefusal::AttemptUnresolved);
            assert!(
                message.contains("no independently verifiable process marker is available for this harness"),
                "{message}"
            );
            assert_eq!(stop(engine, &id).await, AttemptStop::NotOwned);
        }
        assert_eq!(turns(&fixture), 1);

        let released = release_of(&id, "released", Some("operator-declared-ended"), &[], Some(NOW));
        assert_eq!(release(&reviews, &id).await, released);
        let row = fixture.row(&id);
        assert_eq!(
            json!([row["state"], row["releaseEvidence"], row["releasedAt"]]),
            json!(["lost", "operator-declared-ended", NOW])
        );
        fs::write(fixture.home.join("mode"), "success").unwrap();
        let next = begun(&reviews, HARNESS).await;
        let row = ended(&fixture, &reviews, &next).await;
        assert_eq!(
            json!([row["state"], row["resultExcerpt"], row["stopConfirmedAt"]]),
            json!(["finished", "fixture result", null])
        );
    }

    /// Codex hears of a stop once that is written, and so of none that the store refuses.
    #[tokio::test]
    async fn a_stop_is_written_before_codex_hears_of_it_and_what_was_said_is_kept() {
        let fixture = fixture("wait").await;
        let reviews = fixture.engine();
        let id = begun(&reviews, HARNESS).await;
        has_its_turn(&fixture, &id).await;
        fixture.change_rows(
            "CREATE TRIGGER refuse BEFORE UPDATE OF stop_requested_at ON review_attempts WHEN NEW.stop_requested_at IS NOT NULL
             BEGIN SELECT RAISE(ABORT, 'a fixture refuses'); END",
        );
        let failed = reviews.stop(&id).await;
        assert!(matches!(failed, Err(CommandFailure::NotStored(_))), "{failed:?}");
        assert!(!reviews.runs.is_told_to_stop(&id));
        fixture.change_rows("DROP TRIGGER refuse");
        assert_eq!(stop(&reviews, &id).await, AttemptStop::Requested);
        let row = ended(&fixture, &reviews, &id).await;
        assert_eq!(
            json!([
                row["state"],
                row["stopRequestedAt"],
                row["stopConfirmedAt"],
                row["resultExcerpt"]
            ]),
            json!(["failed", NOW, NOW, "partial"])
        );
    }

    /// It would be started with whoever is signed in.
    #[tokio::test]
    async fn another_account_than_the_pinned_one_is_refused_by_the_process_that_would_review() {
        let fixture = fixture("identity").await;
        let reviews = fixture.engine();
        let (attempt, refusal) = ask(&reviews, &route(HARNESS)).await;
        assert_eq!((attempt.state, refusal), (AttemptState::Failed, None));
        let reason = fixture.row(&attempt.attempt_id)["failureReason"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(reason.starts_with("identity-changed"), "{reason}");
        assert_eq!(turns(&fixture), 0);
    }

    #[tokio::test]
    async fn an_account_or_a_model_that_nobody_named_is_not_guessed() {
        for missing in ["accountFingerprint", "model"] {
            let fixture = fixture("success").await;
            fixture.change_settings(|settings| {
                let executor = settings["routing"]["executors"][0].as_object_mut().unwrap();
                executor.shift_remove(missing);
            });
            let (reason, message) = refused(&fixture, &fixture.engine(), &route(HARNESS)).await;
            assert_eq!(reason, AttemptRefusal::ExecutorUnavailable);
            assert_eq!(
                message,
                "Codex needs a confirmed account fingerprint and an explicit model before launch"
            );
            assert_eq!(turns(&fixture), 0);
        }
    }
}

/// The rules would find no route on it, and would not say why.
#[tokio::test]
async fn a_machine_whose_name_the_rules_do_not_take_reviews_nothing() {
    let fixture = Fixture::new().await;
    for (name, is_taken) in [("  ", false), (&*"m".repeat(513), false), ("another-machine", true)] {
        let mut reviews = fixture.unshared();
        let host = own(&mut reviews.host);
        let mut machine = host.machine.current();
        name.clone_into(&mut machine.id);
        host.machine = OwnMachine::new(machine);
        let answer = Arc::new(reviews)
            .start(&route(ExecutorHarness::ClaudeCode), &session())
            .await;
        if is_taken {
            // Nothing is declared for it.
            let Ok(Output::ReviewAttempt { refusal, .. }) = answer else {
                panic!("{answer:?}");
            };
            assert_eq!(refusal.unwrap().reason, AttemptRefusal::NoDeclaration);
        } else {
            assert_eq!(answer, Err(CommandFailure::NotAnswered));
            assert_eq!(fixture.rows(), Vec::<Value>::new());
        }
    }
}

/// So the time of a test is the one that its rows have.
#[test]
fn the_time_of_the_tests_is_written_as_the_store_writes_it() {
    let now: Timestamp = NOW.parse().unwrap();
    assert_eq!(Instant::from(now).to_string(), NOW);
}
