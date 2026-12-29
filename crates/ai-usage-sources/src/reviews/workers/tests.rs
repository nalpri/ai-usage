use super::*;
use rustix::{
    io::Errno,
    process::{Pid, WaitId, WaitIdOptions, test_kill_process, waitid},
};
use std::{
    fs,
    os::unix::fs::{PermissionsExt as _, symlink},
    pin::pin,
    sync::LazyLock,
    time::Duration,
};
use tempfile::TempDir;
use tokio::{
    sync::{Mutex, Notify},
    task::yield_now,
    time::{sleep, timeout},
};

const MARKER: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LONG: Duration = Duration::from_secs(600);
const PATIENCE: Duration = Duration::from_secs(60);
const CLIENT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/clients/worker");
static GOLDEN: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../tests/golden/workers.json")).unwrap());

#[derive(Clone, Default)]
struct Recorder {
    inits: Arc<Mutex<Vec<Value>>>,
    init: Arc<Notify>,
    beat: Arc<Notify>,
    gate: Option<Arc<Notify>>,
    reject: bool,
    hold_beat: bool,
}
impl Events for Recorder {
    async fn record(&self, event: Event) -> bool {
        match event {
            Event::Init {
                native_session_id,
                resolved_model,
            } => {
                self.inits.lock().await.push(json!([native_session_id, resolved_model]));
                self.init.notify_one();
                if let Some(gate) = &self.gate {
                    gate.notified().await;
                }
            }
            Event::Heartbeat => {
                self.beat.notify_one();
                if self.hold_beat {
                    std::future::pending::<()>().await;
                }
            }
        }
        !self.reject
    }
}

// This wait spans a jump of the worker clock.
async fn within<T>(work: impl Future<Output = T>) -> T {
    let mut work = pin!(work);
    let began = std::time::Instant::now();
    loop {
        if let Ok(value) = timeout(Duration::from_secs(1), &mut work).await {
            return value;
        }
        assert!(began.elapsed() < PATIENCE);
    }
}

async fn advance(time: Duration) {
    tokio::time::pause();
    tokio::time::advance(time).await;
    tokio::time::resume();
    for _ in 0..8 {
        yield_now().await;
    }
}

fn process(pid: u32) -> Pid {
    Pid::from_raw(i32::try_from(pid).unwrap()).unwrap()
}
async fn gone(pid: u32) {
    within(async {
        while test_kill_process(process(pid)) != Err(Errno::SRCH) {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
}
async fn exited(pid: u32) {
    let flags = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
    within(async {
        while matches!(waitid(WaitId::Pid(process(pid)), flags), Ok(None) | Err(Errno::INTR)) {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
}

struct Fixture {
    _dir: TempDir,
    home: PathBuf,
    harness: ExecutorHarness,
    spec: Spec,
    env: Environment,
    events: Recorder,
    tools: String,
}

impl Fixture {
    fn new(harness: ExecutorHarness, mode: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().canonicalize().unwrap();
        let checkout = home.join("repo");
        let private_directory = home.join("job");
        for path in [&checkout, &private_directory, &home.join("copies")] {
            fs::create_dir(path).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let program = home.join("client");
        symlink(CLIENT, &program).unwrap();
        fs::write(home.join("mode"), mode).unwrap();
        let path = std::env::var_os("PATH").unwrap();
        let tools = std::env::join_paths(std::env::split_paths(&path).filter(|p| p.is_absolute()))
            .unwrap()
            .into_string()
            .unwrap();
        let env = Environment::default()
            .with("HOME", &home)
            .with("LANG", "C")
            .with("LC_ALL", "C")
            .with("PATH", format!(".::bin:{tools}"))
            .with("TZ", "UTC")
            .with("XDG_CONFIG_HOME", home.join("xdg"))
            .with("CLAUDE_CONFIG_DIR", home.join("claude"))
            .with("CODEX_HOME", home.join("codex"))
            .with("AI_USAGE_CLAUDE_EXECUTABLE", &program)
            .with("AI_USAGE_CODEX_EXECUTABLE", &program)
            .with("AI_USAGE_DELEGATION_DEPTH", "0")
            .with("OPENAI_API_KEY", "synthetic")
            .with("ANTHROPIC_API_KEY", "synthetic")
            .with("CODEX_API_KEY", "synthetic")
            .with("LEAKED_SECRET", "synthetic")
            .with("NODE_OPTIONS", "wrong");
        let output_schema = (harness == ExecutorHarness::Codex).then(|| {
            let name = format!("ai-usage-delegation-{MARKER}.schema.json");
            serde_json::from_str(GOLDEN["codex"]["success"]["files"][name]["contents"].as_str().unwrap()).unwrap()
        });
        let spec = Spec {
            checkout,
            private_directory,
            output_schema,
            launch_marker: MARKER.into(),
            model: Some("declared".into()),
            effort: Some("high".into()),
            prompt: "Synthetic prompt\n<<<patch\n+é\n>>>end of patch\n".into(),
            limits: Limits {
                turns: 7,
                timeout: LONG,
                request: LONG,
                heartbeat: LONG / 5,
                output_bytes: 65536,
                ..Limits::default()
            },
        };
        Self {
            _dir: dir,
            home,
            harness,
            spec,
            env,
            events: Recorder::default(),
            tools,
        }
    }
    fn codex(mode: &str) -> Self {
        Self::new(ExecutorHarness::Codex, mode)
    }
    async fn start(&self) -> Result<Launch, LaunchError> {
        within(launch(&self.spec, self.harness, &self.env, self.events.clone())).await
    }
    async fn run(&self) -> Outcome {
        self.finish(self.start().await.unwrap()).await
    }
    async fn finish(&self, launch: Launch) -> Outcome {
        let pid = launch.pid;
        let end = within(launch.outcome()).await.unwrap();
        gone(pid).await;
        self.empty();
        end
    }
    fn empty(&self) {
        assert_eq!(fs::read_dir(&self.spec.private_directory).unwrap().count(), 0);
    }
    async fn refused(&self) -> LaunchError {
        let error = self.start().await.err().unwrap();
        assert_eq!(error.harness, self.harness);
        assert!(!self.home.join("leader").exists());
        error
    }
    async fn written(&self, name: &str) -> String {
        within(async {
            loop {
                if let Ok(text) = fs::read_to_string(self.home.join(name))
                    && !text.is_empty()
                {
                    return text;
                }
                sleep(Duration::from_millis(5)).await;
            }
        })
        .await
    }
    fn read(&self, name: &str) -> String {
        fs::read_to_string(self.home.join(name))
            .unwrap()
            .replace(self.home.to_str().unwrap(), "$HOME")
            .replace(&format!("PATH={}", self.tools), "PATH=$PATH")
    }
    fn invocation(&self, expected: &Value, launch: &Launch) {
        assert!(launch.guarantee == expected["guarantee"]);
        for name in ["args", "probes", "environment", "input", "directory"] {
            assert!(self.read(name) == expected[name], "{name}");
        }
        assert!(
            launch.args
                == fs::read_to_string(self.home.join("args"))
                    .unwrap()
                    .lines()
                    .collect::<Vec<_>>()
        );
        let mut files = json!({});
        for entry in fs::read_dir(self.home.join("copies")).unwrap() {
            let entry = entry.unwrap();
            let name = entry.file_name().into_string().unwrap();
            files[name] = json!({
                "contents":fs::read_to_string(entry.path()).unwrap(),
                "mode":entry.metadata().unwrap().permissions().mode() & 0o777,
            });
        }
        assert!(files == expected["files"]);
    }
}

async fn compare(harness: ExecutorHarness) {
    for (mode, expected) in GOLDEN[harness.as_str()].as_object().unwrap() {
        let f = Fixture::new(harness, mode);
        if expected["kind"].is_string() {
            let error = f.refused().await;
            assert_eq!(json!(error.kind), expected["kind"], "{mode}");
            assert!(error.to_string() == expected["message"], "{mode}");
            f.empty();
            continue;
        }
        let launch = f.start().await.unwrap();
        if mode == "success" {
            gone(launch.pid).await;
            f.invocation(expected, &launch);
        }
        let mut end = json!(f.finish(launch).await);
        if expected["end"]["durationMs"].is_null() {
            end["durationMs"] = Value::Null;
        }
        assert!(json!(*f.events.inits.lock().await) == expected["init"], "{mode}");
        for (key, value) in expected["end"].as_object().unwrap() {
            assert!(end[key] == *value, "{mode}: {key}");
        }
        assert!(end == expected["end"], "{mode}");
    }
}

#[tokio::test]
async fn claude_contract_matches_typescript() {
    compare(ExecutorHarness::ClaudeCode).await;
}

#[tokio::test]
async fn codex_contract_matches_typescript() {
    compare(ExecutorHarness::Codex).await;
}

#[tokio::test]
async fn no_probe_for_bad_markers_and_unresolved_executables() {
    for harness in ExecutorHarness::ALL {
        let key = if harness == ExecutorHarness::Codex {
            "AI_USAGE_CODEX_EXECUTABLE"
        } else {
            "AI_USAGE_CLAUDE_EXECUTABLE"
        };
        for (command, kind, message) in [
            (
                "./client",
                Failure::ExecutableInvalid,
                format!("{key} must be an absolute path or a bare command name; got \"./client\""),
            ),
            (
                "bin/client",
                Failure::ExecutableInvalid,
                format!("{key} must be an absolute path or a bare command name; got \"bin/client\""),
            ),
            (
                "missing-client",
                Failure::ExecutableMissing,
                "missing-client was not found on the allow-listed PATH".into(),
            ),
        ] {
            let mut f = Fixture::new(harness, "success");
            f.env = f.env.with(key, command).with("PATH", &f.home);
            let error = f.refused().await;
            assert_eq!(error.kind, kind);
            assert!(error.to_string() == message);
            assert!(!f.home.join("probes").exists());
            // Two things are wrong. Of a Codex that is not there, the TypeScript application tells last.
            f.spec.launch_marker = MARKER.to_uppercase();
            let is_told_last = harness == ExecutorHarness::Codex && kind == Failure::ExecutableMissing;
            let expected = if is_told_last { Failure::SpawnFailed } else { kind };
            assert_eq!(f.refused().await.kind, expected);
        }
        for marker in [
            MARKER.to_uppercase(),
            format!("ai-usage-delegation-{MARKER}"),
            MARKER.replace('-', ""),
            format!("{MARKER}\n"),
        ] {
            let mut f = Fixture::new(harness, "success");
            f.spec.launch_marker = marker;
            let error = f.refused().await;
            assert_eq!(error.kind, Failure::SpawnFailed);
            assert_eq!(error.to_string(), "the launch marker must be a lowercase UUID");
            assert!(!f.home.join("probes").exists());
        }
        let f = Fixture::new(harness, "success");
        fs::remove_file(f.home.join("client")).unwrap();
        let error = f.refused().await;
        assert_eq!(error.kind, Failure::CliUnqualified);
        let name = if harness == ExecutorHarness::Codex {
            "codex"
        } else {
            "claude"
        };
        assert_eq!(
            error.to_string(),
            format!("{name} --version unavailable; the CLI cannot be qualified")
        );
    }
}

#[tokio::test]
async fn config_of_any_kind_prevents_even_the_first_probe() {
    for kind in ["file", "link", "broken", "directory", "blocked"] {
        let f = Fixture::codex("success");
        let dir = f.spec.checkout.join(".codex");
        let path = dir.join("config.toml");
        if kind == "blocked" {
            fs::write(dir, "private response").unwrap();
        } else {
            fs::create_dir(dir).unwrap();
            match kind {
                "file" => fs::write(path, "private response").unwrap(),
                "directory" => fs::create_dir(path).unwrap(),
                "link" => symlink(f.home.join("mode"), path).unwrap(),
                _ => symlink("missing", path).unwrap(),
            }
        }
        let error = f.refused().await;
        assert_eq!(error.kind, Failure::ProjectConfigPresent);
        assert!(error.to_string() == GOLDEN["codex"]["config-race"]["message"]);
        assert!(!f.home.join("probes").exists());
        f.empty();
    }
}

#[tokio::test]
async fn private_paths_and_arguments_cannot_redirect_a_run() {
    let mut f = Fixture::codex("success");
    f.spec.private_directory = PathBuf::from("job");
    assert_eq!(
        f.refused().await.to_string(),
        "the private directory must be an absolute path"
    );
    for effort in [
        "".into(),
        "high\" sandbox_mode=\"danger-full-access".into(),
        "x".repeat(33),
    ] {
        let mut f = Fixture::codex("success");
        f.spec.effort = Some(effort);
        assert_eq!(
            f.refused().await.to_string(),
            "the effort must be a short token (letters, digits, - or _)"
        );
        assert!(!f.home.join("probes").exists());
    }
    for harness in ExecutorHarness::ALL {
        for name in ["model", "effort"] {
            let mut f = Fixture::new(harness, "success");
            let option = if name == "model" {
                &mut f.spec.model
            } else {
                &mut f.spec.effort
            };
            *option = Some("--full-auto".into());
            let error = f.refused().await;
            assert_eq!(error.kind, Failure::SpawnFailed);
            assert_eq!(error.to_string(), format!("the {name} must not begin with -"));
            assert!(!f.home.join("probes").exists());
        }
    }
    for suffix in ["schema.json", "last-message.txt"] {
        let f = Fixture::codex("success");
        let file = f
            .spec
            .private_directory
            .join(format!("ai-usage-delegation-{MARKER}.{suffix}"));
        fs::write(&file, "previous").unwrap();
        let error = f.refused().await;
        assert_eq!(error.kind, Failure::SpawnFailed);
        let expected = if suffix == "schema.json" {
            "the output schema could not be written to the private directory: EEXIST"
        } else {
            "the private output path is not available"
        };
        assert_eq!(error.to_string(), expected);
        assert!(fs::read_to_string(file).unwrap() == "previous");
    }
    let f = Fixture::codex("success");
    fs::remove_dir(&f.spec.private_directory).unwrap();
    fs::write(&f.spec.private_directory, "").unwrap();
    let error = f.refused().await;
    assert_eq!(error.kind, Failure::SpawnFailed);
    assert_eq!(
        error.to_string(),
        "the output schema could not be written to the private directory: ENOTDIR"
    );
    for mode in ["link", "pipe"] {
        let result = Fixture::codex(mode).run().await;
        assert!(result.final_text.is_none());
        assert_eq!(result.kind, Kind::Failed);
    }
}

#[tokio::test]
async fn a_cap_of_no_turn_is_left_to_the_client() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "success");
        f.spec.limits.turns = 0;
        let launch = f.start().await.unwrap();
        let cap = launch.args.iter().skip_while(|arg| *arg != "--max-turns").nth(1);
        // Codex knows no such option.
        let expected = (harness == ExecutorHarness::ClaudeCode).then_some("0");
        assert_eq!(cap.map(String::as_str), expected);
        assert_eq!(f.finish(launch).await.kind, Kind::Finished);
    }
}

#[tokio::test]
async fn only_requested_options_are_required() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "optional");
        f.spec.model = None;
        f.spec.effort = None;
        f.spec.output_schema = None;
        let launch = f.start().await.unwrap();
        assert!(!launch.args.iter().any(|arg| matches!(
            arg.as_str(),
            "-m" | "--model" | "--effort" | "--output-schema"
        ) || arg.starts_with("model_reasoning_effort")));
        assert_eq!(f.finish(launch).await.kind, Kind::Finished);
    }
}

#[tokio::test]
async fn spawn_failure_removes_the_schema_and_names_only_the_os_code() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "success");
        f.spec.checkout = f.home.join("missing");
        let error = f.refused().await;
        let name = if harness == ExecutorHarness::Codex {
            "codex"
        } else {
            "claude"
        };
        assert_eq!(error.kind, Failure::SpawnFailed);
        assert_eq!(
            error.to_string(),
            format!("{name} could not be started in the checkout: Error ENOENT")
        );
        f.empty();
    }
}

#[tokio::test]
async fn stream_and_file_cut_before_the_first_incomplete_character() {
    for (harness, mode) in [
        (ExecutorHarness::ClaudeCode, "long"),
        (ExecutorHarness::Codex, "long"),
        (ExecutorHarness::Codex, "long-file"),
    ] {
        let f = Fixture::new(harness, mode);
        let prefix = format!("{}a", "é".repeat(16383));
        fs::write(f.home.join("long"), format!("{prefix}😀trailing")).unwrap();
        let outcome = f.run().await;
        assert_eq!(outcome.kind, Kind::Finished);
        assert!(outcome.final_text.as_deref() == Some(&prefix));
    }
}

#[tokio::test]
async fn first_request_wins_and_the_whole_group_ends() {
    for harness in ExecutorHarness::ALL {
        for (why, kind, reason) in [
            (Termination::Cancel, ResultKind::Cancelled, "cancelled by the engine"),
            (
                Termination::Shutdown,
                ResultKind::Error,
                "terminated at engine shutdown",
            ),
            (
                Termination::Timeout,
                ResultKind::Timeout,
                "terminated by the engine (timeout)",
            ),
        ] {
            let mut f = Fixture::new(harness, "ignore");
            f.spec.limits.stop_grace = LONG;
            let launch = f.start().await.unwrap();
            f.written("ready").await;
            within(f.events.init.notified()).await;
            launch.stop.terminate(why);
            launch.stop.terminate(Termination::Shutdown);
            advance(Duration::ZERO).await;
            advance(LONG * 2).await;
            let end = f.finish(launch).await;
            gone(f.written("child").await.parse().unwrap()).await;
            assert_eq!(end.exit_code, Some(137));
            assert_eq!(end.kind, Kind::Failed);
            assert_eq!(end.result_kind, kind);
            assert_eq!(end.failure_reason.as_deref(), Some(reason));
            assert!(end.final_text.is_some());
        }
    }
}

#[tokio::test]
async fn blocked_stdin_cannot_hold_the_deadline_or_the_grace() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "unread");
        f.spec.prompt = "x".repeat(4 * 1024 * 1024);
        f.spec.limits.stop_grace = LONG;
        let launch = f.start().await.unwrap();
        f.written("ready").await;
        advance(LONG).await;
        within(f.events.beat.notified()).await;
        launch.stop.terminate(Termination::Cancel);
        advance(LONG * 2).await;
        let end = f.finish(launch).await;
        assert_eq!(end.result_kind, ResultKind::Timeout);
        assert_eq!(
            end.failure_reason.as_deref(),
            Some("timed out after 600 s; the process was terminated")
        );
        assert_eq!(end.exit_code, Some(137));
        assert!(end.native_session_id.is_none());
    }
}

#[tokio::test]
async fn inherited_output_and_a_late_stop_do_not_relabel_the_result() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "descendant");
        let gate = Arc::new(Notify::new());
        f.events.gate = Some(gate.clone());
        let launch = f.start().await.unwrap();
        within(f.events.init.notified()).await;
        exited(launch.pid).await;
        launch.stop.terminate(Termination::Cancel);
        advance(Duration::from_secs(3)).await;
        assert!(!launch.task.is_finished());
        gate.notify_one();
        let result = f.finish(launch).await;
        gone(f.written("child").await.parse().unwrap()).await;
        assert_eq!(result.kind, Kind::Finished);
        assert!(result.final_text.is_some());
    }
}

#[tokio::test]
async fn a_refused_init_and_a_held_beat_do_not_hold_a_stop() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "wait");
        f.events.reject = true;
        f.events.hold_beat = true;
        let launch = f.start().await.unwrap();
        f.written("ready").await;
        within(f.events.init.notified()).await;
        advance(LONG / 4).await;
        within(f.events.beat.notified()).await;
        launch.stop.terminate(Termination::Cancel);
        let result = f.finish(launch).await;
        assert_eq!(result.result_kind, ResultKind::Cancelled);
        assert_eq!(result.exit_code, Some(143));
        assert!(result.final_text.is_some());
        gone(f.written("child").await.parse().unwrap()).await;
    }
}

#[tokio::test]
async fn abandoning_a_run_kills_the_group_and_removes_private_files() {
    for harness in ExecutorHarness::ALL {
        let f = Fixture::new(harness, "ignore");
        let launch = f.start().await.unwrap();
        f.written("ready").await;
        let pid = launch.pid;
        drop(launch);
        gone(pid).await;
        gone(f.written("child").await.parse().unwrap()).await;
        f.empty();
    }
}

#[tokio::test]
async fn the_version_probe_is_bounded_even_when_it_never_answers() {
    for harness in ExecutorHarness::ALL {
        let f = Fixture::new(harness, "probe-long");
        let error = f.refused().await;
        assert_eq!(error.kind, Failure::CliUnqualified);
        assert!(error.to_string().contains("output-limit"));
        let f = Fixture::new(harness, "probe-hang");
        let begin = launch(&f.spec, harness, &f.env, f.events.clone());
        let tick = async {
            let pid = f.written("probing").await.parse().unwrap();
            advance(LONG * 2).await;
            pid
        };
        let (launch, pid) = within(async { tokio::join!(begin, tick) }).await;
        let error = launch.err().unwrap();
        assert_eq!(error.kind, Failure::CliUnqualified);
        assert!(error.to_string().contains("timed-out"));
        gone(pid).await;
        assert!(!f.home.join("leader").exists());
    }
}

#[tokio::test]
async fn the_scanner_recognizes_each_workers_actual_arguments() {
    for harness in ExecutorHarness::ALL {
        let f = Fixture::new(harness, "success");
        let launch = f.start().await.unwrap();
        let process_dir = f.home.join("42");
        fs::create_dir(&process_dir).unwrap();
        fs::write(process_dir.join("cmdline"), launch.args.join("\0")).unwrap();
        f.finish(launch).await;
        assert_eq!(
            scan::proc_table(&f.home, MARKER, 7).await,
            Some(ProcessScan::Found { pids: vec![42] })
        );
        assert!(matches!(
            find_processes("invalid", &f.env).await,
            ProcessScan::Unavailable { .. }
        ));
    }
}

#[tokio::test]
async fn an_unfinished_init_holds_delivery_but_cannot_keep_the_group_alive() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "wait");
        let gate = Arc::new(Notify::new());
        f.events.gate = Some(gate.clone());
        let launch = f.start().await.unwrap();
        within(f.events.init.notified()).await;
        f.written("ready").await;
        launch.stop.terminate(Termination::Shutdown);
        exited(launch.pid).await;
        gone(f.written("child").await.parse().unwrap()).await;
        assert!(!launch.task.is_finished());
        gate.notify_one();
        let outcome = f.finish(launch).await;
        assert_eq!(outcome.failure_reason.as_deref(), Some("terminated at engine shutdown"));
        assert!(outcome.final_text.is_some());
    }
}

#[tokio::test]
async fn a_refused_heartbeat_does_not_stop_the_client() {
    for harness in ExecutorHarness::ALL {
        let mut f = Fixture::new(harness, "wait");
        f.events.reject = true;
        let launch = f.start().await.unwrap();
        f.written("ready").await;
        for _ in 0..2 {
            advance(LONG / 4).await;
            within(f.events.beat.notified()).await;
        }
        launch.stop.terminate(Termination::Cancel);
        assert_eq!(f.finish(launch).await.result_kind, ResultKind::Cancelled);
    }
}

#[tokio::test]
async fn an_old_cli_must_offer_every_control_and_every_requested_option() {
    for harness in ExecutorHarness::ALL {
        let flags = match harness {
            ExecutorHarness::ClaudeCode => {
                "--print --output-format --verbose --session-id --setting-sources --safe-mode --tools --strict-mcp-config --permission-mode --allowedTools --disallowedTools --model --effort"
            }
            ExecutorHarness::Codex => {
                "--cd --skip-git-repo-check --ignore-user-config --ignore-rules --sandbox --config --disable --json --color --output-last-message --model --output-schema"
            }
        };
        for missing in flags.split_whitespace() {
            let f = Fixture::new(harness, "legacy");
            fs::write(f.home.join("help"), flags.replace(missing, &format!("{missing}-old"))).unwrap();
            let error = f.refused().await;
            assert_eq!(error.kind, Failure::CliUnqualified);
            assert!(error.to_string().contains(&format!("does not offer {missing};")));
            f.empty();
        }
    }
}
