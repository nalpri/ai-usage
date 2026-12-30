//! A machine that nothing else uses, for an engine that is started as it is installed: as a program of its own.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::panic,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::fs::DirBuilder;
use std::os::unix::fs::{DirBuilderExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::{Child, Command as Program, Output, Stdio};
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::paths::{Environment, RuntimePaths};
use ai_usage_control::client::Client;
use ai_usage_control::source_control::SourceEntry;
use ai_usage_control::status::{Readiness, Status};
use rustix::process::{Pid, Signal, WaitId, WaitIdOptions, kill_process, test_kill_process, waitid};
use tempfile::TempDir;

/// Longer than an engine should ever need, so that one that hangs fails its test.
pub const LONGEST: Duration = Duration::from_secs(60);

/// What an engine says at each start when nothing was left behind.
pub const NOTHING_LEFT: &str = "usage-engine recovery deletedRoots=0 deletedEntries=0 deletedBytes=0 \
     deletedInboxFiles=0 deletedInboxBytes=0 skippedSuspicious=0 skippedSuspiciousInboxEntries=0\n";

pub const ACCOUNT: &str = r#"{"account":{"type":"chatgpt","email":"person@example.test","planType":"pro"}}"#;
const LIMITS: &str = r#"{"accountId":"account-one","rateLimits":{"limitId":"codex","planType":"pro","primary":{"resetsAt":1784120400,"usedPercent":20,"windowDurationMins":300}}}"#;

/// What a client says of itself while its app server does something else: its version, and that nobody is signed in.
const OF_ITSELF: &str = r#"case "$*" in
--version) say '1.2.3'; exit ;;
'login status') exit 1 ;;
'auth status') say '{"loggedIn":false}'; exit 1 ;;
esac
"#;

/// What a Codex client does that answers.
pub fn answering() -> String {
    format!(
        "ask; say '{{\"id\":1,\"result\":{{}}}}'; ask
        ask; say '{{\"id\":2,\"result\":{ACCOUNT}}}'
        ask; say '{{\"id\":3,\"result\":{LIMITS}}}'
        ask"
    )
}

/// What an engine said without the copies of its events.
pub fn own_words(said: &str) -> String {
    let is_own = |line: &&str| !line.starts_with(r#"{"schemaVersion":2,"event":"wide-event","#);
    said.split_inclusive('\n').filter(is_own).collect()
}

pub struct Machine {
    root: TempDir,
    /// Where every program is told that the store is.
    pub database: &'static str,
}

impl Drop for Machine {
    /// A client that is there when its test fails may write while its home goes away. The home would stay then, and the
    /// client would wait for the test for ever.
    fn drop(&mut self) {
        for _ in 0..100 {
            if std::fs::remove_dir_all(self.root.path()).is_ok() || !self.root.path().exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Machine {
    /// A machine with an identity, where `client` stands for Codex, whose app server does what `behaviour` says.
    pub fn new(behaviour: &str) -> Self {
        let root = tempfile::Builder::new()
            .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .tempdir()
            .unwrap();
        let database = "store/usage.sqlite";
        let machine = Self { root, database };
        for directory in ["home/.config/ai-usage", "installation", "programs", "temporary"] {
            DirBuilder::new()
                .mode(0o700)
                .recursive(true)
                .create(machine.path(directory))
                .unwrap();
        }
        let identity = r#"{"id":"10000000-0000-4000-8000-000000000001","label":"Machine one"}"#;
        std::fs::write(machine.path("home/.config/ai-usage/machine.json"), identity).unwrap();
        machine.install("codex");
        machine.behaves(behaviour);
        let tools = std::env::var("PATH").unwrap();
        std::fs::write(machine.path("home/tools"), format!("PATH='{tools}'\n")).unwrap();
        machine
    }

    /// Lets the client stand for this program too.
    pub fn install(&self, program: &str) {
        let client = Path::new(env!("CARGO_MANIFEST_DIR")).join("../ai-usage-sources/tests/clients/client");
        symlink(client.canonicalize().unwrap(), self.path("programs").join(program)).unwrap();
    }

    pub fn behaves(&self, behaviour: &str) {
        self.behaves_always(&format!("{OF_ITSELF}{behaviour}"));
    }

    /// Whatever the client is asked.
    pub fn behaves_always(&self, behaviour: &str) {
        let noted = r#"printf '%s\n' "$(basename "$0") $*" >> "$HOME/calls""#;
        std::fs::write(self.path("home/behaviour"), format!("{noted}\n{behaviour}")).unwrap();
    }

    /// How many conversations with the app server of Codex there were.
    pub fn conversations(&self) -> usize {
        let calls = self.noted("calls");
        calls.iter().filter(|call| *call == "codex app-server --stdio").count()
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }

    /// Everything that says where a program keeps its files. No program gets any other variable.
    pub fn environment(&self) -> Vec<(&'static str, PathBuf)> {
        [
            ("AI_USAGE_DATABASE_PATH", self.database),
            ("AI_USAGE_ENGINE_STATE_DIR", "state"),
            ("AI_USAGE_HOME", "home"),
            ("AI_USAGE_LOG_DIR", "logs"),
            ("AI_USAGE_ROOT_DIR", "installation"),
            ("AI_USAGE_TEMP_ROOT", "temporary"),
            ("CODEX_HOME", "home/.codex"),
            ("HOME", "home"),
            ("PATH", "programs"),
            ("TMPDIR", "temporary"),
            ("XDG_CACHE_HOME", "home/.cache"),
            ("XDG_CONFIG_HOME", "home/.config"),
            ("XDG_DATA_HOME", "home/.local/share"),
            ("XDG_STATE_HOME", "home/.local/state"),
        ]
        .map(|(name, place)| (name, self.path(place)))
        .to_vec()
    }

    pub fn paths(&self) -> RuntimePaths {
        let variables = self.environment();
        let variable = |name: &str| {
            let found = variables.iter().find(|(known, _)| *known == name);
            found.map(|(_, value)| value.clone().into_os_string())
        };
        let environment = Environment {
            variable: &variable,
            system_home: None,
            working_directory: Some(self.root.path().to_path_buf()),
        };
        RuntimePaths::resolve(&environment, None).unwrap()
    }

    pub fn client(&self) -> Client {
        Client::of(&self.paths()).unwrap()
    }

    /// A program that takes nothing from the host: what it writes holds the name of its zone.
    pub fn program(&self, program: impl AsRef<std::ffi::OsStr>) -> Program {
        let mut program = Program::new(program);
        program
            .env_clear()
            .envs(self.environment())
            .env("TZ", "Europe/Paris")
            .current_dir(self.root.path())
            .stdin(Stdio::null());
        program
    }

    /// Starts the engine and does not wait for it.
    pub fn start(&self, arguments: &[&str]) -> Engine {
        self.start_with(arguments, Stdio::null())
    }

    pub fn start_with(&self, arguments: &[&str], output: impl Into<Stdio>) -> Engine {
        let mut engine = self.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
        engine.args(arguments).stdout(output);
        self.start_program(engine)
    }

    /// Starts an engine, whatever program it is.
    pub fn start_program(&self, engine: Program) -> Engine {
        std::fs::write(self.path("errors"), "").unwrap();
        let errors = std::fs::File::options().append(true).open(self.path("errors")).unwrap();
        self.start_program_with(engine, errors)
    }

    /// Starts an engine whose standard error is `errors`. The file of the machine for it is empty.
    pub fn start_program_with(&self, mut engine: Program, errors: impl Into<Stdio>) -> Engine {
        std::fs::write(self.path("errors"), "").unwrap();
        let engine = engine.stderr(errors).spawn().unwrap();
        Engine {
            process: engine,
            errors: self.path("errors"),
        }
    }

    /// Runs the engine to its end, and gives what it said. One that does not end is killed.
    pub async fn run(&self, arguments: &[&str]) -> Output {
        let mut engine = self.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
        engine.args(arguments);
        let running = tokio::process::Command::from(engine).kill_on_drop(true).output();
        tokio::time::timeout(LONGEST, running).await.unwrap().unwrap()
    }

    /// The names in the directory of the store.
    pub fn stored(&self) -> Vec<String> {
        self.names_in("store")
    }

    pub fn names_in(&self, directory: &str) -> Vec<String> {
        let entries = std::fs::read_dir(self.path(directory)).into_iter().flatten().flatten();
        let mut names: Vec<_> = entries.map(|entry| entry.file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    pub async fn serve(&self) -> Engine {
        self.ready(self.start(&["serve", "--port", "0"])).await
    }

    /// The engine once it answers.
    pub async fn ready(&self, mut engine: Engine) -> Engine {
        let deadline = Instant::now() + LONGEST;
        loop {
            if let Ok(status) = self.client().status().await
                && status.readiness == Readiness::Ready
            {
                return engine;
            }
            assert!(engine.process.try_wait().unwrap().is_none(), "{}", engine.errors());
            assert!(Instant::now() < deadline, "{}", engine.errors());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    pub async fn status(&self) -> Status {
        self.client().status().await.unwrap()
    }

    /// The source once it ran and rests again.
    pub async fn ran(&self, source: SourceId) -> SourceEntry {
        let deadline = Instant::now() + LONGEST;
        loop {
            let status = self.status().await;
            let entry = status.source_control.sources.iter().find(|entry| entry.id == source);
            let entry = entry.unwrap();
            if entry.last_finished_at.is_some() && entry.next_due_at.is_some() {
                return entry.clone();
            }
            assert!(Instant::now() < deadline, "{entry:?}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// What the client noted in its home.
    pub fn noted(&self, name: &str) -> Vec<String> {
        let text = std::fs::read_to_string(self.path("home").join(name)).unwrap_or_default();
        text.lines().map(str::to_owned).collect()
    }

    pub async fn has(&self, name: &str) {
        let deadline = Instant::now() + LONGEST;
        while !self.path(name).exists() {
            assert!(Instant::now() < deadline, "there is no {name}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    pub async fn has_no(&self, name: &str) {
        let deadline = Instant::now() + LONGEST;
        while self.path(name).exists() {
            assert!(Instant::now() < deadline, "there still is a {name}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// Fails when a process of the client is still there.
    pub async fn has_no_client_left(&self) {
        let processes = self.noted("processes");
        assert!(!processes.is_empty(), "no client was started");
        let deadline = Instant::now() + Duration::from_secs(5);
        for process in processes {
            let pid = Pid::from_raw(process.parse().unwrap()).unwrap();
            while test_kill_process(pid).is_ok() {
                assert!(Instant::now() < deadline, "the engine left a client behind");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    }
}

/// An engine that does not outlive its test.
pub struct Engine {
    process: Child,
    errors: PathBuf,
}

impl Engine {
    /// The number of its process.
    pub fn id(&self) -> u32 {
        self.process.id()
    }

    pub fn signal(&self, signal: Signal) {
        let pid = Pid::from_raw(self.id().cast_signed()).unwrap();
        kill_process(pid, signal).unwrap();
    }

    /// Nobody waits for it here, so that its number stays its own for whoever signals it next.
    pub fn has_ended(&self) -> bool {
        let pid = Pid::from_raw(self.id().cast_signed()).unwrap();
        let looking = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
        waitid(WaitId::Pid(pid), looking).unwrap().is_some()
    }

    /// The code it ends with, and what it said after its start, without the copies of its events.
    pub async fn ended(mut self) -> (Option<i32>, String) {
        let deadline = Instant::now() + LONGEST;
        loop {
            if let Some(status) = self.process.try_wait().unwrap() {
                return (status.code(), self.errors());
            }
            assert!(Instant::now() < deadline, "the engine did not end: {}", self.errors());
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    pub async fn stop(self) -> (Option<i32>, String) {
        self.signal(Signal::TERM);
        self.ended().await
    }

    pub fn errors(&self) -> String {
        let errors = own_words(&std::fs::read_to_string(&self.errors).unwrap());
        errors.strip_prefix(NOTHING_LEFT).unwrap_or(&errors).to_owned()
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        drop(self.process.kill());
        drop(self.process.wait());
    }
}
