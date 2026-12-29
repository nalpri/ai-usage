//! Live quota readings, against programs that stand for the installed clients: `tests/clients/client`, which does what
//! each test writes. No real client can be started: the `PATH` leads to the stand-in alone, and the home is a directory
//! of the test.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::collections::{BTreeMap, HashSet};
use std::fs::Permissions;
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::reading::Reading;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::quota::QuotaErrorReason::{
    Aborted, AuthRequired, EmptyLimits, MalformedResult, Protocol, StartupFailure, Timeout, Unsupported,
};
use ai_usage_sources::quota::{LiveQuota, QuotaError, QuotaErrorReason, QuotaHost, QuotaReading};
use jiff::tz::TimeZone;
use rustix::process::{Pid, test_kill_process};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

/// The digest of the account of [`CODEX_ACCOUNT`], as the reference computes it.
const CODEX_SCOPE: &str = "8aa9c092ca26a272";
const CODEX_ACCOUNT: &str = r#"{"account":{"type":"chatgpt","email":"person@example.test","planType":"pro"}}"#;
const CODEX_LIMITS: &str = r#"{"accountId":"account-one","rateLimits":{"limitId":"codex","planType":"pro","primary":{"resetsAt":1784120400,"usedPercent":20,"windowDurationMins":300}}}"#;

struct Client {
    source: LiveQuota,
    home: TempDir,
    host: QuotaHost,
}

impl Client {
    /// Installs the stand-in under the name of a client. The behaviour is the rest of its script.
    fn new(source: LiveQuota, behaviour: &str) -> Self {
        let home = tempfile::tempdir().unwrap();
        let path = |name: &str| home.path().join(name);
        for directory in ["bin", "empty"] {
            std::fs::create_dir(path(directory)).unwrap();
        }
        let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/clients/client");
        for name in ["codex", "claude", "opencode"] {
            symlink(&program, path("bin").join(name)).unwrap();
        }
        std::fs::write(path("behaviour"), behaviour).unwrap();
        let tools = std::env::var("PATH").unwrap();
        std::fs::write(path("tools"), format!("PATH='{tools}'\n")).unwrap();
        let environment = Environment::default()
            .with("PATH", path("bin"))
            .with("HOME", home.path())
            .with("CODEX_HOME", path("codex-home"))
            .with("PROVIDER_API_KEY", "secret")
            .with("DEBUG", "1");
        let stand_in = path("bin").join(source.provider().key);
        assert_eq!(
            source.find_client(&environment),
            Some(stand_in),
            "the stand-in cannot be started"
        );
        let host = QuotaHost {
            environment,
            empty_directory: path("empty"),
        };
        Self { source, home, host }
    }

    async fn read_as(&self, reading: Reading) -> Result<QuotaReading, QuotaError> {
        let read = self.source.read(&self.host, reading, &CancellationToken::new()).await;
        self.is_gone(1).await;
        read
    }

    async fn read(&self) -> Result<QuotaReading, QuotaError> {
        self.read_as(reading()).await
    }

    fn noted(&self, name: &str) -> Vec<String> {
        let text = std::fs::read_to_string(self.home.path().join(name)).unwrap_or_default();
        text.lines().map(str::to_owned).collect()
    }

    /// The variables that the shell of the stand-in did not add.
    fn environment(&self) -> BTreeMap<String, String> {
        self.noted("environment")
            .iter()
            .filter_map(|line| line.split_once('='))
            .filter(|(name, _)| !["PWD", "OLDPWD", "SHLVL", "_"].contains(name))
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect()
    }

    /// Fails when one of this many processes was never there, or still is. The system reaps an orphan, and the runtime a
    /// client that nobody waits for, a moment later.
    async fn is_gone(&self, started: usize) {
        let processes = self.noted("processes");
        assert!(processes.len() >= started, "only {processes:?} were started");
        let deadline = Instant::now() + Duration::from_secs(5);
        for process in processes {
            let pid = Pid::from_raw(process.parse().unwrap()).unwrap();
            while test_kill_process(pid).is_ok() {
                assert!(Instant::now() < deadline, "the client left a process behind");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    }

    /// Waits until the client noted this many lines. One that never does fails the test.
    async fn has_noted(&self, name: &str, lines: usize) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while self.noted(name).len() < lines {
            assert!(Instant::now() < deadline, "the client noted no {name}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

fn reading() -> Reading {
    Reading {
        account_scope: None,
        machine_id: "machine-one".to_owned(),
        machine_label: Some("Machine one".to_owned()),
        observed_at: "2026-07-15T10:00:00Z".parse().unwrap(),
        time_zone: TimeZone::UTC,
    }
}

fn reason_of(read: Result<QuotaReading, QuotaError>) -> Option<QuotaErrorReason> {
    read.err().map(|error| error.reason)
}

/// A Codex client that shakes hands, then answers as told.
fn codex(account: &str, limits: &str) -> Client {
    let behaviour = format!(
        "ask; say '{{\"id\":1,\"result\":{{}}}}'; ask
        ask; say '{{\"id\":2,{account}}}'
        ask; say '{{\"id\":3,{limits}}}'
        ask"
    );
    Client::new(LiveQuota::Codex, &behaviour)
}

fn codex_answering(limits: &str) -> Client {
    codex(&format!("\"result\":{CODEX_ACCOUNT}"), &format!("\"result\":{limits}"))
}

#[tokio::test]
async fn codex_is_asked_what_the_reference_asks() {
    let client = codex_answering(CODEX_LIMITS);
    let read = client.read().await.unwrap();
    assert_eq!(client.noted("arguments"), ["app-server", "--stdio"]);
    // What the scenario `quota.provider-poll` of the verification harness records.
    assert_eq!(
        client.noted("requests"),
        [
            r#"{"id":1,"method":"initialize","params":{"clientInfo":{"name":"ai-usage","version":"0.1.0"},"capabilities":null}}"#,
            r#"{"method":"initialized"}"#,
            r#"{"id":2,"method":"account/read","params":{"refreshToken":false}}"#,
            r#"{"id":3,"method":"account/rateLimits/read","params":{}}"#,
        ]
    );
    let environment = client.environment();
    assert_eq!(environment.keys().collect::<Vec<_>>(), ["CODEX_HOME", "HOME", "PATH"]);
    // What `normalizeCodexAppServerQuotaObservation` makes of the same answer.
    assert_eq!(
        serde_json::to_value(&read.observation).unwrap(),
        json!({
            "accountScope": CODEX_SCOPE,
            "machineId": "machine-one",
            "machineLabel": "Machine one",
            "observedAt": "2026-07-15T10:00:00.000Z",
            "plan": "pro",
            "providerGeneratedAt": null,
            "providerKey": "codex",
            "providerLabel": "Codex",
            "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" },
            "state": "ok",
            "windows": [{
                "blocked": false,
                "group": "5h",
                "id": "codex:primary",
                "label": "5h",
                "limitSeconds": 18000,
                "remainingPercent": 80,
                "resetsAt": "2026-07-15T13:00:00.000Z",
                "scope": "provider",
                "usedPercent": 20,
            }],
        })
    );
}

#[tokio::test]
async fn codex_answers_for_the_account_that_was_asked_for() {
    let asked_for = |scope: &str| Reading {
        account_scope: Some(scope.to_owned()),
        ..reading()
    };
    let client = codex_answering(CODEX_LIMITS);
    let same = client.read_as(asked_for(CODEX_SCOPE)).await.unwrap();
    assert_eq!(same.observation.account_scope.as_deref(), Some(CODEX_SCOPE));
    let changed = client.read_as(asked_for("another-account")).await;
    assert_eq!(reason_of(changed), Some(AuthRequired));
}

#[tokio::test]
async fn codex_cannot_make_this_program_do_anything() {
    let client = Client::new(
        LiveQuota::Codex,
        &format!(
            "say '{{\"method\":\"notice\"}}'; say '{{\"id\":9,\"result\":\"of nobody\"}}'; say '{{}}'
            say '{{\"id\":\"a\",\"method\":\"item/commandExecution/requestApproval\",\"params\":{{}}}}'
            say '{{\"id\":1e400,\"method\":\"item/fileChange/requestApproval\"}}'
            say '{{\"id\":[-1e400],\"method\":\"item/tool/call\"}}'
            ask; ask; ask; ask; say '{{\"id\":1,\"result\":{{}}}}'; ask
            ask; say '{{\"id\":2,\"result\":{CODEX_ACCOUNT}}}'
            ask; say '{{\"id\":3,\"result\":{CODEX_LIMITS}}}'"
        ),
    );
    assert_eq!(client.read().await.unwrap().observation.state, QuotaState::Ok);
    assert_eq!(
        client.noted("requests")[1..4],
        [
            r#"{"id":"a","error":{"code":-32000,"message":"AI Usage does not authorize runtime requests"}}"#,
            r#"{"id":null,"error":{"code":-32000,"message":"AI Usage does not authorize runtime requests"}}"#,
            r#"{"id":[null],"error":{"code":-32000,"message":"AI Usage does not authorize runtime requests"}}"#,
        ]
    );
}

/// The request comes right before the last answer, which is all that this program waits for.
#[tokio::test]
async fn codex_is_refused_even_at_the_end() {
    let client = Client::new(
        LiveQuota::Codex,
        &format!(
            "trap '' TERM; ask; say '{{\"id\":1}}'; ask; ask; say '{{\"id\":2,\"result\":{CODEX_ACCOUNT}}}'; ask
            say '{{\"id\":\"late\",\"method\":\"item/commandExecution/requestApproval\"}}' > \"$HOME/both\"
            say '{{\"id\":3,\"result\":{CODEX_LIMITS}}}' >> \"$HOME/both\"
            cat \"$HOME/both\"; ask"
        ),
    );
    assert_eq!(client.read().await.unwrap().observation.state, QuotaState::Ok);
    let requests = client.noted("requests");
    assert_eq!(requests.len(), 5, "{requests:?}");
    assert!(requests[4].starts_with(r#"{"id":"late","error":"#), "{requests:?}");
}

#[tokio::test]
async fn codex_fails_with_the_reasons_of_the_reference() {
    let account = format!("\"result\":{CODEX_ACCOUNT}");
    let refused = r#""error":{"code":-32600,"message":"a detail that is personal"}"#;
    for (name, client, reason) in [
        ("signed out", codex(r#""result":{"account":null}"#, ""), AuthRequired),
        (
            "a key",
            codex(r#""result":{"account":{"type":"apiKey"}}"#, ""),
            AuthRequired,
        ),
        ("no account", codex(r#""result":{}"#, ""), Protocol),
        ("another account", codex(r#""result":{"account":[]}"#, ""), Protocol),
        ("a refusal", codex(refused, ""), Protocol),
        ("a refusal of the limits", codex(&account, refused), Protocol),
        ("no identity", codex_answering(r#"{"rateLimits":{}}"#), AuthRequired),
        (
            "no limits",
            codex_answering(r#"{"accountId":"account-one"}"#),
            MalformedResult,
        ),
        (
            "empty limits",
            codex_answering(r#"{"accountId":"account-one","rateLimits":{}}"#),
            EmptyLimits,
        ),
        (
            "a part",
            Client::new(LiveQuota::Codex, "printf '{\"id\":1,\"resu'"),
            Protocol,
        ),
        (
            "no JSON",
            Client::new(LiveQuota::Codex, "say 'Welcome to Codex'; ask"),
            Protocol,
        ),
        ("no object", Client::new(LiveQuota::Codex, "say '[1]'; ask"), Protocol),
        ("a number", Client::new(LiveQuota::Codex, "say 1e400; ask"), Protocol),
        (
            "a number for an account",
            codex(r#""result":{"account":1e400}"#, ""),
            Protocol,
        ),
        (
            "a number for the limits",
            codex_answering(r#"{"accountId":"account-one","rateLimits":1e400}"#),
            MalformedResult,
        ),
        (
            "a line that does not end",
            Client::new(
                LiveQuota::Codex,
                &format!(
                    "ask; say '{{\"id\":1}}'; ask; ask; say '{{\"id\":2,\"result\":{CODEX_ACCOUNT}}}'
                    ask; printf '%s' '{{\"id\":3,\"result\":{CODEX_LIMITS}}}'"
                ),
            ),
            Protocol,
        ),
        // `cat` writes a small file at once, so both arrive together.
        (
            "an answer before the question",
            Client::new(
                LiveQuota::Codex,
                &format!(
                    "ask; say '{{\"id\":1}}'; ask; ask
                    say '{{\"id\":2,\"result\":{CODEX_ACCOUNT}}}' > \"$HOME/both\"
                    say '{{\"id\":3,\"result\":{CODEX_LIMITS}}}' >> \"$HOME/both\"
                    cat \"$HOME/both\"; ask"
                ),
            ),
            Protocol,
        ),
        // The requests come with the second answer. Their refusals fill the pipe, and the third question waits behind them.
        (
            "an answer before the question left",
            Client::new(
                LiveQuota::Codex,
                &format!(
                    "ask; say '{{\"id\":1}}'; ask; ask; say '{{\"id\":2,\"result\":{CODEX_ACCOUNT}}}' > \"$HOME/both\"
                    yes '{{\"id\":1,\"method\":\"approve\"}}' | head -n 1500 >> \"$HOME/both\"; cat \"$HOME/both\"
                    sleep 0.3; say '{{\"id\":3,\"result\":{CODEX_LIMITS}}}'; sleep 0.3"
                ),
            ),
            Protocol,
        ),
        ("an end", Client::new(LiveQuota::Codex, "exit 0"), Protocol),
        ("a crash", Client::new(LiveQuota::Codex, "ask; kill -KILL $$"), Protocol),
        ("a flood", Client::new(LiveQuota::Codex, "yes '{}'"), Protocol),
        (
            "a flood in one line",
            Client::new(LiveQuota::Codex, "yes | tr -d '\\n'"),
            Protocol,
        ),
    ] {
        let error = client.read().await.unwrap_err();
        assert_eq!(error.reason, reason, "{name}: {error}");
        assert!(!error.message.contains("personal"), "{error}");
    }
}

#[tokio::test]
async fn a_client_that_is_not_installed_is_unsupported() {
    for source in LiveQuota::ALL {
        let mut client = Client::new(source, "exit 0");
        client.host.environment = client.host.environment.with("PATH", client.home.path().join("empty"));
        assert_eq!(source.find_client(&client.host.environment), None);
        let read = source.read(&client.host, reading(), &CancellationToken::new()).await;
        assert_eq!(reason_of(read), Some(Unsupported), "{source:?}");
    }
}

/// An installation leaves it like this for a moment.
#[tokio::test]
async fn a_client_whose_file_is_empty_is_unsupported() {
    for source in LiveQuota::ALL {
        let client = Client::new(source, "exit 0");
        let installed = client.home.path().join("bin").join(source.provider().key);
        std::fs::remove_file(&installed).unwrap();
        std::fs::write(&installed, "").unwrap();
        std::fs::set_permissions(&installed, Permissions::from_mode(0o755)).unwrap();
        assert_eq!(source.find_client(&client.host.environment), Some(installed));
        let read = source.read(&client.host, reading(), &CancellationToken::new()).await;
        assert_eq!(reason_of(read), Some(Unsupported), "{source:?}");
    }
}

/// A relative path would be a file of whatever directory the engine was started in.
#[tokio::test]
async fn a_client_can_be_named_but_not_by_a_relative_path() {
    for (source, variable) in [
        (LiveQuota::Codex, "AI_USAGE_CODEX_EXECUTABLE"),
        (LiveQuota::Claude, "AI_USAGE_CLAUDE_EXECUTABLE"),
    ] {
        let client = Client::new(source, "exit 0");
        let bin = client.home.path().join("bin");
        let found = |name: PathBuf| source.find_client(&client.host.environment.clone().with(variable, name));
        assert_eq!(found(bin.join("opencode")), Some(bin.join("opencode")));
        assert_eq!(found("opencode".into()), Some(bin.join("opencode")));
        assert_eq!(found("./opencode".into()), None);
        assert_eq!(found("bin/opencode".into()), None);
        assert_eq!(found(PathBuf::new()), None);
    }
}

const STUBBORN: &str = "trap '' TERM; leave_behind; stay";

impl Client {
    /// Reads until the deadline, without waiting for it: once the client noted this many lines, the clock leaps to the
    /// next deadline whenever nothing else happens. Gives the seconds that seem to have passed as well.
    async fn read_to_the_deadline(&self, name: &str, lines: usize) -> (Option<QuotaErrorReason>, u64) {
        let cancellation = CancellationToken::new();
        let started = tokio::time::Instant::now();
        let (read, ()) = tokio::join!(self.source.read(&self.host, reading(), &cancellation), async {
            self.has_noted(name, lines).await;
            tokio::time::pause();
        });
        (reason_of(read), started.elapsed().as_secs())
    }
}

#[tokio::test]
async fn codex_that_says_nothing_is_given_up() {
    let client = Client::new(LiveQuota::Codex, STUBBORN);
    let (reason, seconds) = client.read_to_the_deadline("processes", 2).await;
    assert_eq!(reason, Some(Timeout));
    assert!((15..18).contains(&seconds), "{seconds}");
    client.is_gone(2).await;
}

#[tokio::test]
async fn claude_that_says_nothing_is_given_up() {
    let client = Client::new(LiveQuota::Claude, STUBBORN);
    let (reason, seconds) = client.read_to_the_deadline("processes", 2).await;
    assert_eq!(reason, Some(Timeout));
    assert!((8..12).contains(&seconds), "{seconds}");
    client.is_gone(2).await;
}

#[tokio::test]
async fn opencode_that_says_nothing_is_given_up() {
    let client = Client::new(LiveQuota::OpenCode, STUBBORN);
    let (reason, seconds) = client.read_to_the_deadline("processes", 2).await;
    assert_eq!(reason, Some(Timeout));
    assert!((25..27).contains(&seconds), "{seconds}");
    client.is_gone(2).await;
}

/// The refusal of a request repeats its id, so a client can have this program write more than a pipe holds.
#[tokio::test]
async fn codex_that_stops_reading_is_given_up() {
    let client = Client::new(
        LiveQuota::Codex,
        "ask; long=$(head -c 200000 /dev/zero | tr '\\0' x)
        say \"{\\\"id\\\":\\\"$long\\\",\\\"method\\\":\\\"approve\\\"}\"
        say '{\"id\":1,\"result\":{}}'; arrive; stay",
    );
    let (reason, seconds) = client.read_to_the_deadline("arrived", 1).await;
    assert_eq!(reason, Some(Timeout));
    assert!((15..32).contains(&seconds), "{seconds}");
    client.is_gone(1).await;
}

#[tokio::test]
async fn claude_that_stops_reading_is_given_up() {
    let client = Client::new(
        LiveQuota::Claude,
        "ask; long=$(head -c 200000 /dev/zero | tr '\\0' x)
        say \"{\\\"type\\\":\\\"control_request\\\",\\\"request_id\\\":\\\"$long\\\"}\"
        arrive; stay",
    );
    let (reason, seconds) = client.read_to_the_deadline("arrived", 1).await;
    assert_eq!(reason, Some(Timeout));
    assert!((8..12).contains(&seconds), "{seconds}");
    client.is_gone(1).await;
}

#[tokio::test]
async fn a_cancelled_reading_ends_its_client() {
    for source in LiveQuota::ALL {
        let client = Client::new(source, STUBBORN);
        let cancellation = CancellationToken::new();
        let (read, ()) = tokio::join!(source.read(&client.host, reading(), &cancellation), async {
            client.has_noted("processes", 2).await;
            cancellation.cancel();
        });
        assert_eq!(reason_of(read), Some(Aborted), "{source:?}");
        client.is_gone(2).await;

        let read = source.read(&client.host, reading(), &cancellation).await;
        assert_eq!(reason_of(read), Some(Aborted), "{source:?}");
        assert_eq!(client.noted("processes").len(), 2, "{source:?} was started again");
    }
}

/// The client answered, and takes its time to end. It is ready for the request to end before it gives its last answer.
#[tokio::test]
async fn a_reading_that_is_cancelled_at_the_end_has_no_result() {
    let ready = "trap 'arrive; sleep 5' TERM;";
    let lingers = "while [ -d \"$HOME\" ]; do sleep 0.05; done";
    let codex = format!(
        "{ready} ask; say '{{\"id\":1}}'; ask; ask; say '{{\"id\":2,\"result\":{CODEX_ACCOUNT}}}'
        ask; say '{{\"id\":3,\"result\":{CODEX_LIMITS}}}'; {lingers}"
    );
    let claude = format!("{ready} {} {lingers}", claude_answers("{}", CLAUDE_LIMITS));
    for (source, behaviour) in [(LiveQuota::Codex, codex), (LiveQuota::Claude, claude)] {
        let client = Client::new(source, &behaviour);
        let cancellation = CancellationToken::new();
        let (read, ()) = tokio::join!(source.read(&client.host, reading(), &cancellation), async {
            client.has_noted("arrived", 1).await;
            cancellation.cancel();
        });
        assert_eq!(reason_of(read), Some(Aborted), "{source:?}");
        client.is_gone(1).await;
    }
}

/// A reading that nobody waits for any more is dropped where it is.
#[tokio::test]
async fn a_dropped_reading_ends_its_client() {
    for source in LiveQuota::ALL {
        let client = Client::new(source, STUBBORN);
        let cancellation = CancellationToken::new();
        tokio::select! {
            read = source.read(&client.host, reading(), &cancellation) => panic!("{read:?}"),
            () = client.has_noted("processes", 2) => {}
        }
        client.is_gone(2).await;
    }
}

/// What JavaScript reads and `serde_json` does not, in members that nobody looks at.
#[tokio::test]
async fn a_text_that_was_cut_does_not_spoil_an_answer() {
    let odd = r#""title":"cut \ud83d","size":1e400"#;
    let with = |answer: &str| answer.replacen('{', &format!("{{{odd},"), 1);
    let clients = [
        codex_answering(&with(CODEX_LIMITS)),
        claude(
            &with(r#""account":{}}"#.replacen('"', "{\"", 1).as_str()),
            &with(CLAUDE_LIMITS),
        ),
        Client::new(
            LiveQuota::OpenCode,
            &format!("printf '\\357\\273\\277'; say '{}'", with(OPENCODE_ANSWER)),
        ),
    ];
    for client in clients {
        let read = client.read().await.unwrap();
        assert_eq!(read.observation.state, QuotaState::Ok, "{:?}", client.source);
    }
}

#[tokio::test]
async fn a_machine_without_a_name_has_no_reading() {
    for (client, reason) in [
        (codex_answering(CODEX_LIMITS), MalformedResult),
        (claude("{}", CLAUDE_LIMITS), Protocol),
        (
            Client::new(LiveQuota::OpenCode, &format!("say '{OPENCODE_ANSWER}'")),
            MalformedResult,
        ),
    ] {
        let nameless = Reading {
            machine_id: " \t".to_owned(),
            ..reading()
        };
        assert_eq!(
            reason_of(client.read_as(nameless).await),
            Some(reason),
            "{:?}",
            client.source
        );
    }
}

/// A Claude client that has heard both questions before it answers the first: it need not answer one to get the other.
fn claude_answers(handshake: &str, usage: &str) -> String {
    format!(
        "ask; handshake=$id; ask; usage=$id
        answer \"$handshake\" success '{handshake}'; answer \"$usage\" success '{usage}'; ask;"
    )
}

/// The same, which then waits for its input to be closed.
fn claude(handshake: &str, usage: &str) -> Client {
    let answers = claude_answers(handshake, usage);
    Client::new(
        LiveQuota::Claude,
        &format!("{answers} answer \"$id\" success '{{}}'; ask"),
    )
}

const CLAUDE_LIMITS: &str = r#"{"subscription_type":"max","rate_limits_available":true,"rate_limits":{"limits":[{"kind":"session","group":"session","percent":42,"severity":"normal","resets_at":"2026-07-15T13:00:00Z","scope":null,"is_active":true}]}}"#;

#[tokio::test]
async fn claude_is_asked_what_the_reference_asks() {
    let client = claude(r#"{"account":{},"claude_code_version":"9.9.9"}"#, CLAUDE_LIMITS);
    let read = client.read().await.unwrap();
    // Taken from the library of the vendor, version 0.3.308, with the options of the reference and a stand-in like this
    // one.
    assert_eq!(
        client.noted("arguments"),
        [
            "--output-format",
            "stream-json",
            "--verbose",
            "--input-format",
            "stream-json",
            "--tools=",
            "--setting-sources=",
            "--strict-mcp-config",
            "--permission-mode=dontAsk",
            "--no-session-persistence",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ]
    );
    let mut ids = HashSet::new();
    let requests = client.noted("requests").into_iter().map(|request| {
        let mut request: Value = serde_json::from_str(&request).unwrap();
        ids.insert(request["request_id"].take().as_str().unwrap().to_owned());
        request.to_string()
    });
    assert_eq!(
        requests.collect::<Vec<_>>(),
        [
            r#"{"request_id":null,"type":"control_request","request":{"subtype":"initialize","hooks":{},"systemPrompt":[""],"agents":{},"skills":[]}}"#,
            r#"{"request_id":null,"type":"control_request","request":{"subtype":"get_usage","skip_behaviors":true}}"#,
            r#"{"request_id":null,"type":"control_request","request":{"subtype":"interrupt"}}"#,
        ]
    );
    assert_eq!(ids.len(), 3);
    let environment = client.environment();
    assert_eq!(
        environment.keys().collect::<Vec<_>>(),
        [
            "CLAUDE_CODE_STARTUP_FAILURE_RESULTS",
            "CODEX_HOME",
            "HOME",
            "PATH",
            "PROVIDER_API_KEY"
        ]
    );
    let empty = client.host.empty_directory.canonicalize().unwrap();
    assert_eq!(client.noted("directory"), [empty.to_str().unwrap()]);

    assert_eq!(read.client_version.as_deref(), Some("9.9.9"));
    let observation = read.observation;
    assert_eq!(observation.state, QuotaState::Ok);
    assert_eq!(observation.plan.as_deref(), Some("max"));
    let windows: Vec<_> = observation
        .windows
        .iter()
        .map(|window| (window.label.as_str(), window.used_percent))
        .collect();
    assert_eq!(windows, [("5h", Some(42.0))]);
}

/// An interface that the vendor may change at any time: what cannot be read is a reading without a window.
#[tokio::test]
async fn claude_may_answer_without_limits() {
    let signed_out = r#"{"account":{"tokenSource":"none","apiProvider":"firstParty"}}"#;
    let none = r#"{"subscription_type":null,"rate_limits_available":false,"rate_limits":null}"#;
    for (handshake, usage, state) in [
        (signed_out, none, QuotaState::AuthRequired),
        ("{}", none, QuotaState::Unsupported),
        ("null", "\"another shape\"", QuotaState::Unsupported),
        ("1e400", "1e400", QuotaState::Unsupported),
        (
            r#"{"account":1e400}"#,
            r#"{"rate_limits":1e400}"#,
            QuotaState::Unsupported,
        ),
        (
            "{}",
            r#"{"rate_limits":{"limits":[{"renamed":1}]}}"#,
            QuotaState::Unsupported,
        ),
    ] {
        let read = claude(handshake, usage).read().await.unwrap();
        assert_eq!(read.observation.state, state, "{usage}");
        assert_eq!(read.observation.windows, []);
        assert_eq!(read.client_version, None);
    }
}

#[tokio::test]
async fn claude_writes_its_diagnostics_when_it_is_asked_to() {
    for (asked, debug) in [("true", Some("1")), (" YES ", Some("1")), ("0", None), ("", None)] {
        let mut client = claude("{}", CLAUDE_LIMITS);
        client.host.environment = client.host.environment.with("DEBUG_CLAUDE_AGENT_SDK", asked);
        client.read().await.unwrap();
        let environment = client.environment();
        assert_eq!(environment.get("DEBUG").map(String::as_str), debug, "{asked:?}");
    }
}

/// Each line but the last ones is one that the library of the vendor passes over.
#[tokio::test]
async fn claude_can_be_slow_and_talkative_and_gets_nothing_else() {
    let behaviour = format!(
        "say 'a diagnostic'; say ''; say '[1]'; say '5'; say 1e400; say '{{}}'; say '{{\"type\":\"system\"}}'
        say '{{\"type\":\"result\"}}'; say '{{\"type\":\"control_response\",\"response\":{{}}}}'; printf '\\377\\n'
        say '{{\"type\":\"control_request\",\"request_id\":\"theirs\",\"request\":{{\"subtype\":\"can_use_tool\"}}}}'
        say '{{\"type\":\"control_request\",\"request_id\":1e400}}'
        say '{{\"type\":\"control_request\",\"request_id\":[-1e400]}}'
        answer 1 success null; answer 2 success null; say '{{\"type\":\"result\",\"is_error\":true,\"errors\":[\"one\"]}}'
        ask; handshake=$id; ask; usage=$id; ask; ask; ask; sleep 0.2; answer nobody success '{{}}'
        printf '{{\"type\":\"control_response\",\"response\":'; sleep 0.2
        say '{{\"subtype\":\"success\",\"request_id\":\"'\"$usage\"'\",\"response\":{CLAUDE_LIMITS}}}}}'
        say '{{\"type\":\"result\",\"startup_failure_reason\":\"proxy_invalid\"}}'; answer \"$usage\" error null
        answer \"$handshake\" success '{{}}'; leave_behind; exit 0"
    );
    let client = Client::new(LiveQuota::Claude, &behaviour);
    assert_eq!(client.read().await.unwrap().observation.state, QuotaState::Ok);
    client.is_gone(2).await;
    assert_eq!(
        client.noted("requests")[2..5],
        [
            r#"{"type":"control_response","response":{"subtype":"error","request_id":"theirs","error":"AI Usage answers no request."}}"#,
            r#"{"type":"control_response","response":{"subtype":"error","request_id":null,"error":"AI Usage answers no request."}}"#,
            r#"{"type":"control_response","response":{"subtype":"error","request_id":[null],"error":"AI Usage answers no request."}}"#,
        ]
    );
}

/// The library of the vendor reads a last line without its end, and the one of Codex is not read.
#[tokio::test]
async fn claude_may_leave_out_the_last_line_break() {
    // The shell drops the line break at the end of `$(…)`.
    let behaviour = format!(
        "ask; handshake=$id; ask; answer \"$handshake\" success '{{}}'
        printf '%s' \"$(answer \"$id\" success '{CLAUDE_LIMITS}')\"; exit 0"
    );
    let read = Client::new(LiveQuota::Claude, &behaviour).read().await.unwrap();
    assert_eq!(read.observation.state, QuotaState::Ok);

    let refusal = r#"{"type":"result","is_error":true,"errors":[],"startup_failure_reason":"org_pin_mismatch"}"#;
    let client = Client::new(LiveQuota::Claude, &format!("printf '%s' '{refusal}'; exit 1"));
    assert_eq!(reason_of(client.read().await), Some(AuthRequired));
}

/// What the collector of the reference makes of the same lines, with the library of the vendor.
#[tokio::test]
async fn claude_fails_with_the_reasons_of_the_reference() {
    let refusal = |reason: &str| {
        let result = format!(r#"{{"type":"result","is_error":true,"errors":[],"startup_failure_reason":{reason}}}"#);
        format!("say '{result}'; exit 1")
    };
    // The library fails on it before anybody can read the reason.
    let unreadable = |errors: &str| {
        let result = r#"{"type":"result","is_error":true,"startup_failure_reason":"org_pin_mismatch""#;
        format!("say '{result}{errors}}}'; ask; ask; ask")
    };
    let both = "ask; handshake=$id; ask; usage=$id;";
    let handshake = format!("{both} answer \"$handshake\" success '{{}}';");
    for (behaviour, reason, startup_refusal) in [
        (
            refusal("\"cli_version_too_old\""),
            Unsupported,
            Some("cli_version_too_old"),
        ),
        (refusal("\"org_pin_mismatch\""), AuthRequired, Some("org_pin_mismatch")),
        (refusal("\"proxy_invalid\""), StartupFailure, Some("proxy_invalid")),
        (refusal("\"of a later version\""), StartupFailure, None),
        (refusal("null"), StartupFailure, None),
        (
            format!(
                "{both} answer \"$handshake\" error null; {}",
                refusal("\"proxy_invalid\"")
            ),
            StartupFailure,
            Some("proxy_invalid"),
        ),
        (unreadable(""), Protocol, None),
        (unreadable(r#","errors":"one""#), Protocol, None),
        (unreadable(r#","errors":[1]"#), Protocol, None),
        ("echo personal >&2; exit 1".to_owned(), Protocol, None),
        ("exit 0".to_owned(), Protocol, None),
        (format!("{handshake} exit 0"), Protocol, None),
        (
            format!("{both} answer \"$usage\" success '{{}}'; exit 0"),
            Protocol,
            None,
        ),
        (format!("{handshake} kill -KILL $$"), Protocol, None),
        (
            format!("{handshake} printf '{{\"type\":\"control_resp'"),
            Protocol,
            None,
        ),
        (
            format!("{both} answer \"$handshake\" error null; answer \"$usage\" success '{{}}'; ask"),
            Protocol,
            None,
        ),
        (format!("{both} answer \"$usage\" error null; ask"), Protocol, None),
        (format!("{both} answer \"$usage\" other null; ask"), Protocol, None),
        ("say null; ask; ask; ask".to_owned(), Protocol, None),
        (
            "say '{\"type\":\"control_response\"}'; ask; ask; ask".to_owned(),
            Protocol,
            None,
        ),
        ("yes".to_owned(), Protocol, None),
        ("yes | tr -d '\\n'".to_owned(), Protocol, None),
    ] {
        let error = Client::new(LiveQuota::Claude, &behaviour).read().await.unwrap_err();
        assert_eq!(
            (error.reason, error.startup_refusal),
            (reason, startup_refusal),
            "{behaviour}"
        );
        assert!(!error.message.contains("personal"), "{error}");
    }
}

const OPENCODE_ANSWER: &str = r#"{"location":{},"data":{"workspace":{"id":"workspace-one","name":"One"},"go":{"rolling":{"percent":12.5,"limited":false,"resetsAt":1784120400000}},"budgets":[]}}"#;

#[tokio::test]
async fn opencode_is_asked_what_the_reference_asks() {
    let client = Client::new(LiveQuota::OpenCode, &format!("say '{OPENCODE_ANSWER}'"));
    let observation = client.read().await.unwrap().observation;
    assert_eq!(
        client.noted("arguments"),
        ["api", "--standalone", "experimental.usage.limits"]
    );
    let mut environment = client.environment();
    environment.retain(|name, _| name != "PATH" && name != "HOME");
    let expected = [
        "NO_COLOR",
        "OPENCODE_DISABLE_AUTOUPDATE",
        "OPENCODE_DISABLE_FILEWATCHER",
        "OPENCODE_DISABLE_MODELS_FETCH",
    ];
    assert_eq!(
        environment,
        expected.map(|name| (name.to_owned(), "1".to_owned())).into()
    );
    let empty = client.host.empty_directory.canonicalize().unwrap();
    assert_eq!(client.noted("directory"), [empty.to_str().unwrap()]);

    // The digest that the reference computes for this workspace.
    assert_eq!(observation.account_scope.as_deref(), Some("393023447a6d0e18"));
    assert_eq!(observation.state, QuotaState::Ok);
    assert_eq!(observation.windows[0].used_percent, Some(12.5));
    let stored: Value = serde_json::to_value(&observation).unwrap();
    assert!(!stored.to_string().contains("workspace-one"));
}

#[tokio::test]
async fn opencode_fails_with_the_reasons_of_the_reference() {
    for (behaviour, reason) in [
        (
            "echo 'Operation not found: experimental.usage.limits' >&2; exit 1",
            Unsupported,
        ),
        ("echo 'something personal' >&2; exit 7", Protocol),
        ("kill -KILL $$", Protocol),
        ("yes", Protocol),
        ("printf '\\377'", Protocol),
        ("say '{\"data\":null}'; leave_behind", Protocol),
        ("say '{\"data\":nu'", MalformedResult),
        ("exit 0", MalformedResult),
        ("say '{}'", MalformedResult),
        ("say '[]'", MalformedResult),
        ("say '{\"data\":[]}'", MalformedResult),
        ("say '{\"data\":1e400}'", MalformedResult),
        ("say 1e400", MalformedResult),
        ("say '{\"data\":null}'", AuthRequired),
        // One mark is no part of the text. A second one is.
        (
            "printf '\\357\\273\\277\\357\\273\\277'; say '{\"data\":null}'",
            MalformedResult,
        ),
    ] {
        let error = Client::new(LiveQuota::OpenCode, behaviour).read().await.unwrap_err();
        assert_eq!(error.reason, reason, "{behaviour}: {error}");
        assert!(!error.message.contains("personal"), "{error}");
    }
}
