use rustix::{
    io::Errno,
    process::{Pid, WaitId, WaitIdOptions, test_kill_process, waitid},
};
use serde_json::json;
use std::{
    fs,
    os::unix::fs::symlink,
    path::Path,
    pin::pin,
    sync::{
        Arc, LazyLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};
use tempfile::TempDir;
use tokio::{
    sync::{Mutex, Notify},
    task::yield_now,
    time::{sleep, timeout},
};

use super::*;

static GOLDEN: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../tests/golden/reviews.json")).unwrap());
const CLIENTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/clients");
const MARKER: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/// Far longer than a busy machine needs for anything that is waited for here.
const PATIENCE: Duration = Duration::from_secs(60);
/// The limits of a launch, unless one of them is the subject of the test: none of them ends it.
const LONG: Duration = Duration::from_secs(600);
/// For a limit that ends the launch the same way whatever the client did until then.
const SHORT: Duration = Duration::from_millis(250);

#[derive(Default, Clone)]
struct Observer {
    init: Arc<Notify>,
    turn: Arc<Notify>,
    heartbeat: Arc<Notify>,
    /// The init is not recorded before somebody opens it.
    door: Option<Arc<Notify>>,
    reject_init: bool,
    reject_turn: bool,
    block_turn: bool,
    block_heartbeat: bool,
    refuses_beats: Arc<AtomicBool>,
    beats: Arc<AtomicUsize>,
}
impl Events for Observer {
    async fn record(&self, event: Event) -> bool {
        match event {
            Event::Init(_) => {
                self.init.notify_one();
                if let Some(door) = &self.door {
                    door.notified().await;
                }
                !self.reject_init
            }
            Event::Turn(_) => {
                self.turn.notify_one();
                if self.block_turn {
                    std::future::pending::<()>().await;
                }
                !self.reject_turn
            }
            Event::Heartbeat => {
                self.beats.fetch_add(1, Ordering::Relaxed);
                self.heartbeat.notify_one();
                if self.block_heartbeat {
                    std::future::pending::<()>().await;
                }
                !self.refuses_beats.load(Ordering::Relaxed)
            }
        }
    }
}

/// Fails the test when this takes longer than anybody waits. The clock of Tokio may leap, so the real one is asked.
async fn within<Done>(work: impl Future<Output = Done>) -> Done {
    let (began, mut work) = (std::time::Instant::now(), pin!(work));
    loop {
        if let Ok(done) = timeout(Duration::from_secs(1), &mut work).await {
            return done;
        }
        assert!(began.elapsed() < PATIENCE, "it takes too long");
    }
}

/// Lets the clock of Tokio leap, for whoever waits for a limit.
async fn pass(time: Duration) {
    tokio::time::pause();
    tokio::time::advance(time).await;
    tokio::time::resume();
}

/// Lets the launch take in what its client wrote until now.
async fn settle() {
    for _ in 0..8 {
        yield_now().await;
    }
}

/// What there is in a file, once there is something.
async fn written(file: &Path) -> String {
    within(async {
        loop {
            match fs::read_to_string(file) {
                Ok(text) if !text.is_empty() => return text,
                _ => sleep(Duration::from_millis(5)).await,
            }
        }
    })
    .await
}

/// Returns once this client ended. Its launch may not know that yet, but it can.
async fn dead(pid: u32) {
    let pid = Pid::from_raw(i32::try_from(pid).unwrap()).unwrap();
    let options = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
    within(async {
        while matches!(waitid(WaitId::Pid(pid), options), Ok(None) | Err(Errno::INTR)) {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    settle().await;
}

/// Returns once there is no such process any more.
async fn gone(pid: u32) {
    let pid = Pid::from_raw(i32::try_from(pid).unwrap()).unwrap();
    within(async {
        while test_kill_process(pid) != Err(Errno::SRCH) {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
}

/// Makes a program that does this. What starts is a link to a file that no test writes: a program that was just written
/// may not start, as long as any other child has a copy of the open file.
fn script(program: &Path, text: &str) {
    let mut beside = program.as_os_str().to_owned();
    beside.push(".sh");
    fs::write(beside, text).unwrap();
    if !program.exists() {
        symlink(format!("{CLIENTS}/scripted"), program).unwrap();
    }
}

/// Where the own path of the tests leads: some systems have nothing in `/usr/bin`. The recorded answers only say `$PATH`.
fn tools() -> String {
    let path = std::env::var_os("PATH").unwrap();
    let absolute = std::env::split_paths(&path).filter(|directory| directory.is_absolute());
    std::env::join_paths(absolute).unwrap().into_string().unwrap()
}

/// A path that leads here first.
fn before_tools(directory: &Path) -> String {
    format!("{}:{}", directory.display(), tools())
}

/// What a program named `git` that comes first on the path ends with: the installed one does the work.
const AS_GIT: &str = "PATH=${PATH#*:}\nexec git \"$@\"\n";

struct Fixture {
    _dir: TempDir,
    home: PathBuf,
    spec: Spec,
    env: Environment,
    observer: Observer,
    stop: CancellationToken,
    clock: Clock,
    managed_settings: Vec<PathBuf>,
}

impl Fixture {
    fn new(mode: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let checkout = home.join("repo");
        for (name, data) in GOLDEN["files"].as_object().unwrap() {
            let path = checkout.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, hex::decode(data.as_str().unwrap()).unwrap()).unwrap();
        }
        let client = home.join("client");
        symlink(format!("{CLIENTS}/reviewer"), &client).unwrap();
        fs::write(home.join("mode"), mode).unwrap();
        let env = Environment::default()
            .with("HOME", &home)
            .with("PATH", tools())
            .with("LANG", "C")
            .with("LC_ALL", "C")
            .with("TZ", "UTC")
            .with("XDG_CONFIG_HOME", home.join("xdg"))
            .with("CLAUDE_CONFIG_DIR", home.join("claude"))
            .with("CODEX_HOME", home.join("codex"))
            .with("AI_USAGE_CLAUDE_EXECUTABLE", &client)
            .with("AI_USAGE_CODEX_EXECUTABLE", &client)
            .with("LEAKED_SECRET", "synthetic")
            .with("ANTHROPIC_API_KEY", "synthetic")
            .with("OPENAI_API_KEY", "synthetic")
            .with("CODEX_API_KEY", "synthetic")
            .with("GIT_DIR", "wrong")
            .with("NODE_OPTIONS", "wrong");
        let limits = Limits {
            timeout: LONG,
            heartbeat: Duration::from_millis(40),
            request: LONG,
            stop_grace: LONG,
            ..Limits::default()
        };
        let spec = Spec {
            checkout,
            session_title: Some("Fixture title".into()),
            launch_session_id: MARKER.into(),
            model: Some("fixture-model".into()),
            effort: Some("high".into()),
            limits,
            revision: None,
        };
        Self {
            _dir: dir,
            home,
            spec,
            env,
            observer: Observer::default(),
            stop: CancellationToken::new(),
            clock: Clock::frozen(jiff::Timestamp::UNIX_EPOCH),
            managed_settings: Vec::new(),
        }
    }
    async fn start(&self, codex: bool) -> Result<Launch, LaunchError> {
        self.start_with(codex, self.observer.clone()).await
    }
    async fn start_with(&self, codex: bool, events: impl Events) -> Result<Launch, LaunchError> {
        let harness = if codex {
            Harness::Codex {
                account_fingerprint: GOLDEN["pin"].as_str().unwrap(),
                clock: &self.clock,
            }
        } else {
            Harness::Claude {
                managed_settings_paths: Some(&self.managed_settings),
            }
        };
        within(launch(&self.spec, harness, &self.env, events, &self.stop)).await
    }
    async fn during_start<T>(&self, work: impl Future<Output = T>) -> (Result<Launch, LaunchError>, T) {
        within(async { tokio::join!(Box::pin(self.start(true)), work) }).await
    }
    async fn run(&self, codex: bool) -> Outcome {
        finish(self.start(codex).await.unwrap()).await
    }
    /// Shuts the door in front of whoever records the init, and gives what opens it.
    fn door(&mut self) -> Arc<Notify> {
        Arc::clone(self.observer.door.insert(Arc::default()))
    }
    /// Lets the client go on, where its mode waits for this.
    fn go(&self) {
        fs::write(self.home.join("go"), "").unwrap();
    }
    fn drain(&self) -> common::Process {
        let mut command = common::command(&self.env, false).unwrap();
        command.program = self.home.join("drain");
        symlink(format!("{CLIENTS}/drain"), &command.program).unwrap();
        common::Process::start(&command).unwrap()
    }
    /// The number of a process that the client wrote down.
    async fn pid(&self, name: &str) -> u32 {
        written(&self.home.join(name)).await.parse().unwrap()
    }
    fn trace(&self) -> Value {
        let trace = fs::read_to_string(self.home.join("trace"))
            .unwrap_or_default()
            .replace(self.home.to_str().unwrap(), "$HOME");
        Value::Array(trace.lines().map(|line| serde_json::from_str(line).unwrap()).collect())
    }
    /// How often the client was asked for this.
    fn asked(&self, method: &str) -> usize {
        let trace = self.trace();
        trace
            .as_array()
            .unwrap()
            .iter()
            .filter(|line| line["method"] == method)
            .count()
    }
    fn repo(&self) -> &Path {
        &self.spec.checkout
    }
    async fn prepare(&self) -> Result<Prepared, ScopeError> {
        prepare_scope(
            self.repo(),
            &self.env,
            self.spec.revision.as_ref(),
            self.spec.limits.patch,
        )
        .await
    }
}

async fn finish(launch: Launch) -> Outcome {
    let pid = launch.pid;
    let result = within(launch.outcome()).await.unwrap();
    gone(pid).await;
    result
}

fn client(codex: bool) -> &'static str {
    if codex { "codex" } else { "claude" }
}

async fn compare(codex: bool) {
    let fixture = Fixture::new("success");
    let expected = &GOLDEN[client(codex)];
    let launch = fixture.start(codex).await.unwrap();
    assert!(launch.guarantee == expected["guarantee"]);
    assert!(json!(launch.scope) == expected["scope"]);
    let mut outcome = json!(finish(launch).await);
    if codex {
        outcome["durationMs"] = Value::Null;
    }
    assert!(outcome == expected["outcome"]);
    // Never print a transcript, even if a future regression adds a secret.
    let read = |name| {
        fs::read_to_string(fixture.home.join(name))
            .unwrap()
            .replace(fixture.home.to_str().unwrap(), "$HOME")
            .replace(&format!("PATH={}", tools()), "PATH=$PATH")
    };
    for name in ["args", "environment"] {
        assert!(
            json!(read(name).lines().collect::<Vec<_>>()) == expected[name],
            "{name}"
        );
    }
    assert!(read("directory").trim_end() == expected["directory"]);
    if codex {
        assert!(fixture.trace() == expected["trace"]);
    } else {
        assert!(read("input") == expected["input"]);
    }
}

#[tokio::test]
async fn claude_matches_the_typescript_launch() {
    compare(false).await;
}
#[tokio::test]
async fn codex_matches_the_typescript_launch_and_refuses_every_request() {
    compare(true).await;
}

/// Each one is tried with a client that says something else than it should before the review starts.
/// No option of Claude Code leaves them out, so a review does not promise that there are none.
#[tokio::test]
async fn a_review_says_whether_somebody_manages_the_settings_of_claude_code() {
    let mut f = Fixture::new("success");
    f.managed_settings = ["managed-settings.json", "managed-settings.d"]
        .map(|name| f.home.join(name))
        .into();
    let guarantee = async |f: &Fixture| {
        let launch = f.start(false).await.unwrap();
        let told = launch.guarantee["managedSettings"].clone();
        finish(launch).await;
        told
    };
    assert_eq!(guarantee(&f).await, "absent");
    fs::write(&f.managed_settings[0], "{}\n").unwrap();
    assert_eq!(guarantee(&f).await, "present");
    fs::remove_file(&f.managed_settings[0]).unwrap();
    fs::create_dir(&f.managed_settings[1]).unwrap();
    assert_eq!(guarantee(&f).await, "present");
}

async fn compare_refusals(codex: bool) {
    let refusals = GOLDEN["failures"][client(codex)].as_object().unwrap();
    assert_eq!(refusals.len(), if codex { 24 } else { 3 });
    for (mode, reason) in refusals {
        let fixture = Fixture::new(mode);
        let error = fixture.start(codex).await.err().unwrap();
        assert_eq!(error.failure_reason(), *reason, "{mode}");
        let is_early = !codex || matches!(mode.as_str(), "config-race" | "killed" | "version");
        assert_eq!(fixture.home.join("leader").exists(), !is_early, "{mode}");
        assert_eq!(fixture.asked("turn/start"), 0, "{mode}");
    }
}

#[tokio::test]
async fn an_unqualified_claude_reviews_nothing() {
    compare_refusals(false).await;
}

#[tokio::test]
async fn an_unqualified_codex_reviews_nothing() {
    compare_refusals(true).await;
}

#[tokio::test]
async fn project_config_even_a_broken_link_precedes_the_probe() {
    let fixture = Fixture::new("success");
    fs::create_dir(fixture.repo().join(".codex")).unwrap();
    symlink("missing", fixture.repo().join(".codex/config.toml")).unwrap();
    fs::remove_file(fixture.home.join("client")).unwrap();
    assert!(matches!(
        fixture.start(true).await,
        Err(LaunchError::ProjectConfigPresent)
    ));
}

#[tokio::test]
async fn relative_executables_and_invalid_session_ids_are_refused() {
    let mut f = Fixture::new("success");
    f.env = f
        .env
        .with("AI_USAGE_CODEX_EXECUTABLE", "./client")
        .with("AI_USAGE_CLAUDE_EXECUTABLE", "bin/client");
    assert!(matches!(f.start(true).await, Err(LaunchError::AppServer)));
    assert!(matches!(f.start(false).await, Err(LaunchError::ExecutableInvalid(_))));
    let mut f = Fixture::new("success");
    f.spec.launch_session_id = MARKER.to_uppercase();
    assert!(matches!(f.start(false).await, Err(LaunchError::InvalidSession)));
}

fn compare_end(codex: bool, mode: &str, outcome: &Outcome) {
    let actual = json!({
        "exitCode": outcome.exit_code,
        "failureReason": outcome.failure_reason,
        "kind": outcome.kind,
        "resultKind": outcome.result_kind,
    });
    assert_eq!(actual, GOLDEN["outcomes"][client(codex)][mode], "{mode}");
}

#[tokio::test]
async fn error_subtypes_and_server_errors_cannot_echo_private_text() {
    for (codex, mode) in [(false, "error"), (true, "fail")] {
        let outcome = Fixture::new(mode).run(codex).await;
        compare_end(codex, mode, &outcome);
        assert!(outcome.result_excerpt.is_some());
    }
}

#[tokio::test]
async fn result_is_bounded_even_without_a_trailing_newline() {
    let outcome = Fixture::new("long").run(false).await;
    let text = outcome.result_excerpt.unwrap();
    assert_eq!(text.len(), 4000);
    assert!(text.ends_with("\n[truncated]"));
}

#[tokio::test]
async fn silence_closed_output_and_a_dead_client_settle() {
    for mode in ["hang", "closed"] {
        let mut f = Fixture::new(mode);
        (f.spec.limits.timeout, f.spec.limits.stop_grace) = (SHORT, SHORT);
        let outcome = f.run(false).await;
        assert_eq!(outcome.result_kind, ResultKind::Timeout);
        assert_eq!(
            outcome.failure_reason.as_deref(),
            Some("timed out after 0 s; the process was terminated")
        );
    }
    compare_end(false, "dead", &Fixture::new("dead").run(false).await);
}

#[tokio::test]
async fn codex_lost_contact_cannot_confirm_interruption() {
    for mode in ["hang", "dead", "lost"] {
        let mut f = Fixture::new(mode);
        if mode == "hang" {
            (f.spec.limits.timeout, f.spec.limits.stop_grace) = (SHORT, SHORT);
        }
        let outcome = f.run(true).await;
        assert_eq!(outcome.kind, Kind::Lost);
        match mode {
            "hang" => assert_eq!(outcome.failure_reason.as_deref(), Some(UNCONFIRMED)),
            _ => compare_end(true, mode, &outcome),
        }
        assert!(!outcome.codex.unwrap().stop_confirmed);
        assert_eq!(outcome.result_excerpt.is_some(), mode == "lost");
    }
}

/// The client is dead by then, so the end of its output and the refusal of what it is sent are both there to be noticed.
/// Which one is looked at first must not be chance, so several clients are asked.
#[tokio::test]
async fn a_codex_that_ended_before_the_turn_starts_is_a_lost_contact() {
    for _ in 0..8 {
        let mut f = Fixture::new("gone");
        let door = f.door();
        let open = async {
            f.observer.init.notified().await;
            dead(f.pid("leader").await).await;
            door.notify_one();
        };
        let (launch, ()) = f.during_start(open).await;
        compare_end(true, "gone", &finish(launch.unwrap()).await);
    }
}

#[tokio::test]
async fn endless_output_including_one_long_line_is_bounded() {
    for mode in ["overflow", "line"] {
        for codex in [false, true] {
            let mut f = Fixture::new(mode);
            f.spec.limits.output_bytes = 32 * 1024;
            compare_end(codex, mode, &f.run(codex).await);
        }
    }
}

#[tokio::test]
async fn inherited_output_cannot_leave_a_grandchild_running() {
    for codex in [false, true] {
        let f = Fixture::new("descendant");
        assert_eq!(f.run(codex).await.kind, Kind::Finished);
        gone(f.pid("pid").await).await;
    }
}

#[tokio::test]
async fn cancellation_during_startup_reaps_the_server() {
    let f = Fixture::new("startup");
    let cancel = async {
        let pid = f.pid("leader").await;
        f.stop.cancel();
        pid
    };
    let (result, pid) = f.during_start(cancel).await;
    assert!(matches!(result, Err(LaunchError::Cancelled)));
    gone(pid).await;
    assert_eq!(f.asked("turn/start"), 0);
}

#[tokio::test]
async fn repeated_termination_before_and_after_the_ack_sends_one_interrupt() {
    for mode in ["early", "wait", "unconfirmed", "stop-lost"] {
        let f = Fixture::new(mode);
        let launch = f.start(true).await.unwrap();
        if mode != "early" {
            within(f.observer.turn.notified()).await;
        }
        launch.terminate();
        launch.terminate();
        settle().await;
        match mode {
            // The stop was heard, and the client names its turn only now.
            "early" => f.go(),
            "unconfirmed" => {
                within(async {
                    while f.asked("turn/interrupt") == 0 {
                        sleep(Duration::from_millis(5)).await;
                    }
                    // The beats go on while a stop waits, also when they are refused. The first two may be from before it.
                    for is_refused in [false, true] {
                        f.observer.refuses_beats.store(is_refused, Ordering::Relaxed);
                        for _ in 0..3 {
                            f.observer.heartbeat.notified().await;
                        }
                    }
                })
                .await;
                settle().await;
                pass(LONG).await;
            }
            _ => {}
        }
        let outcome = finish(launch).await;
        assert!(outcome.result_excerpt.as_deref() == Some("partial"), "{mode}");
        match mode {
            "stop-lost" => compare_end(true, mode, &outcome),
            "unconfirmed" => assert_eq!(outcome.failure_reason.as_deref(), Some(UNCONFIRMED)),
            _ => assert_eq!(outcome.failure_reason.as_deref(), Some(INTERRUPTED)),
        }
        let confirmed = matches!(mode, "early" | "wait");
        assert_eq!(outcome.codex.unwrap().stop_confirmed, confirmed, "{mode}");
        assert_eq!(
            outcome.kind,
            if confirmed { Kind::Failed } else { Kind::Lost },
            "{mode}"
        );
        assert_eq!(f.asked("turn/interrupt"), 1, "{mode}");
    }
}
const INTERRUPTED: &str = "Codex confirmed this turn interrupted; descendant termination is not asserted";

#[tokio::test]
async fn claude_shutdown_preserves_init_and_first_stop_reason() {
    let mut f = Fixture::new("hang");
    f.spec.limits.stop_grace = LONG * 2;
    let launch = f.start(false).await.unwrap();
    within(f.observer.init.notified()).await;
    written(&f.home.join("ready")).await;
    launch.terminate();
    settle().await;
    pass(LONG).await;
    settle().await;
    pass(LONG * 2).await;
    let outcome = finish(launch).await;
    assert!(outcome.native_session_id.is_some());
    assert!(outcome.failure_reason.as_deref() == Some("terminated by the engine"));
}

#[tokio::test]
async fn deadline_tool_use_reroute_or_credit_change_interrupts_the_turn() {
    for mode in ["wait", "tool", "reroute", "quota"] {
        let mut f = Fixture::new(mode);
        if mode == "wait" {
            f.spec.limits.timeout = SHORT;
        }
        let outcome = f.run(true).await;
        if mode == "wait" {
            assert_eq!(outcome.result_kind, ResultKind::Timeout);
            assert_eq!(outcome.failure_reason.as_deref(), Some(INTERRUPTED));
        } else {
            compare_end(true, mode, &outcome);
        }
        assert!(outcome.codex.unwrap().stop_confirmed);
        assert!(outcome.result_excerpt.is_some());
    }
}

/// The client says nothing for as long as its turn takes, and the engine is told all the same that it lives.
#[tokio::test]
async fn a_silent_turn_goes_on_beating_until_a_beat_is_refused() {
    let f = Fixture::new("wait");
    let launch = f.start(true).await.unwrap();
    within(f.observer.turn.notified()).await;
    for _ in 0..8 {
        within(f.observer.heartbeat.notified()).await;
    }
    f.observer.refuses_beats.store(true, Ordering::Relaxed);
    let outcome = finish(launch).await;
    assert_eq!(outcome.failure_reason.as_deref(), Some(INTERRUPTED));
    assert!(outcome.codex.unwrap().stop_confirmed);
}

/// A machine that was busy for long says once that the review lives, as a timer of JavaScript does.
#[tokio::test]
async fn beats_that_were_missed_are_not_made_up_for() {
    let mut f = Fixture::new("wait");
    f.spec.limits.heartbeat = LONG / 10;
    let launch = f.start(true).await.unwrap();
    within(f.observer.turn.notified()).await;
    pass(LONG / 2).await;
    within(f.observer.heartbeat.notified()).await;
    settle().await;
    assert_eq!(f.observer.beats.load(Ordering::Relaxed), 1);
    launch.terminate();
    assert!(finish(launch).await.codex.unwrap().stop_confirmed);
}

#[tokio::test]
async fn a_beat_that_never_returns_does_not_hold_a_stop() {
    let mut f = Fixture::new("unconfirmed");
    f.observer.block_heartbeat = true;
    let launch = f.start(true).await.unwrap();
    within(f.observer.heartbeat.notified()).await;
    launch.terminate();
    within(async {
        while f.asked("turn/interrupt") == 0 {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    settle().await;
    pass(LONG).await;
    assert_eq!(finish(launch).await.failure_reason.as_deref(), Some(UNCONFIRMED));
}

#[tokio::test]
async fn late_stop_cannot_relabel_a_result() {
    for codex in [false, true] {
        let f = Fixture::new("success");
        let launch = f.start(codex).await.unwrap();
        gone(launch.pid).await;
        launch.terminate();
        assert_eq!(finish(launch).await.kind, Kind::Finished);
    }
}

#[tokio::test]
async fn canonical_admission_includes_subdirectories_and_linked_worktrees_but_not_bare_repositories() {
    let f = Fixture::new("success");
    let link = f.home.join("link");
    fs::create_dir(f.repo().join("pkg")).unwrap();
    symlink(f.repo().join("pkg"), &link).unwrap();
    let targets = [link.clone(), f.repo().to_owned()];
    let checkout = resolve_checkout(&link, &targets, &f.env).await.unwrap();
    assert_eq!(checkout.path, f.repo());
    assert_eq!(checkout.admitted_by.as_deref(), Some(f.repo()));
    assert!(
        resolve_checkout(&link, &targets[..1], &f.env)
            .await
            .unwrap()
            .admitted_by
            .is_none()
    );
    let refusal = async |path: &Path| {
        resolve_checkout(path, &targets, &f.env)
            .await
            .err()
            .unwrap()
            .to_string()
    };
    assert_eq!(
        refusal(Path::new("repo")).await,
        GOLDEN["checkouts"]["relative"]["message"]
    );
    let linked = f.home.join("linked");
    let admin = f.repo().join(".git/worktrees/linked");
    fs::create_dir(&linked).unwrap();
    fs::create_dir_all(&admin).unwrap();
    fs::write(linked.join(".git"), format!("gitdir: {}\n", admin.display())).unwrap();
    fs::write(admin.join("commondir"), "../..\n").unwrap();
    fs::write(admin.join("HEAD"), format!("{}\n", GOLDEN["base"].as_str().unwrap())).unwrap();
    fs::write(admin.join("gitdir"), format!("{}/.git\n", linked.display())).unwrap();
    let checkout = resolve_checkout(&linked, &targets, &f.env).await.unwrap();
    assert_eq!(checkout.path, linked);
    assert!(checkout.admitted_by.is_none());
    let bare = f.home.join("bare");
    fs::rename(f.repo().join(".git"), &bare).unwrap();
    fs::write(bare.join("config"), "[core]\nbare = true\n").unwrap();
    assert_eq!(refusal(&bare).await, GOLDEN["checkouts"]["bare"]["message"]);
}

#[tokio::test]
async fn what_the_remotes_say_matches_typescript() {
    let f = Fixture::new("success");
    let config = f.repo().join(".git/config");
    let mut text = fs::read_to_string(&config).unwrap();
    for with in GOLDEN["remotes"].as_array().unwrap() {
        let added = with["config"].as_str().unwrap();
        text.push_str(added);
        fs::write(&config, &text).unwrap();
        let facts = checkout_facts(f.repo(), &[("example", "user")], &f.env).await;
        assert_eq!(json!(facts), with["facts"], "with {added}");
    }
}

#[tokio::test]
async fn revisions_are_frozen_and_refused_as_in_typescript() {
    let f = Fixture::new("success");
    for frozen in GOLDEN["frozen"].as_array().unwrap() {
        let (scope, expected) = (&frozen["scope"], &frozen["answer"]);
        let name = |key: &str| scope[key].as_str().unwrap();
        let revision = if scope["kind"] == "commit" {
            Revision::Commit(name("commit"))
        } else {
            Revision::Range {
                base: name("base"),
                head: name("head"),
            }
        };
        let actual = match freeze(f.repo(), revision, &f.env).await {
            Ok(revision) => json!(revision),
            Err(error) => json!({"failure": "scope-unavailable", "message": error.to_string()}),
        };
        assert_eq!(actual, *expected, "{scope}");
    }
}

#[tokio::test]
async fn frozen_history_survives_a_branch_move_before_launch() {
    let mut f = Fixture::new("success");
    let head = async |revision| freeze(f.repo(), revision, &f.env).await.unwrap();
    let root = head(Revision::Commit("HEAD~1")).await;
    let range = Revision::Range {
        base: "HEAD~1",
        head: "main",
    };
    let range = head(range).await;
    let main = head(Revision::Commit("main")).await;
    let prepared = prepare_scope(f.repo(), &f.env, Some(&range), PatchLimits::default())
        .await
        .unwrap();
    assert_eq!(prepared.scope.base, Base::RangeBase);
    f.spec.revision = Some(main);
    fs::write(f.repo().join(".git/refs/heads/main"), format!("{}\n", root.head_sha)).unwrap();
    let launch = f.start(false).await.unwrap();
    assert_eq!(launch.scope.head_sha, range.head_sha);
    assert_eq!(finish(launch).await.kind, Kind::Finished);
    f.spec.revision = None;
    assert_eq!(f.prepare().await.unwrap().scope.base, Base::EmptyTree);
}

#[tokio::test]
async fn moving_head_during_preparation_fails() {
    let mut f = Fixture::new("success");
    script(
        &f.home.join("git"),
        &format!(
            r#"for arg in "$@"; do
 if [ "$arg" = status ]; then printf '%s\n' '{}' > .git/refs/heads/main; fi
done
{AS_GIT}"#,
            GOLDEN["base"].as_str().unwrap()
        ),
    );
    f.env = f.env.with("PATH", before_tools(&f.home));
    assert_eq!(
        f.prepare().await.err().unwrap().to_string(),
        format!(
            "HEAD moved from {} to {} while the review was prepared; start the review again",
            GOLDEN["head"].as_str().unwrap(),
            GOLDEN["base"].as_str().unwrap()
        )
    );
}

/// The same options and variables as the TypeScript application, and no other ones.
#[tokio::test]
async fn git_is_given_what_the_typescript_application_gives_it() {
    let mut f = Fixture::new("success");
    script(
        &f.home.join("git"),
        &format!(
            r#"PATH=${{PATH#*:}}
printf '%s\n' "$*" >> "$HOME/calls"
env | grep ^GIT_ | sort >> "$HOME/variables"
{}"#,
            AS_GIT.lines().last().unwrap()
        ),
    );
    f.env = f.env.with("PATH", before_tools(&f.home));
    f.prepare().await.unwrap();
    let options = "--no-pager --no-optional-locks -c core.quotePath=false -c core.fsmonitor=false -c color.ui=never \
                   -c maintenance.auto=false -c gc.auto=0";
    let [head, base] = ["head", "base"].map(|name| GOLDEN[name].as_str().unwrap());
    let calls = [
        "rev-parse --verify --quiet --end-of-options HEAD^{commit}".to_owned(),
        "rev-parse --show-prefix".to_owned(),
        format!("cat-file commit {head}"),
        format!(
            "diff-tree -r -p -M --no-commit-id --no-ext-diff --no-textconv --no-color --no-relative \
             --submodule=short --unified=3 --src-prefix=a/ --dst-prefix=b/ --end-of-options {base} {head}"
        ),
        "status --porcelain=v1 -z --untracked-files=no --ignore-submodules=dirty".to_owned(),
        "rev-parse --verify --quiet --end-of-options HEAD^{commit}".to_owned(),
    ]
    .map(|call| format!("{options} {call}\n"));
    assert_eq!(fs::read_to_string(f.home.join("calls")).unwrap(), calls.concat());
    assert_eq!(
        fs::read_to_string(f.home.join("variables")).unwrap(),
        "GIT_NO_LAZY_FETCH=1\nGIT_OPTIONAL_LOCKS=0\nGIT_TERMINAL_PROMPT=0\n".repeat(calls.len())
    );
}

#[tokio::test]
async fn newline_in_a_filename_is_counted_but_not_listed_and_the_patch_is_a_line_prefix() {
    let mut f = Fixture::new("success");
    f.spec.limits.patch.prompt_lines = 2;
    let prepared = f.prepare().await.unwrap();
    assert_eq!(prepared.scope.file_count, 2);
    assert_eq!(prepared.scope.files.len(), 1);
    assert_eq!(prepared.scope.files[0].coverage, "partial");
    assert!(prepared.patch.ends_with('\n'));
    assert_eq!(prepared.patch.lines().count(), 2);
    assert_eq!(prepared.patch.len(), prepared.scope.included_bytes);
    f.spec.limits.patch.read_bytes = 12;
    assert_eq!(
        f.start(false).await.err().unwrap().failure_reason(),
        format!(
            "scope-unavailable: the patch of commit {} exceeds 12 bytes; review a smaller commit",
            GOLDEN["head"].as_str().unwrap()
        )
    );
    assert!(!f.home.join("trace").exists());
}

#[tokio::test]
async fn diff_drivers_and_monitors_do_not_run_even_on_dirty_status() {
    let f = Fixture::new("success");
    let trap = f.home.join("trap");
    script(&trap, "touch \"$HOME/invoked\"\nexit 1\n");
    let config = f.repo().join(".git/config");
    let text = fs::read_to_string(&config).unwrap();
    fs::write(
        config,
        format!(
            r#"{text}
[core]
 pager = {0}
 fsmonitor = {0}
[diff]
 external = {0}
[diff "local"]
 command = {0}
 textconv = {0}
"#,
            trap.display()
        ),
    )
    .unwrap();
    fs::write(f.repo().join(".gitattributes"), "*.txt diff=local\n").unwrap();
    fs::write(f.repo().join("a.txt"), "one\nsix\n").unwrap();
    let prepared = f.prepare().await.unwrap();
    assert!(prepared.scope.working_tree_dirty);
    assert!(!f.home.join("invoked").exists());
}

#[tokio::test]
async fn macos_ps_requires_self_for_absence_but_a_match_is_evidence_on_its_own() {
    let f = Fixture::new("success");
    let env = f.env.clone().with("PATH", &f.home);
    script(
        &f.home.join("ps"),
        "[ \"$*\" = '-axww -o pid=,command=' ] || exit 1\nwhile IFS= read -r line; do echo \"$line\"; done < \"$HOME/processes\"\n",
    );
    let table = f.home.join("processes");
    fs::write(
        &table,
        format!(" 42 agent --session-id {MARKER}\n 44 other /ai-usage-delegation-{MARKER}.last\n"),
    )
    .unwrap();
    assert_eq!(
        scan::ps(&env, MARKER, 7).await,
        ProcessScan::Found { pids: vec![42, 44] }
    );
    fs::write(&table, format!("7 engine\n8 --session-id {MARKER}-suffix\n")).unwrap();
    assert_eq!(scan::ps(&env, MARKER, 7).await, ProcessScan::Absent);
    fs::write(&table, "8 engine\n").unwrap();
    assert!(matches!(
        scan::ps(&env, MARKER, 7).await,
        ProcessScan::Unavailable { .. }
    ));
    fs::remove_file(f.home.join("ps")).unwrap();
    assert!(matches!(
        scan::ps(&env, MARKER, 7).await,
        ProcessScan::Unavailable { .. }
    ));
}

#[tokio::test]
async fn proc_reads_nul_delimited_arguments_and_requires_self() {
    let f = Fixture::new("success");
    let dir = f.home.join("42");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("cmdline"), format!("client\0--session-id\0{MARKER}\0")).unwrap();
    assert_eq!(
        scan::proc_table(&f.home, MARKER, 7).await,
        Some(ProcessScan::Found { pids: vec![42] })
    );
    assert_eq!(
        scan::proc_table(&f.home, "another", 42).await,
        Some(ProcessScan::Absent)
    );
    assert!(matches!(
        scan::proc_table(&f.home, "another", 7).await,
        Some(ProcessScan::Unavailable { .. })
    ));
}

#[tokio::test]
async fn losing_the_start_acknowledgement_is_never_permission_to_retry() {
    for mode in ["invalid", "refused"] {
        let f = Fixture::new(mode);
        let outcome = f.run(true).await;
        compare_end(true, mode, &outcome);
        assert_eq!(outcome.num_turns, Some(0));
        assert_eq!(f.asked("turn/start"), 1);
    }
}

#[tokio::test]
async fn dropping_a_launch_leaves_no_client() {
    for codex in [false, true] {
        let f = Fixture::new(if codex { "wait" } else { "hang" });
        let launch = f.start(codex).await.unwrap();
        within(f.observer.init.notified()).await;
        let pid = launch.pid;
        drop(launch);
        gone(pid).await;
    }
}

#[tokio::test]
async fn a_slow_turn_recorder_cannot_prevent_a_stop() {
    let mut f = Fixture::new("wait");
    f.observer.block_turn = true;
    let launch = f.start(true).await.unwrap();
    within(f.observer.turn.notified()).await;
    launch.terminate();
    assert!(finish(launch).await.codex.unwrap().stop_confirmed);
}

const UNCONFIRMED: &str = "Codex stop requested without a confirmed interrupted turn; reservation retained";

#[tokio::test]
async fn an_early_stop_waits_for_the_turn_record() {
    let mut f = Fixture::new("early-asks");
    f.observer.block_turn = true;
    f.spec.limits.stop_grace = LONG / 2;
    let launch = f.start(true).await.unwrap();
    launch.terminate();
    settle().await;
    f.go();
    within(f.observer.turn.notified()).await;
    // An interruption that left with the turn would have come before this refusal.
    written(&f.home.join("refused")).await;
    settle().await;
    pass(LONG / 2).await;
    let outcome = finish(launch).await;
    assert_eq!(f.asked("turn/interrupt"), 0);
    assert_eq!(outcome.kind, Kind::Lost);
    assert_eq!(outcome.failure_reason.as_deref(), Some(UNCONFIRMED));
    assert!(!outcome.codex.unwrap().stop_confirmed);
}

#[tokio::test]
async fn a_terminal_line_in_the_same_block_wins_over_a_refused_record() {
    let mut f = Fixture::new("together");
    f.observer.reject_turn = true;
    let outcome = f.run(true).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert_eq!(outcome.codex.unwrap().native_turn_id.as_deref(), Some("native-turn"));
}

/// The beat holds the writer until the client says its init, and the init needs that writer.
#[tokio::test]
async fn an_init_and_a_beat_can_wait_for_the_same_writer() {
    struct Writer {
        turn: Mutex<()>,
        init: Notify,
        go: PathBuf,
    }
    impl Events for Writer {
        async fn record(&self, event: Event) -> bool {
            if matches!(event, Event::Init(_)) {
                self.init.notify_one();
            }
            let _turn = self.turn.lock().await;
            if matches!(event, Event::Heartbeat) && !self.go.exists() {
                fs::write(&self.go, "").unwrap();
                self.init.notified().await;
            }
            true
        }
    }

    let f = Fixture::new("heartbeat");
    let writer = Writer {
        turn: Mutex::default(),
        init: Notify::default(),
        go: f.home.join("go"),
    };
    let outcome = finish(f.start_with(false, writer).await.unwrap()).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.native_session_id.is_some());
}

#[tokio::test]
async fn an_expired_window_refuses_generation() {
    let mut f = Fixture::new("success");
    f.clock = Clock::frozen(jiff::Timestamp::from_second(4_102_444_800).unwrap());
    assert!(matches!(
        f.start(true).await,
        Err(LaunchError::CapacityUnavailable(CapacityReason::UnknownCapacity))
    ));
    assert_eq!(f.asked("turn/start"), 0);
}

#[tokio::test]
async fn a_result_received_before_shutdown_is_retained_even_if_the_client_stays_alive() {
    let f = Fixture::new("reported");
    let launch = f.start(false).await.unwrap();
    written(&f.home.join("reported")).await;
    launch.terminate();
    let outcome = finish(launch).await;
    assert_eq!(outcome.kind, Kind::Failed);
    assert_eq!(outcome.num_turns, Some(2));
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

#[tokio::test]
async fn codex_init_can_take_longer_than_a_request() {
    let mut f = Fixture::new("success");
    let door = f.door();
    let open = async {
        f.observer.init.notified().await;
        pass(f.spec.limits.request * 2).await;
        door.notify_one();
    };
    let (launch, ()) = f.during_start(open).await;
    assert_eq!(finish(launch.unwrap()).await.kind, Kind::Finished);
}

#[tokio::test]
async fn codex_init_must_succeed_and_can_be_cancelled() {
    for cancel in [true, false] {
        let mut f = Fixture::new("wait");
        f.observer.reject_init = true;
        if cancel {
            // Nobody opens it.
            f.door();
        }
        let watch = async {
            f.observer.init.notified().await;
            if cancel {
                f.stop.cancel();
            }
        };
        let (result, ()) = f.during_start(watch).await;
        let error = result.err().unwrap();
        if cancel {
            assert_eq!(error, LaunchError::Cancelled);
        } else {
            assert_eq!(error.failure_reason(), "executor-unavailable: UsageStoreError");
        }
        assert_eq!(f.asked("turn/start"), 0);
        gone(f.pid("leader").await).await;
    }
}

/// The client says that the window ends some seconds later. The init is recorded once that moment passed.
#[tokio::test]
async fn codex_checks_capacity_again_after_recording_the_session() {
    for window in [4, 12, 30] {
        let mut f = Fixture::new("crossed");
        f.clock = Clock::from_environment().unwrap();
        fs::write(f.home.join("window"), window.to_string()).unwrap();
        let door = f.door();
        let mut start = pin!(f.start(true));
        let result = within(async {
            tokio::select! {
                biased;
                () = f.observer.init.notified() => {}
                result = &mut start => {
                    assert!(matches!(result, Err(LaunchError::CapacityUnavailable(CapacityReason::UnknownCapacity))));
                    return None;
                }
            }
            let reset: i64 = written(&f.home.join("reset")).await.parse().unwrap();
            while f.clock.now().as_second() < reset {
                sleep(Duration::from_millis(25)).await;
            }
            door.notify_one();
            Some(start.await)
        })
        .await;
        if let Some(result) = result {
            assert_eq!(
                result.err(),
                Some(LaunchError::CapacityUnavailable(CapacityReason::UnknownCapacity))
            );
            assert_eq!(f.asked("turn/start"), 0);
            return;
        }
    }
    panic!("no capacity window reached init");
}

#[tokio::test]
async fn stalled_heartbeat_does_not_block_claude_output() {
    let mut f = Fixture::new("heartbeat");
    f.observer.block_heartbeat = true;
    let launch = f.start(false).await.unwrap();
    within(f.observer.heartbeat.notified()).await;
    f.go();
    let outcome = finish(launch).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

/// More time passes after the end of the client than is given to the rest of an output.
#[tokio::test]
async fn unterminated_result_survives_slow_init_recording() {
    let mut f = Fixture::new("success");
    let door = f.door();
    let launch = f.start(false).await.unwrap();
    within(f.observer.init.notified()).await;
    dead(launch.pid).await;
    pass(Duration::from_secs(3)).await;
    door.notify_one();
    let outcome = finish(launch).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

/// A descendant that left the group of the client goes on writing after it. Each line that is told takes six seconds, and
/// the next part is there by then: two seconds are given to each part, and ten to all of them.
#[tokio::test]
async fn the_rest_of_an_output_is_awaited_for_a_while() {
    struct Slow {
        home: PathBuf,
        lines: Vec<String>,
    }
    impl common::Lines for Slow {
        async fn line(&mut self, text: &str) {
            self.lines.push(text.to_owned());
            pass(Duration::from_secs(6)).await;
            let told = self.lines.len();
            fs::write(self.home.join(format!("told-{told}")), "").unwrap();
            written(&self.home.join(format!("written-{}", told + 1))).await;
        }
    }

    let f = Fixture::new("parts");
    let process = f.drain();
    written(&f.home.join("written-1")).await;
    dead(process.pid).await;
    let mut slow = Slow {
        home: f.home.clone(),
        lines: Vec::new(),
    };
    let end = within(process.run("", f.spec.limits, &f.stop, &mut slow, &f.observer)).await;
    gone(f.pid("pid").await).await;
    assert_eq!(slow.lines, ["1", "rest of 2", "rest of "]);
    assert_eq!(end.exit_code, Some(0));
    assert!(end.stop.is_none());
}

#[tokio::test]
async fn stop_after_exit_before_reaping_preserves_the_unterminated_result_and_ends_the_descendant() {
    let mut f = Fixture::new("descendant");
    let door = f.door();
    let launch = f.start(false).await.unwrap();
    within(f.observer.init.notified()).await;
    dead(launch.pid).await;
    launch.terminate();
    settle().await;
    assert!(!launch.task.is_finished());
    door.notify_one();
    let outcome = finish(launch).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
    gone(f.pid("pid").await).await;
}

#[tokio::test]
async fn a_live_codex_without_an_argv_marker_cannot_be_declared_absent() {
    use ai_usage_domain::executor::ExecutorHarness;
    let f = Fixture::new("wait");
    let launch = f.start(true).await.unwrap();
    within(f.observer.turn.notified()).await;
    assert_eq!(
        find_processes(ExecutorHarness::Codex, MARKER, &f.env).await,
        ProcessScan::Unavailable {
            reason:
                "no independently verifiable process marker is available for this harness; the target stays reserved"
                    .into()
        }
    );
    launch.terminate();
    assert!(finish(launch).await.codex.unwrap().stop_confirmed);
}

#[tokio::test]
async fn an_absolute_missing_claude_is_a_version_probe_failure() {
    let f = Fixture::new("success");
    fs::remove_file(f.home.join("client")).unwrap();
    let error = f.start(false).await.err().unwrap();
    assert_eq!(
        error.failure_reason(),
        "executor-unavailable: claude --version unavailable; the CLI cannot be qualified"
    );
}

#[tokio::test]
async fn env_shebang_never_finds_an_interpreter_in_the_checkout() {
    let mut f = Fixture::new("success");
    let client = f.home.join("client");
    fs::remove_file(&client).unwrap();
    symlink(format!("{CLIENTS}/of-node"), client).unwrap();
    script(&f.repo().join("node"), "touch \"$HOME/invoked\"\nexit 1\n");
    // The synthetic interpreter is given the client first, by env.
    script(&f.home.join("node"), &format!("shift\n. '{CLIENTS}/reviewer'\n"));
    f.env = f.env.with("PATH", format!(".::bin:{}", before_tools(&f.home)));
    assert_eq!(f.run(false).await.kind, Kind::Finished);
    assert!(!f.home.join("invoked").exists());
}

#[tokio::test]
async fn synthetic_scopes_and_refusals_match_typescript() {
    let f = Fixture::new("success");
    let subdir = f.repo().join("pkg");
    fs::create_dir(&subdir).unwrap();
    for (name, expected) in GOLDEN["scopes"].as_object().unwrap() {
        fs::write(
            f.repo().join(".git/refs/heads/main"),
            format!("{}\n", expected["sha"].as_str().unwrap()),
        )
        .unwrap();
        let path = if name == "subdirectory" {
            subdir.as_path()
        } else {
            f.repo()
        };
        match prepare_scope(path, &f.env, None, PatchLimits::default()).await {
            Ok(prepared) => assert_eq!(json!(prepared.scope), expected["scope"], "{name}"),
            Err(error) => {
                assert_eq!(json!(error), expected["kind"], "{name}");
                assert_eq!(error.to_string(), expected["error"], "{name}");
            }
        }
    }
}

#[tokio::test]
async fn status_uses_clean_filters_and_refuses_a_failed_required_filter() {
    let f = Fixture::new("success");
    let filter = f.home.join("clean");
    script(&filter, "sed 's/six/two/'\n");
    let path = f.repo().join(".git/config");
    let config = fs::read_to_string(&path).unwrap();
    fs::write(
        path,
        format!(
            "{config}\n[filter \"fixture\"]\n clean = {}\n required = true\n",
            filter.display()
        ),
    )
    .unwrap();
    fs::write(f.repo().join(".gitattributes"), "*.txt filter=fixture\n").unwrap();
    fs::write(f.repo().join("a.txt"), "one\nsix\n").unwrap();
    assert!(!f.prepare().await.unwrap().scope.working_tree_dirty);
    script(&filter, "echo 'private response' >&2\nexit 1\n");
    assert_eq!(
        f.prepare().await.err().unwrap().to_string(),
        "git status failed; whether the working tree matches the commit is unknown"
    );
}

#[tokio::test]
async fn a_range_is_not_checked_by_a_git_that_was_killed() {
    let mut f = Fixture::new("success");
    script(
        &f.home.join("git"),
        &format!("for arg; do if [ \"$arg\" = merge-base ]; then kill -KILL $$; fi; done\n{AS_GIT}"),
    );
    f.env = f.env.with("PATH", before_tools(&f.home));
    let error = freeze(
        f.repo(),
        Revision::Range {
            base: "HEAD~1",
            head: "main",
        },
        &f.env,
    )
    .await
    .err()
    .unwrap();
    assert_eq!(
        error.to_string(),
        "git merge-base signalled; the range cannot be checked"
    );
}

#[tokio::test]
async fn git_that_cannot_start_is_unavailable() {
    let f = Fixture::new("success");
    let program = f.home.join("git");
    script(&program, "exit 0\n");
    let env = f.env.clone().with("PATH", &f.home);
    // A regular file as cwd makes spawn fail with ENOTDIR even on systems that
    // transparently retry an unrecognized executable with /bin/sh.
    let facts = checkout_facts(&program, &[], &env).await;
    assert_eq!(facts.repositories.source, "git remote -v (unavailable)");
    assert_eq!(
        facts.git_author_email.source,
        "git config --get user.email (unavailable)"
    );
}

#[tokio::test]
async fn spawn_failure_keeps_the_os_code_without_the_path_or_arguments() {
    let f = Fixture::new("success");
    let mut command = common::command(&f.env, false).unwrap();
    command.program = f.home.join("missing");
    command.arguments = vec!["private response".into()];
    let error = common::Process::start(&command).err().unwrap();
    assert_eq!(
        error.failure_reason(),
        "executor-unavailable: claude could not be started in the checkout: Error ENOENT"
    );
}

#[tokio::test]
async fn stale_completion_before_turn_start_is_discarded() {
    let f = Fixture::new("stale");
    let outcome = f.run(true).await;
    compare_end(true, "stale", &outcome);
    assert_eq!(f.asked("turn/start"), 1);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

#[tokio::test]
async fn requests_are_refused_and_notifications_ignored_during_init() {
    let mut f = Fixture::new("init-quota");
    let door = f.door();
    let open = async {
        f.observer.init.notified().await;
        f.go();
        written(&f.home.join("refused")).await;
        door.notify_one();
    };
    let (launch, ()) = f.during_start(open).await;
    compare_end(true, "init-quota", &finish(launch.unwrap()).await);
    assert_eq!(f.asked("turn/start"), 1);
}

#[tokio::test]
async fn invalid_output_during_init_loses_the_launch_without_sending_a_turn() {
    for mode in ["init-bad", "init-long"] {
        let mut f = Fixture::new(mode);
        f.spec.limits.output_bytes = 32 * 1024;
        let door = f.door();
        let open = async {
            f.observer.init.notified().await;
            f.go();
            dead(f.pid("leader").await).await;
            door.notify_one();
        };
        let (launch, ()) = f.during_start(open).await;
        compare_end(true, mode, &finish(launch.unwrap()).await);
        assert_eq!(f.asked("turn/start"), 0);
    }
}

#[tokio::test]
async fn a_closed_output_without_exit_waits_for_the_start_deadline() {
    let mut f = Fixture::new("closed");
    f.spec.limits.timeout = LONG * 3;
    let launch = f.start(true).await.unwrap();
    written(&f.home.join("closed")).await;
    settle().await;
    pass(LONG * 2).await;
    let outcome = finish(launch).await;
    compare_end(true, "closed", &outcome);
    assert!(!outcome.codex.unwrap().stop_confirmed);
}

#[tokio::test]
async fn a_known_turn_with_closed_output_waits_for_timeout_and_grace() {
    let mut f = Fixture::new("closed-turn");
    f.spec.limits.request = LONG * 4;
    let launch = f.start(true).await.unwrap();
    within(f.observer.turn.notified()).await;
    written(&f.home.join("closed")).await;
    settle().await;
    pass(LONG).await;
    settle().await;
    assert!(!launch.task.is_finished());
    written(&f.home.join("interrupted")).await;
    assert_eq!(f.asked("turn/interrupt"), 1);
    pass(LONG).await;
    let outcome = finish(launch).await;
    assert_eq!(outcome.result_kind, ResultKind::Timeout);
    assert_eq!(outcome.failure_reason.as_deref(), Some(UNCONFIRMED));
    assert!(!outcome.codex.unwrap().stop_confirmed);
}

#[tokio::test]
async fn claude_beats_during_init_even_after_exit() {
    let mut f = Fixture::new("success");
    let door = f.door();
    let launch = f.start(false).await.unwrap();
    within(f.observer.init.notified()).await;
    dead(launch.pid).await;
    for _ in 0..4 {
        within(f.observer.heartbeat.notified()).await;
    }
    door.notify_one();
    assert_eq!(finish(launch).await.kind, Kind::Finished);
}

#[tokio::test]
async fn claude_stop_and_timeout_kill_during_init_but_delivery_waits() {
    for shutdown in [true, false] {
        let mut f = Fixture::new("blocked");
        let door = f.door();
        let launch = f.start(false).await.unwrap();
        within(f.observer.init.notified()).await;
        f.go();
        written(&f.home.join("reported")).await;
        if shutdown {
            launch.terminate();
        } else {
            pass(LONG).await;
        }
        settle().await;
        pass(LONG * 2).await;
        dead(launch.pid).await;
        assert!(!launch.task.is_finished());
        door.notify_one();
        let outcome = finish(launch).await;
        assert_eq!(outcome.exit_code, Some(137));
        assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
        assert_eq!(
            outcome.failure_reason.as_deref(),
            Some(if shutdown {
                "terminated by the engine"
            } else {
                "timed out after 600 s; the process was terminated"
            })
        );
    }
}

#[tokio::test]
async fn the_drain_ceiling_starts_when_the_client_exits_during_a_line() {
    struct Hold<'a> {
        fixture: &'a Fixture,
        pid: u32,
        lines: Vec<String>,
    }
    impl common::Lines for Hold<'_> {
        async fn line(&mut self, text: &str) {
            self.lines.push(text.to_owned());
            if text == "init" {
                self.fixture.go();
                dead(self.pid).await;
                pass(Duration::from_secs(11)).await;
                fs::write(self.fixture.home.join("late"), "").unwrap();
                written(&self.fixture.home.join("written")).await;
            }
        }
    }
    let f = Fixture::new("late");
    let process = f.drain();
    let mut hold = Hold {
        fixture: &f,
        pid: process.pid,
        lines: Vec::new(),
    };
    let end = within(process.run("", f.spec.limits, &f.stop, &mut hold, &f.observer)).await;
    gone(f.pid("pid").await).await;
    assert_eq!(end.exit_code, Some(0));
    assert_eq!(hold.lines, ["init"]);
}

#[test]
fn spawn_reports_only_the_new_errno() {
    let error = LaunchError::SpawnFailed(SpawnFailure(Some(Errno::ISDIR)));
    assert_eq!(
        error.failure_reason(),
        "executor-unavailable: claude could not be started in the checkout: Error EISDIR"
    );
}
