//! The same questions to this server and to the TypeScript application, about the same stores.
//!
//! It starts both as processes, and needs `bun` and the dependencies of the application: `bun install --frozen-lockfile`,
//! then `cargo test --package ai-usage-web --test compare -- --ignored`. `SEED` chooses other Sessions and questions, `COUNT`
//! how many of the ones that chance decides.
//!
//! `compare/stores.js` makes the stores, `compare/compare.js` asks and names the differences that are accepted. The
//! questions about an operation are in the file of its namespace beside them. `compare/files.js` asks for the file with the
//! Sessions of a machine, over the stores of `compare/stored-sessions.js`, and `compare/histories.js` for the chronology of
//! Sessions, over the homes that `ai-usage-sources` compares its readers with.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

mod support;

use std::collections::BTreeMap;
use std::fs::{self, DirBuilder, File};
use std::io::{BufRead as _, BufReader};
use std::iter::from_fn;
use std::os::unix::fs::{DirBuilderExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use support::free_port;
use tempfile::TempDir;

/// How many stores are asked about at once, each with two servers and the process that asks them.
const AT_ONCE: usize = 3;

#[derive(Deserialize)]
struct Store {
    name: String,
    file: PathBuf,
}

/// What `compare.js` says about one store.
#[derive(Deserialize)]
struct Report {
    asked: u64,
    /// What the TypeScript application told its log of events.
    events: u64,
    /// How many questions had each status, by operation.
    answers: BTreeMap<String, u64>,
    different: u64,
    /// The first differences, for a reader.
    told: Vec<String>,
    known: Vec<Known>,
}

#[derive(Deserialize)]
struct Known {
    name: String,
    seen: u64,
}

/// What `files.js` says.
#[derive(Deserialize)]
struct Files {
    asked: u32,
    sessions: u64,
    /// The first differences, for a reader.
    told: Vec<String>,
}

/// What `histories.js` says.
#[derive(Deserialize)]
struct Histories {
    asked: u64,
    /// How often each verdict was given.
    seen: BTreeMap<String, u64>,
    /// The first differences, for a reader.
    told: Vec<String>,
}

/// What there is to say of a Session that a page asks about.
const VERDICTS: [&str; 11] = [
    "available cannot-compare",
    "available differs-from-report",
    "available matches-report",
    "unavailable history-unavailable",
    "unavailable not-found",
    "unavailable not-found with a date",
    "unavailable not-local",
    "unavailable report-provenance-unavailable",
    "unavailable report-row-not-found",
    "unavailable revision-expired",
    "unavailable unsupported",
];

/// A directory for a run, with a home for each process.
struct Run {
    root: TempDir,
    bun: PathBuf,
    seed: u32,
    count: u32,
}

impl Run {
    fn new() -> Self {
        let chosen = |name: &str, usual: u32| {
            std::env::var(name).map_or(usual, |number| {
                number.parse().unwrap_or_else(|_| panic!("{name} is no whole number"))
            })
        };
        Self {
            root: TempDir::new().unwrap(),
            bun: bun(),
            seed: chosen("SEED", 1),
            count: chosen("COUNT", 40),
        }
    }

    /// `program` in a home that nothing else uses. It sees nothing of the user's, and finds no other program.
    fn command(&self, program: &Path, home: &str) -> Command {
        let home = self.root.path().join("homes").join(home);
        let directory = |name: &str| {
            let directory = home.join(name);
            DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&directory)
                .unwrap();
            directory
        };
        let mut command = Command::new(program);
        command
            .env_clear()
            .env("AI_USAGE_DATABASE_PATH", home.join("none.sqlite"))
            .env("SEED", self.seed.to_string())
            .env("COUNT", self.count.to_string())
            .env("PATH", directory("programs"))
            // Dates without an offset are in this zone, and so are the days and hours of a report.
            .env("TZ", "America/New_York")
            .current_dir(directory("work"))
            .stderr(File::create(home.join("errors")).unwrap());
        for (variable, name) in [
            ("AI_USAGE_CONFIG_DIR", ".config/ai-usage"),
            ("AI_USAGE_ENGINE_STATE_DIR", "engine"),
            ("AI_USAGE_HOME", "."),
            ("AI_USAGE_LOG_DIR", "logs"),
            ("AI_USAGE_ROOT_DIR", "installation"),
            ("AI_USAGE_TEMP_ROOT", "temporary"),
            ("CODEX_HOME", ".codex"),
            ("HOME", "."),
            ("TMPDIR", "temporary"),
            ("XDG_CACHE_HOME", ".cache"),
            ("XDG_CONFIG_HOME", ".config"),
            ("XDG_DATA_HOME", ".local/share"),
            ("XDG_RUNTIME_DIR", "runtime"),
            ("XDG_STATE_HOME", ".local/state"),
        ] {
            command.env(variable, directory(name));
        }
        // Where a system keeps its zones, if not in the usual place. SQLite of the reference finds none without it.
        if let Some(zones) = std::env::var_os("TZDIR") {
            command.env("TZDIR", zones);
        }
        command
    }

    /// The end of what a process said on its error output. A server tells the cause of every refusal there.
    fn errors(&self, home: &str) -> String {
        let file = self.root.path().join("homes").join(home).join("errors");
        let written = fs::read_to_string(file).unwrap();
        let lines: Vec<_> = written.lines().collect();
        lines[lines.len().saturating_sub(20)..].join("\n")
    }

    /// What a server says of the events that its log had no room for. The comparison misses each of them.
    fn losses(&self, home: &str) -> Vec<String> {
        let file = self.root.path().join("homes").join(home).join("errors");
        let written = fs::read_to_string(file).unwrap();
        let of_log = written.lines().filter(|line| line.starts_with("[wide-event:file]"));
        of_log.map(str::to_owned).collect()
    }

    fn script(&self, name: &str, home: &str) -> Command {
        let mut command = self.command(&self.bun, home);
        command
            .arg("--no-env-file")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/compare").join(name));
        command
    }

    /// Makes the stores, and gives the file that says what they are.
    fn publish(&self) -> PathBuf {
        let directory = self.root.path().join("stores");
        let home = "stores";
        let made = self
            .script("stores.js", home)
            .arg(&directory)
            .arg(self.seed.to_string())
            .status()
            .unwrap();
        assert!(made.success(), "the stores were not made: {}", self.errors(home));
        directory.join("index.json")
    }

    fn compare(&self, index: &Path, store: &Store) -> Report {
        let homes = ["typescript", "rust", "questions"].map(|side| format!("{}-{side}", store.name));
        let [typescript, rust, questions] = &homes;
        let mut reference = self.script("reference.js", typescript);
        let mut candidate = self.command(Path::new(env!("CARGO_BIN_EXE_ai-usage-web")), rust);
        candidate.env("PORT", free_port().to_string());
        let settings = store.file.with_file_name("config.json");
        let [reference, candidate] = [(&mut reference, typescript), (&mut candidate, rust)].map(|(server, home)| {
            server.env("AI_USAGE_DATABASE_PATH", &store.file);
            if settings.exists() {
                let directory = self.root.path().join("homes").join(home).join(".config/ai-usage");
                fs::copy(&settings, directory.join("config.json")).unwrap();
            }
            Server::start(server).unwrap_or_else(|| panic!("{home} does not listen: {}", self.errors(home)))
        });
        let output = self
            .script("compare.js", questions)
            .arg(index)
            .arg(&store.name)
            .arg(self.root.path().join("homes").join(rust).join("logs"))
            .args([&reference.origin, &candidate.origin])
            .stdout(Stdio::piped())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "the questions about {} were not asked: {}\nThe end of what the servers said:\n{}\n{}",
            store.name,
            self.errors(questions),
            self.errors(typescript),
            self.errors(rust)
        );
        let mut report: Report = serde_json::from_slice(&output.stdout).unwrap();
        if report.different > 0 {
            report.told.extend(self.losses(rust));
        }
        report
    }
}

/// A server that does not outlive its test.
struct Server {
    process: Child,
    origin: String,
}

impl Server {
    /// Waits until it listens. `None` when it ends instead.
    fn start(command: &mut Command) -> Option<Self> {
        let mut server = Self {
            process: command.stdout(Stdio::piped()).spawn().unwrap(),
            origin: String::new(),
        };
        let mut line = String::new();
        BufReader::new(server.process.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        line.trim_end()
            .strip_prefix("Listening on ")?
            .clone_into(&mut server.origin);
        Some(server)
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // One that has ended already is no failure.
        let _is_killed = self.process.kill();
        let _status = self.process.wait();
    }
}

fn bun() -> PathBuf {
    let path = std::env::var_os("PATH").unwrap();
    std::env::split_paths(&path)
        .map(|directory| directory.join("bun"))
        .find(|program| program.is_file())
        .unwrap_or_else(|| panic!("bun is not on the PATH"))
}

fn read<T: DeserializeOwned>(file: &Path) -> T {
    serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap()
}

/// The script replaces the configuration of its home. So it takes only one that it makes, whatever another one holds: this
/// one has the name and the mark by which it once knew its own.
#[test]
#[ignore = "runs a script of the TypeScript application, which needs bun and the installed packages"]
fn the_labels_are_not_made_in_a_home_that_was_there() {
    let run = Run::new();
    let mut script = run.command(&run.bun, "labels");
    let home = run
        .root
        .path()
        .join("homes/labels/temporary/ai-usage-web-golden-before");
    fs::create_dir(&home).unwrap();
    for name in ["made-for-campaign-labels", "notes"] {
        fs::write(home.join(name), "mark").unwrap();
    }
    let is_made = make_labels_in(&mut script, &home);
    assert!(!is_made, "the script took a home that it did not make");
    let mut left: Vec<_> = fs::read_dir(&home)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    left.sort();
    assert_eq!(left, ["made-for-campaign-labels", "notes"]);
}

/// The directory that `mkdir` makes for such a home is not the one that a path joined to it names.
#[test]
#[ignore = "runs a script of the TypeScript application, which needs bun and the installed packages"]
fn the_labels_are_not_made_in_a_home_behind_a_link() {
    let run = Run::new();
    let mut script = run.command(&run.bun, "labels");
    let temporary = run.root.path().join("homes/labels/temporary");
    let configuration = temporary.join("home/.config/ai-usage/config.json");
    fs::create_dir_all(configuration.parent().unwrap()).unwrap();
    fs::write(&configuration, "kept").unwrap();
    fs::create_dir_all(temporary.join("elsewhere/inside")).unwrap();
    symlink(temporary.join("elsewhere/inside"), temporary.join("link")).unwrap();
    let is_made = make_labels_in(&mut script, &temporary.join("link/../home"));
    assert!(!is_made, "the script took a home that it cannot name");
    assert_eq!(fs::read_to_string(configuration).unwrap(), "kept");
    assert!(!temporary.join("elsewhere/home").exists());
}

/// Runs the part of the script that replaces the configuration of its home. Whether it went to its end.
fn make_labels_in(script: &mut Command, home: &Path) -> bool {
    script
        .env("HOME", home)
        .arg("--no-env-file")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/campaign-labels.js"))
        .args(["--in", "mark"])
        .status()
        .unwrap()
        .success()
}

#[test]
#[ignore = "runs the TypeScript application, which needs bun and the installed packages"]
fn it_answers_as_the_typescript_application_does() {
    let run = Run::new();
    println!("SEED={} COUNT={}", run.seed, run.count);
    let index = run.publish();
    let stores = Mutex::new(read::<Vec<Store>>(&index).into_iter());
    let next = || stores.lock().unwrap().next();
    let reports: Vec<Report> = thread::scope(|scope| {
        let workers: Vec<_> = (0..AT_ONCE)
            .map(|_| {
                scope.spawn(|| {
                    from_fn(next)
                        .map(|store| run.compare(&index, &store))
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap()).collect()
    });

    let mut answers = BTreeMap::<&str, u64>::new();
    let mut known = BTreeMap::<&str, u64>::new();
    for report in &reports {
        for (answer, times) in &report.answers {
            *answers.entry(answer).or_default() += times;
        }
        for Known { name, seen } in &report.known {
            *known.entry(name).or_default() += seen;
        }
    }
    let events: u64 = reports.iter().map(|report| report.events).sum();
    println!("{answers:#?}\n{known:#?}\n{events} events");
    let different: u64 = reports.iter().map(|report| report.different).sum();
    let told: Vec<&str> = reports
        .iter()
        .flat_map(|report| &report.told)
        .map(String::as_str)
        .collect();
    assert!(
        different == 0,
        "{different} of {} answers differ with SEED={} COUNT={}. The first ones of each store:\n\n{}\n",
        reports.iter().map(|report| report.asked).sum::<u64>(),
        run.seed,
        run.count,
        told.join("\n\n")
    );
    for status in [200, 400, 503] {
        assert!(answers.contains_key(format!("skills.observations {status}").as_str()));
    }
    let unseen: Vec<_> = known.iter().filter(|(_, seen)| **seen == 0).collect();
    assert!(
        unseen.is_empty(),
        "no answer differs in these ways any more: {unseen:?}"
    );
}

#[test]
#[ignore = "runs the TypeScript application, which needs bun and the installed packages"]
fn it_gives_the_file_that_the_typescript_application_gives() {
    let run = Run::new();
    println!("SEED={} COUNT={}", run.seed, run.count);
    let home = "files";
    let output = run
        .script("files.js", home)
        .arg(run.root.path().join("files"))
        .arg(env!("CARGO_BIN_EXE_ai-usage-web"))
        .arg(free_port().to_string())
        .stdout(Stdio::piped())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "the files were not compared: {}",
        run.errors(home)
    );
    let Files { asked, sessions, told } = serde_json::from_slice(&output.stdout).unwrap();
    println!("{asked} files, {sessions} Sessions");
    assert_eq!(asked, run.count);
    assert!(told.is_empty(), "{}", told.join("\n\n"));
}

#[test]
#[ignore = "runs the TypeScript application, which needs bun and the installed packages"]
fn it_tells_a_history_as_the_typescript_application_does() {
    let run = Run::new();
    println!("SEED={} COUNT={}", run.seed, run.count);
    let home = "histories";
    let output = run
        .script("histories.js", home)
        .arg(run.root.path())
        .arg(env!("CARGO_BIN_EXE_ai-usage-web"))
        .arg(free_port().to_string())
        .stdout(Stdio::piped())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "the histories were not compared: {}",
        run.errors(home)
    );
    let Histories { asked, seen, told } = serde_json::from_slice(&output.stdout).unwrap();
    println!("{asked} questions, {seen:#?}");
    assert!(told.is_empty(), "{}", told.join("\n\n"));
    assert!(seen.keys().eq(&VERDICTS), "some were never given, or are new");
}
