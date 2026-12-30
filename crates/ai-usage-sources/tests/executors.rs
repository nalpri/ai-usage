//! The installed clients, observed as the TypeScript application observes them: `golden/make-executors.js` says what each
//! stand-in does, and what came of it there. No real client can be started: the `PATH` leads to the stand-ins alone, and
//! the home is a directory of the test.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::collections::BTreeMap;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use ai_usage_domain::executor::ExecutorObservation;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::executors::{
    CodexSignIn, ExecutorError, claude_account, codex_account, codex_sign_in, is_any_installed, observe,
};
use futures_util::future::join_all;
use rustix::process::{Pid, test_kill_process};
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const NOW: &str = "2026-07-15T10:00:00.000Z";
/// What the stand-ins say of a person, their organization or a failure.
const PRIVATE: [&str; 5] = ["example", "org-", "secret", "account-", "SEEN"];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    account: Account,
    behaviour: String,
    calls: Vec<String>,
    clients: Vec<String>,
    codex_account: FoundOut,
    codex_sign_in: FoundOut,
    /// The clients whose file is another one than the stand-in.
    #[serde(default)]
    files: BTreeMap<String, String>,
    name: String,
    /// `None` when the observations are not to be stored.
    observations: Option<Vec<Value>>,
    variables: BTreeMap<String, String>,
}

/// Who is signed in to Claude Code, and what was asked for that alone.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Account {
    account_fingerprint: Option<String>,
    calls: Vec<String>,
    evidence: String,
}

/// What one question to Codex found out, if anything, and what Codex was asked for it.
#[derive(Debug, Deserialize, PartialEq)]
struct FoundOut {
    calls: Vec<String>,
    found: Option<Value>,
}

impl Case {
    fn all() -> Vec<Self> {
        serde_json::from_str(include_str!("golden/executors.json")).unwrap()
    }

    /// Those of the questions right before a start. macOS gives a file that is no program to a shell, which `observe` shows too.
    fn asked_once_more() -> impl Iterator<Item = Self> {
        let cases = Self::all().into_iter();
        cases.filter(|case| case.files.is_empty() || !cfg!(target_os = "macos"))
    }

    fn machine(&self) -> Machine {
        let machine = Machine::new(&self.clients, &self.behaviour);
        for (name, file) in &self.files {
            std::fs::remove_file(machine.path("bin").join(name)).unwrap();
            machine.install(name, file);
        }
        machine
    }

    /// Nothing that a client says of a person is told.
    fn assert_nothing_private(&self, told: &str) {
        for private in PRIVATE {
            assert!(!told.contains(private), "{}: {told}", self.name);
        }
    }
}

struct Machine {
    root: TempDir,
}

impl Machine {
    fn new(clients: &[String], behaviour: &str) -> Self {
        let root = tempfile::tempdir().unwrap();
        let machine = Self { root };
        for directory in ["bin", "home"] {
            std::fs::create_dir(machine.path(directory)).unwrap();
        }
        for name in clients {
            machine.install(name, "client");
        }
        std::fs::write(machine.path("home/behaviour"), behaviour).unwrap();
        let tools = std::env::var("PATH").unwrap();
        std::fs::write(machine.path("home/tools"), format!("PATH='{tools}'\n")).unwrap();
        machine
    }

    fn install(&self, name: &str, file: &str) {
        let files = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/clients");
        symlink(files.join(file), self.path("bin").join(name)).unwrap();
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }

    fn environment(&self, variables: &BTreeMap<String, String>) -> Environment {
        let root = self.root.path().to_str().unwrap();
        let environment = Environment::default()
            .with("HOME", self.path("home"))
            .with("PATH", self.path("bin"));
        variables.iter().fold(environment, |environment, (name, value)| {
            environment.with(name, value.replace("<root>", root))
        })
    }

    fn noted(&self, name: &str) -> Vec<String> {
        let root = self.root.path().to_str().unwrap();
        let text = std::fs::read_to_string(self.path("home").join(name)).unwrap_or_default();
        text.replace(root, "<root>").lines().map(str::to_owned).collect()
    }

    fn assert_nothing_is_left(&self, name: &str) {
        let deadline = Instant::now() + Duration::from_secs(5);
        for process in self.noted("processes") {
            let pid = Pid::from_raw(process.parse().unwrap()).unwrap();
            while test_kill_process(pid).is_ok() {
                assert!(Instant::now() < deadline, "a client is left: {name}");
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    }
}

/// The observation in the words of the golden file, without the date.
fn written(seen: &ExecutorObservation, root: &Path) -> Value {
    assert_eq!(seen.observed_at.to_string(), NOW);
    let mut written = json!({
        "authEvidence": seen.auth_evidence,
        "authMethod": seen.auth_method,
        "authState": seen.auth_state.as_str(),
        "binaryPath": seen.binary_path,
        "harness": seen.harness.as_str(),
        "machineId": seen.machine_id,
        "outcome": seen.outcome.as_str(),
        "version": seen.version,
    });
    if let Some(fingerprint) = &seen.account_fingerprint {
        written["accountFingerprint"] = fingerprint.as_str().into();
    }
    let text = written.to_string().replace(root.to_str().unwrap(), "<root>");
    serde_json::from_str(&text).unwrap()
}

async fn compare(case: Case) {
    let machine = case.machine();
    let environment = machine.environment(&case.variables);
    let has_client = case
        .clients
        .iter()
        .any(|client| client == "claude" || client == "codex");
    assert_eq!(is_any_installed(&environment), has_client, "{}", case.name);
    let clock = Clock::frozen(NOW.parse().unwrap());
    let seen = observe(&environment, "machine-one", &clock, &CancellationToken::new()).await;
    let seen = match seen {
        Err(error) => {
            assert_eq!(error, ExecutorError::Unsound, "{}", case.name);
            None
        }
        Ok(seen) => Some(
            seen.iter()
                .map(|seen| written(seen, machine.root.path()))
                .collect::<Vec<_>>(),
        ),
    };
    assert_eq!(seen, case.observations, "{}", case.name);
    case.assert_nothing_private(&format!("{seen:?}"));
    assert_eq!(machine.noted("calls"), case.calls, "{}", case.name);
    machine.assert_nothing_is_left(&case.name);
}

#[tokio::test]
async fn clients_are_observed_as_the_typescript_application_observes_them() {
    let cases = Case::all();
    assert!(cases.iter().any(|case| case.observations.is_none()));
    join_all(cases.into_iter().map(compare)).await;
}

async fn compare_account(case: Case) {
    let machine = case.machine();
    let seen = claude_account(&machine.environment(&case.variables)).await;
    case.assert_nothing_private(&format!("{seen:?}"));
    let seen = Account {
        account_fingerprint: seen.fingerprint,
        calls: machine.noted("calls"),
        evidence: seen.evidence,
    };
    assert_eq!(seen, case.account, "{}", case.name);
    machine.assert_nothing_is_left(&case.name);
}

/// It gets one question. Neither its version nor another client has a part in the answer.
#[tokio::test]
async fn claude_code_is_asked_who_is_signed_in_as_the_typescript_application_asks_it() {
    join_all(Case::asked_once_more().map(compare_account)).await;
}

async fn compare_codex(case: Case, asks_who: bool) {
    let machine = case.machine();
    let environment = machine.environment(&case.variables);
    let (seen, expected) = if asks_who {
        (codex_account(&environment).await, &case.codex_account)
    } else {
        (Some(codex_sign_in(&environment).await), &case.codex_sign_in)
    };
    case.assert_nothing_private(&format!("{seen:?}"));
    let written = |seen: CodexSignIn| {
        let mut written = json!({
            "authMethod": seen.method,
            "authState": seen.state.as_str(),
            "evidence": seen.evidence.replace(machine.root.path().to_str().unwrap(), "<root>"),
        });
        if asks_who {
            written["accountFingerprint"] = json!(seen.fingerprint);
        } else {
            assert_eq!(seen.fingerprint, None, "{}", case.name);
        }
        written
    };
    let seen = FoundOut {
        calls: machine.noted("calls"),
        found: seen.map(written),
    };
    assert_eq!(&seen, expected, "{}", case.name);
    machine.assert_nothing_is_left(&case.name);
}

/// The words of `codex login status` tell a key from a subscription. Nothing else is asked for that.
#[tokio::test]
async fn codex_is_asked_how_somebody_is_signed_in_as_the_typescript_application_asks_it() {
    let cases: Vec<Case> = Case::asked_once_more().collect();
    let has = |method: &str| {
        let named = |case: &&Case| case.codex_sign_in.found.as_ref().unwrap()["authMethod"] == method;
        cases.iter().any(|case| named(&case))
    };
    assert!(["api-key", "chatgpt", "access-token"].into_iter().all(has));
    join_all(cases.into_iter().map(|case| compare_codex(case, false))).await;
}

/// The app server alone is asked. That it does not say who it is differs from somebody else, and from nobody.
#[tokio::test]
async fn codex_is_asked_which_account_is_signed_in_as_the_typescript_application_asks_it() {
    let cases: Vec<Case> = Case::asked_once_more().collect();
    assert!(cases.iter().any(|case| case.codex_account.found.is_none()));
    join_all(cases.into_iter().map(|case| compare_codex(case, true))).await;
}

#[tokio::test]
async fn a_cancelled_observation_ends_its_client() {
    let hangs = |call: &str| {
        let rest = "*' --version') say 1.2 ;; *) exit 0 ;;";
        format!("case \"$(basename \"$0\") $*\" in '{call}') arrive; stay ;; {rest} esac")
    };
    for call in [
        "claude --version",
        "claude auth status",
        "codex login status",
        "codex app-server --stdio",
    ] {
        let machine = Machine::new(&["claude", "codex"].map(str::to_owned), &hangs(call));
        let environment = machine.environment(&BTreeMap::new());
        let cancellation = CancellationToken::new();
        let clock = Clock::frozen(NOW.parse().unwrap());
        let cancel = async {
            let deadline = Instant::now() + Duration::from_secs(60);
            while !machine.path("home/arrived").exists() {
                assert!(Instant::now() < deadline, "{call} was never asked");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            cancellation.cancel();
            Instant::now()
        };
        let (seen, cancelled_at) = tokio::join!(observe(&environment, "machine-one", &clock, &cancellation), cancel);
        assert_eq!(seen, Err(ExecutorError::Cancelled), "{call}");
        assert!(cancelled_at.elapsed() < Duration::from_secs(3), "{call}");
        machine.assert_nothing_is_left(call);
    }
}

/// An app server that never answers. It counts the seconds that it is waited for, and a machine that is slow lets it count
/// fewer.
fn counts_seconds() -> Machine {
    let counts = r#"while :; do echo >> "$HOME/seconds"; sleep 1; done"#;
    let behaviour = format!("case \"$1\" in app-server) {counts} ;; *) say 1.2 ;; esac");
    Machine::new(&["codex".to_owned()], &behaviour)
}

/// As long as the TypeScript application waits for each answer, and no longer.
#[tokio::test]
async fn a_client_has_five_seconds_for_an_answer() {
    let machine = counts_seconds();
    let environment = machine.environment(&BTreeMap::new());
    let clock = Clock::frozen(NOW.parse().unwrap());
    let started = Instant::now();
    let cancellation = CancellationToken::new();
    let observing = observe(&environment, "machine-one", &clock, &cancellation);
    // Without a limit it would wait for ever.
    let seen = tokio::time::timeout(Duration::from_secs(60), observing).await;
    assert!(matches!(seen, Ok(Ok(_))), "{seen:?}");
    assert!(started.elapsed() >= Duration::from_secs(5), "{:?}", started.elapsed());
    let seconds = machine.noted("seconds").len();
    assert!(seconds <= 7, "{seconds}");
}

/// The TypeScript application waits longer for the app server when a job is about to start.
#[tokio::test]
async fn codex_has_fifteen_seconds_to_name_the_account_of_a_job() {
    let machine = counts_seconds();
    let environment = machine.environment(&BTreeMap::new());
    let started = Instant::now();
    let seen = tokio::time::timeout(Duration::from_secs(60), codex_account(&environment)).await;
    assert_eq!(seen, Ok(None));
    assert!(started.elapsed() >= Duration::from_secs(15), "{:?}", started.elapsed());
    let seconds = machine.noted("seconds").len();
    assert!(seconds <= 17, "{seconds}");
}

/// The date is the one at which the client was looked for, before it was asked anything.
#[tokio::test]
async fn each_observation_has_the_date_at_which_it_began() {
    let names = ["claude", "codex"].map(str::to_owned);
    let behaviour = r#"case "$1" in --version) echo > "$HOME/$(basename "$0")"; sleep 0.5 ;; esac"#;
    let machine = Machine::new(&names, behaviour);
    let environment = machine.environment(&BTreeMap::new());
    let seen = observe(
        &environment,
        "machine-one",
        &Clock::from_environment().unwrap(),
        &CancellationToken::new(),
    )
    .await;
    let dates = seen.unwrap().into_iter().map(|seen| seen.observed_at.ms());
    let asked = names.map(|name| {
        let file = std::fs::metadata(machine.path("home").join(name)).unwrap();
        let asked_at = file.modified().unwrap().duration_since(UNIX_EPOCH).unwrap();
        i64::try_from(asked_at.as_millis()).unwrap()
    });
    let began: Vec<i64> = dates.collect();
    // The date of a file can be some milliseconds late.
    let is_before = |date: i64, asked_at: i64| date < asked_at + 100;
    assert!(
        is_before(began[0], asked[0]) && is_before(began[1], asked[1]),
        "{began:?} {asked:?}"
    );
    assert!(began[1] > asked[0], "{began:?} {asked:?}");
}

#[tokio::test]
async fn a_machine_without_a_name_has_no_observation() {
    let machine = Machine::new(&[], "");
    let environment = machine.environment(&BTreeMap::new());
    let clock = Clock::frozen(NOW.parse().unwrap());
    let seen = observe(&environment, " ", &clock, &CancellationToken::new()).await;
    assert_eq!(seen, Err(ExecutorError::Unsound));
}
