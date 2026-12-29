use rustix::{
    io::Errno,
    process::{Pid, test_kill_process},
};
use serde_json::json;
use std::{
    fs,
    os::unix::fs::{PermissionsExt as _, symlink},
    path::Path,
    sync::{Arc, LazyLock},
};
use tempfile::TempDir;
use tokio::{
    sync::Notify,
    time::{sleep, timeout},
};

use super::*;

static GOLDEN: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../tests/golden/reviews.json")).unwrap());
const MARKER: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SHORT: Duration = Duration::from_millis(250);
const LIMIT: Duration = Duration::from_secs(3);

#[derive(Default, Clone)]
struct Observer {
    init: Arc<Notify>,
    turn: Arc<Notify>,
    heartbeat: Arc<Notify>,
    init_delay: Option<Duration>,
    reject_init: bool,
    block_heartbeat: bool,
}
impl Events for Observer {
    async fn record(&self, event: Event) -> bool {
        match event {
            Event::Init(_) => {
                self.init.notify_one();
                if let Some(duration) = self.init_delay {
                    sleep(duration).await;
                }
                return !self.reject_init;
            }
            Event::Turn(_) => self.turn.notify_one(),
            Event::Heartbeat => {
                self.heartbeat.notify_one();
                if self.block_heartbeat {
                    std::future::pending::<()>().await;
                }
            }
        }
        true
    }
}

struct Fixture {
    _dir: TempDir,
    home: PathBuf,
    spec: Spec,
    env: Environment,
    observer: Observer,
    stop: CancellationToken,
    clock: Clock,
}

fn executable(path: &Path, text: &str) {
    fs::write(path, text).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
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
        executable(&client, include_str!("../../tests/golden/review-client.sh"));
        fs::write(home.join("mode"), mode).unwrap();
        let env = Environment::default()
            .with("HOME", &home)
            .with("PATH", "/usr/bin:/bin")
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
            timeout: Duration::from_millis(900),
            heartbeat: Duration::from_millis(40),
            request: Duration::from_millis(800),
            stop_grace: SHORT,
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
        }
    }
    async fn start(&self, codex: bool) -> Result<Launch, LaunchError> {
        let harness = if codex {
            Harness::Codex {
                account_fingerprint: GOLDEN["pin"].as_str().unwrap(),
                clock: &self.clock,
            }
        } else {
            Harness::Claude {
                managed_settings_paths: Some(&[]),
            }
        };
        timeout(
            LIMIT,
            launch(&self.spec, harness, &self.env, self.observer.clone(), &self.stop),
        )
        .await
        .unwrap()
    }
    async fn run(&self, codex: bool) -> Outcome {
        finish(self.start(codex).await.unwrap()).await
    }
    fn trace(&self) -> Value {
        let trace = fs::read_to_string(self.home.join("trace"))
            .unwrap_or_default()
            .replace(self.home.to_str().unwrap(), "$HOME");
        Value::Array(trace.lines().map(|line| serde_json::from_str(line).unwrap()).collect())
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
    let result = timeout(LIMIT, launch.outcome()).await.unwrap().unwrap();
    gone(pid).await;
    result
}

async fn gone(pid: u32) {
    let pid = Pid::from_raw(i32::try_from(pid).unwrap()).unwrap();
    timeout(Duration::from_secs(1), async {
        while test_kill_process(pid) != Err(Errno::SRCH) {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

async fn compare(codex: bool) {
    let fixture = Fixture::new("success");
    let expected = &GOLDEN[if codex { "codex" } else { "claude" }];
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

async fn qualification_errors(modes: &[&str]) {
    for &mode in modes {
        let fixture = Fixture::new(mode);
        let error = fixture.start(mode != "flags").await.err().unwrap();
        assert_eq!(error.failure_reason(), GOLDEN["failures"][mode], "{mode}");
        if matches!(mode, "flags" | "config-race") {
            assert!(!fixture.home.join("leader").exists());
        }
        assert!(!fixture.trace().to_string().contains("turn/start"));
    }
}

#[tokio::test]
async fn qualification_precedes_generation() {
    qualification_errors(&["flags", "config-race", "hooks", "search", "docs", "provider", "mcp"]).await;
}

#[tokio::test]
async fn every_thread_policy_mismatch_prevents_generation() {
    qualification_errors(&["model", "thread-provider", "approval", "sandbox", "network", "effort"]).await;
}

#[tokio::test]
async fn account_and_capacity_refusals_prevent_generation() {
    qualification_errors(&["identity", "api", "credits", "included", "alias", "exhausted"]).await;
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

fn compare_failure(mode: &str, outcome: &Outcome) {
    let expected = &GOLDEN["outcomes"][mode];
    assert_eq!(json!(outcome.kind), expected["kind"], "{mode}");
    assert_eq!(json!(outcome.result_kind), expected["resultKind"], "{mode}");
    assert!(json!(outcome.failure_reason) == expected["failureReason"], "{mode}");
}

#[tokio::test]
async fn error_subtypes_and_server_errors_cannot_echo_private_text() {
    for codex in [false, true] {
        let f = Fixture::new(if codex { "fail" } else { "error" });
        let outcome = f.run(codex).await;
        assert_eq!(outcome.kind, Kind::Failed);
        compare_failure(if codex { "fail" } else { "error" }, &outcome);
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
    for mode in ["hang", "closed", "dead"] {
        let mut f = Fixture::new(mode);
        f.spec.limits.timeout = SHORT;
        let outcome = f.run(false).await;
        if mode == "dead" {
            assert_eq!(outcome.exit_code, Some(7));
            assert_eq!(
                outcome.failure_reason.as_deref(),
                Some("exit 7 without a result message")
            );
        } else {
            assert_eq!(outcome.result_kind, ResultKind::Timeout);
            assert_eq!(
                outcome.failure_reason.as_deref(),
                Some("timed out after 0 s; the process was terminated")
            );
        }
    }
}
#[tokio::test]
async fn codex_lost_contact_cannot_confirm_interruption() {
    for mode in ["hang", "closed", "dead", "lost"] {
        let mut f = Fixture::new(mode);
        f.spec.limits.timeout = SHORT;
        let outcome = f.run(true).await;
        assert_eq!(outcome.kind, Kind::Lost);
        match mode {
            "hang" => assert_eq!(
                outcome.failure_reason.as_deref(),
                Some("Codex stop requested without a confirmed interrupted turn; reservation retained")
            ),
            "closed" => compare_failure("dead", &outcome),
            _ => compare_failure(mode, &outcome),
        }
        assert!(!outcome.codex.unwrap().stop_confirmed);
        if mode == "lost" {
            assert!(outcome.result_excerpt.is_some());
        }
    }
}

#[tokio::test]
async fn endless_output_including_one_long_line_is_bounded() {
    for mode in ["overflow", "line"] {
        for codex in [false, true] {
            let mut f = Fixture::new(mode);
            f.spec.limits.output_bytes = 32 * 1024;
            let outcome = f.run(codex).await;
            if codex {
                assert_eq!(outcome.kind, Kind::Lost);
            } else {
                assert_eq!(
                    outcome.failure_reason.as_deref(),
                    Some("stdout exceeded 32768 bytes; the process was terminated")
                );
            }
        }
    }
}

#[tokio::test]
async fn inherited_output_cannot_leave_a_grandchild_running() {
    for codex in [false, true] {
        let f = Fixture::new("descendant");
        let outcome = f.run(codex).await;
        assert_eq!(outcome.kind, Kind::Finished);
        gone(fs::read_to_string(f.home.join("pid")).unwrap().parse().unwrap()).await;
    }
}

#[tokio::test]
async fn cancellation_during_startup_reaps_the_server() {
    let f = Fixture::new("startup");
    let cancel = async {
        while f.home.join("leader").metadata().ok().is_none_or(|m| m.len() == 0) {
            sleep(Duration::from_millis(5)).await;
        }
        f.stop.cancel();
    };
    let (result, ()) = timeout(LIMIT, async { tokio::join!(f.start(true), cancel) })
        .await
        .unwrap();
    assert!(matches!(result, Err(LaunchError::Cancelled)));
    gone(fs::read_to_string(f.home.join("leader")).unwrap().parse().unwrap()).await;
    assert!(!f.trace().to_string().contains("turn/start"));
}

#[tokio::test]
async fn repeated_termination_before_and_after_the_ack_sends_one_interrupt() {
    for mode in ["early", "wait", "unconfirmed", "stop-lost"] {
        let f = Fixture::new(mode);
        let launch = f.start(true).await.unwrap();
        if mode != "early" {
            timeout(SHORT, f.observer.turn.notified()).await.unwrap();
        }
        launch.terminate();
        launch.terminate();
        let outcome = finish(launch).await;
        assert!(outcome.result_excerpt.as_deref() == Some("partial"));
        let confirmed = matches!(mode, "early" | "wait");
        let reason = match mode {
            "stop-lost" => GOLDEN["outcomes"][mode]["failureReason"].as_str().unwrap(),
            "unconfirmed" => "Codex stop requested without a confirmed interrupted turn; reservation retained",
            _ => "Codex confirmed this turn interrupted; descendant termination is not asserted",
        };
        assert_eq!(outcome.failure_reason.as_deref(), Some(reason));
        assert_eq!(outcome.codex.unwrap().stop_confirmed, confirmed);
        assert_eq!(outcome.kind, if !confirmed { Kind::Lost } else { Kind::Failed });
        assert_eq!(f.trace().to_string().matches("turn/interrupt").count(), 1);
    }
}

#[tokio::test]
async fn claude_shutdown_preserves_init_and_first_stop_reason() {
    let f = Fixture::new("hang");
    let launch = f.start(false).await.unwrap();
    timeout(SHORT, f.observer.init.notified()).await.unwrap();
    timeout(SHORT, f.observer.heartbeat.notified()).await.unwrap();
    launch.terminate();
    launch.terminate();
    let outcome = finish(launch).await;
    assert!(outcome.native_session_id.is_some());
    assert!(outcome.failure_reason.as_deref() == Some("terminated by the engine"));
}

#[tokio::test]
async fn deadline_tool_use_reroute_or_credit_change_interrupts_the_turn() {
    for mode in ["wait", "tool", "reroute", "quota"] {
        let mut f = Fixture::new(mode);
        f.spec.limits.timeout = SHORT;
        let outcome = f.run(true).await;
        assert_eq!(
            outcome.result_kind,
            if mode == "wait" {
                ResultKind::Timeout
            } else {
                ResultKind::Error
            }
        );
        if mode == "wait" {
            assert_eq!(
                outcome.failure_reason.as_deref(),
                Some("Codex confirmed this turn interrupted; descendant termination is not asserted")
            );
        } else {
            compare_failure(mode, &outcome);
        }
        assert!(outcome.codex.unwrap().stop_confirmed);
        assert!(outcome.result_excerpt.is_some());
    }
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
    assert!(resolve_checkout(Path::new("repo"), &targets, &f.env).await.is_err());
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
    assert!(resolve_checkout(&bare, &targets, &f.env).await.is_err());
}

#[tokio::test]
async fn unknown_remote_aliases_keep_the_owner_list_partial() {
    let f = Fixture::new("success");
    let accounts = [("example", "user")];
    let facts = checkout_facts(f.repo(), &accounts, &f.env).await;
    assert_eq!(facts.github_account.value.as_deref(), Some("user"));
    assert_eq!(facts.repositories.value.unwrap(), ["Example/Fixture"]);
    assert_eq!(facts.git_author_email.value.as_deref(), Some("author@example.invalid"));
    let config = f.repo().join(".git/config");
    let mut text = fs::read_to_string(&config).unwrap();
    text.push_str("[remote \"alias\"]\nurl = git@github-work:example/other.git\n[remote \"web\"]\nurl = https://github.com:443/example/Fixture.git\n");
    fs::write(config, text).unwrap();
    let facts = checkout_facts(f.repo(), &accounts, &f.env).await;
    assert_eq!(facts.github_owners.provenance, "partial");
    assert_eq!(facts.github_owners.value.unwrap().len(), 1);
    assert!(facts.github_account.value.is_none());
    assert!(!facts.repositories.source.contains("github-work"));
}

#[tokio::test]
async fn frozen_history_survives_a_branch_move_before_launch() {
    let mut f = Fixture::new("success");
    let root = freeze(f.repo(), Revision::Commit("HEAD~1"), &f.env).await.unwrap();
    assert_eq!(root.base, Base::EmptyTree);
    let range = freeze(
        f.repo(),
        Revision::Range {
            base: "HEAD~1",
            head: "main",
        },
        &f.env,
    )
    .await
    .unwrap();
    assert_eq!(range.commit_count, 1);
    let prepared = prepare_scope(f.repo(), &f.env, Some(&range), PatchLimits::default())
        .await
        .unwrap();
    assert_eq!(prepared.scope.base, Base::RangeBase);
    for revision in [
        Revision::Commit("--help"),
        Revision::Commit("a b"),
        Revision::Range {
            base: "main",
            head: "HEAD~1",
        },
        Revision::Range {
            base: "HEAD",
            head: "HEAD",
        },
    ] {
        assert!(freeze(f.repo(), revision, &f.env).await.is_err());
    }
    f.spec.revision = Some(freeze(f.repo(), Revision::Commit("main"), &f.env).await.unwrap());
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
    executable(
        &f.home.join("git"),
        &format!(
            r#"#!/bin/sh
for arg in "$@"; do
 if [ "$arg" = status ]; then printf '%s\n' '{}' > .git/refs/heads/main; fi
done
exec /usr/bin/git "$@"
"#,
            GOLDEN["base"].as_str().unwrap()
        ),
    );
    f.env = f.env.with("PATH", format!("{}:/usr/bin:/bin", f.home.display()));
    assert_eq!(
        f.prepare().await.err().unwrap().to_string(),
        format!(
            "HEAD moved from {} to {} while the review was prepared; start the review again",
            GOLDEN["head"].as_str().unwrap(),
            GOLDEN["base"].as_str().unwrap()
        )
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
    let script = f.home.join("trap");
    executable(&script, "#!/bin/sh\ntouch \"$HOME/invoked\"\nexit 1\n");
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
            script.display()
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
    executable(
        &f.home.join("ps"),
        "#!/bin/sh\n[ \"$*\" = '-axww -o pid=,command=' ] || exit 1\n/bin/cat \"$HOME/processes\"\n",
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
        assert_eq!(outcome.kind, Kind::Lost);
        assert_eq!(outcome.num_turns, Some(0));
        compare_failure(mode, &outcome);
        assert_eq!(f.trace().to_string().matches("turn/start").count(), 1);
    }
}

#[tokio::test]
async fn dropping_a_launch_leaves_no_client() {
    for codex in [false, true] {
        let f = Fixture::new(if codex { "wait" } else { "hang" });
        let launch = f.start(codex).await.unwrap();
        timeout(SHORT, f.observer.init.notified()).await.unwrap();
        let pid = launch.pid;
        drop(launch);
        gone(pid).await;
    }
}

#[tokio::test]
async fn a_slow_turn_recorder_cannot_prevent_a_stop() {
    struct Busy;
    impl Events for Busy {
        async fn record(&self, event: Event) -> bool {
            if matches!(event, Event::Turn(_) | Event::Heartbeat) {
                std::future::pending::<()>().await;
            }
            true
        }
    }

    let f = Fixture::new("wait");
    let harness = Harness::Codex {
        account_fingerprint: GOLDEN["pin"].as_str().unwrap(),
        clock: &f.clock,
    };
    let launch = launch(&f.spec, harness, &f.env, Busy, &f.stop).await.unwrap();
    launch.terminate();
    let outcome = finish(launch).await;
    assert!(outcome.codex.unwrap().stop_confirmed);
}

#[tokio::test]
async fn an_expired_window_refuses_generation() {
    let mut f = Fixture::new("success");
    f.clock = Clock::frozen(jiff::Timestamp::from_second(4_102_444_800).unwrap());
    assert!(matches!(
        f.start(true).await,
        Err(LaunchError::CapacityUnavailable(CapacityReason::UnknownCapacity))
    ));
    assert!(!f.trace().to_string().contains("turn/start"));
}

#[tokio::test]
async fn a_result_received_before_shutdown_is_retained_even_if_the_client_stays_alive() {
    let f = Fixture::new("reported");
    let launch = f.start(false).await.unwrap();
    timeout(SHORT, async {
        while !f.home.join("reported").exists() {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    launch.terminate();
    let outcome = finish(launch).await;
    assert_eq!(outcome.kind, Kind::Failed);
    assert_eq!(outcome.num_turns, Some(2));
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

#[tokio::test]
async fn codex_init_can_take_longer_than_a_request() {
    let mut f = Fixture::new("success");
    f.spec.limits.request = SHORT;
    f.observer.init_delay = Some(Duration::from_millis(450));
    assert_eq!(f.run(true).await.kind, Kind::Finished);
}

#[tokio::test]
async fn codex_init_must_succeed_and_can_be_cancelled() {
    for cancel in [true, false] {
        let mut f = Fixture::new("wait");
        f.observer.reject_init = true;
        f.observer.init_delay = cancel.then_some(LIMIT);
        let cancel_write = async {
            f.observer.init.notified().await;
            if cancel {
                f.stop.cancel();
            }
        };
        let (result, ()) = timeout(LIMIT, async { tokio::join!(f.start(true), cancel_write) })
            .await
            .unwrap();
        assert_eq!(
            result.err(),
            Some(if cancel {
                LaunchError::Cancelled
            } else {
                LaunchError::RecordFailed
            })
        );
        assert!(!f.trace().to_string().contains("turn/start"));
        gone(fs::read_to_string(f.home.join("leader")).unwrap().parse().unwrap()).await;
    }
}

#[tokio::test]
async fn codex_checks_capacity_again_after_recording_the_session() {
    let mut f = Fixture::new("crossed");
    f.clock = Clock::from_environment().unwrap();
    let reset = f.clock.now().as_millisecond() + 1000;
    fs::write(f.home.join("reset"), format!("{}.{:03}", reset / 1000, reset % 1000)).unwrap();
    f.observer.init_delay = Some(Duration::from_millis(1100));
    let error = f.start(true).await.err().unwrap();
    timeout(SHORT, f.observer.init.notified()).await.unwrap();
    assert_eq!(
        error.failure_reason(),
        "capacity-unavailable: Codex included usage is denied, unknown, stale or not attributable to the selected model (unknown-capacity); review was not generated; no credits or retry used"
    );
    assert!(!f.trace().to_string().contains("turn/start"));
}

#[tokio::test]
async fn stalled_heartbeat_does_not_block_claude_output() {
    let mut f = Fixture::new("heartbeat");
    f.observer.block_heartbeat = true;
    let outcome = f.run(false).await;
    timeout(SHORT, f.observer.heartbeat.notified()).await.unwrap();
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

#[tokio::test]
async fn unterminated_result_survives_slow_init_recording() {
    let mut f = Fixture::new("success");
    f.spec.limits.timeout = Duration::from_millis(3500);
    f.observer.init_delay = Some(Duration::from_millis(2150));
    let outcome = f.run(false).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
}

#[tokio::test]
async fn stop_after_exit_before_reaping_preserves_the_unterminated_result_and_ends_the_descendant() {
    use rustix::process::{WaitId, WaitIdOptions, waitid};
    let mut f = Fixture::new("descendant");
    f.observer.init_delay = Some(LIMIT);
    f.spec.limits.timeout = LIMIT;
    let launch = f.start(false).await.unwrap();
    timeout(SHORT, f.observer.init.notified()).await.unwrap();
    let pid = Pid::from_raw(i32::try_from(launch.pid).unwrap()).unwrap();
    let options = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
    timeout(SHORT, async {
        while waitid(WaitId::Pid(pid), options).unwrap().is_none() {
            sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    launch.terminate();
    let outcome = finish(launch).await;
    assert_eq!(outcome.kind, Kind::Finished);
    assert!(outcome.result_excerpt.as_deref() == Some("fixture result"));
    gone(fs::read_to_string(f.home.join("pid")).unwrap().parse().unwrap()).await;
}

#[tokio::test]
async fn a_live_codex_without_an_argv_marker_cannot_be_declared_absent() {
    use ai_usage_domain::executor::ExecutorHarness;
    let f = Fixture::new("wait");
    let launch = f.start(true).await.unwrap();
    timeout(SHORT, f.observer.turn.notified()).await.unwrap();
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
    executable(&f.home.join("client"), "#!/usr/bin/env node\n");
    executable(&f.repo().join("node"), "#!/bin/sh\ntouch \"$HOME/invoked\"\nexit 1\n");
    // Discard the script argument supplied by env to the synthetic interpreter.
    let script = include_str!("../../tests/golden/review-client.sh");
    executable(
        &f.home.join("node"),
        &script.replacen("#!/bin/sh", "#!/bin/sh\nshift", 1),
    );
    f.env = f.env.with("PATH", format!(".::bin:{}:/usr/bin:/bin", f.home.display()));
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
    executable(&filter, "#!/bin/sh\nsed 's/six/two/'\n");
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
    executable(&filter, "#!/bin/sh\necho 'private response' >&2\nexit 1\n");
    assert_eq!(
        f.prepare().await.err().unwrap().to_string(),
        "git status failed; whether the working tree matches the commit is unknown"
    );
}

#[tokio::test]
async fn range_refusals_distinguish_ancestry_empty_and_killed_git() {
    let mut f = Fixture::new("success");
    let head = GOLDEN["head"].as_str().unwrap();
    let base = GOLDEN["base"].as_str().unwrap();
    for (name, reason) in [
        ("HEAD~1", format!("main ({head}) is not an ancestor of HEAD~1 ({base})")),
        (
            "HEAD",
            format!("main and HEAD resolve to the same commit {head}; the range is empty"),
        ),
    ] {
        let error = freeze(
            f.repo(),
            Revision::Range {
                base: "main",
                head: name,
            },
            &f.env,
        )
        .await
        .err()
        .unwrap();
        assert_eq!(error.to_string(), reason);
    }
    executable(
        &f.home.join("git"),
        "#!/bin/sh\nfor arg; do if [ \"$arg\" = merge-base ]; then kill -KILL $$; fi; done\nexec /usr/bin/git \"$@\"\n",
    );
    f.env = f.env.with("PATH", format!("{}:/usr/bin:/bin", f.home.display()));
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
    executable(&program, "#!/bin/sh\nexit 0\n");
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
