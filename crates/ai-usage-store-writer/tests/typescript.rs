//! The Rust store beside the TypeScript application: one lease and one database for both.
//!
//! These tests start the TypeScript code with `bun`, and need its dependencies: `bun install --frozen-lockfile`, then
//! `cargo test --package ai-usage-store-writer --test typescript -- --include-ignored`.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

mod older_stores;
#[path = "typescript/reports.rs"]
mod reports;

use std::io::{BufRead as _, BufReader, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};

use ai_usage_domain::json_input;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaCursorUpdate, QuotaItem, QuotaSourceKey, import_batch};
use ai_usage_store_writer::{LeaseError, LeaseRequest, LeaseState, StoreWriter, WriterLease, inspect_lease};
use older_stores::{Contents, OlderStores, contents_of};
use serde_json::{Value, json};
use tempfile::TempDir;

/// Tells this test program to be a Rust engine that takes the lease the variable describes.
const HOLD: &str = "STORE_WRITER_TEST_HOLD";

/// A process that takes the lease of a store, in one language or the other. It says what it did on its output.
struct Peer {
    process: Child,
    answers: BufReader<ChildStdout>,
}

impl Drop for Peer {
    fn drop(&mut self) {
        // One that has ended already is no failure.
        let _is_killed = self.process.kill();
        let _status = self.process.wait();
    }
}

impl Peer {
    fn start(command: &mut Command) -> Self {
        let mut process = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let answers = BufReader::new(process.stdout.take().unwrap());
        let mut peer = Self { process, answers };
        assert_eq!(peer.answer()["outcome"], "ready");
        peer
    }

    /// The next answer. The lines of the test harness around it are passed over.
    fn answer(&mut self) -> Value {
        loop {
            let mut line = String::new();
            assert_ne!(
                self.answers.read_line(&mut line).unwrap(),
                0,
                "the peer ended without an answer"
            );
            if line.starts_with('{') {
                return serde_json::from_str(&line).unwrap();
            }
        }
    }

    /// Lets the peer make its next step: take the lease, then give it back.
    fn go_on(&mut self) {
        self.process.stdin.as_mut().unwrap().write_all(b"\n").unwrap();
    }

    fn id(&self) -> u64 {
        u64::from(self.process.id())
    }
}

struct Store {
    directory: TempDir,
}

impl Store {
    fn new() -> Self {
        Self {
            directory: TempDir::new().unwrap(),
        }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.directory.path().canonicalize().unwrap().join(name)
    }

    fn database(&self) -> PathBuf {
        self.path("store/usage-store.sqlite")
    }

    fn lock(&self) -> PathBuf {
        self.path("store/usage-store.sqlite.engine.lock")
    }

    fn typescript(&self, instance_id: &str) -> Peer {
        Peer::start(bun(self.directory.path()).arg("hold").arg(self.hold(instance_id)))
    }

    fn rust(&self, instance_id: &str) -> Peer {
        Peer::start(
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "rust_engine", "--nocapture"])
                .env(HOLD, self.hold(instance_id)),
        )
    }

    /// Each engine has a state directory of its own.
    fn hold(&self, instance_id: &str) -> String {
        json!({
            "databasePath": self.database(),
            "instanceId": instance_id,
            "stateDirectory": self.path(instance_id),
        })
        .to_string()
    }
}

/// The TypeScript side, with the directories of the user out of its reach.
fn bun(home: &Path) -> Command {
    let mut command = Command::new("bun");
    command
        .arg("--no-env-file")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/typescript/peer.js"))
        .env("HOME", home)
        .env("AI_USAGE_HOME", home)
        .env_remove("AI_USAGE_DATABASE_PATH")
        .env_remove("AI_USAGE_ENGINE_STATE_DIR");
    command
}

fn ask_typescript(operation: &str, input: &Value) -> Value {
    ask_typescript_as_written(operation, &input.to_string())
}

fn ask_typescript_as_written(operation: &str, input: &str) -> Value {
    let home = TempDir::new().unwrap();
    let output = bun(home.path()).arg(operation).arg(input).output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    serde_json::from_slice(&output.stdout).unwrap()
}

/// Does its work only in the processes that [`Store::rust`] starts.
#[test]
fn rust_engine() {
    let Ok(hold) = std::env::var(HOLD) else {
        return;
    };
    let hold: Value = serde_json::from_str(&hold).unwrap();
    let path = |key: &str| PathBuf::from(hold[key].as_str().unwrap());
    let wait = || std::io::stdin().read_line(&mut String::new()).unwrap();
    println!("\n{}", json!({ "outcome": "ready" }));
    wait();
    let taken = WriterLease::acquire(
        LeaseRequest {
            database: &path("databasePath"),
            instance_id: hold["instanceId"].as_str().unwrap(),
            state_directory: &path("stateDirectory"),
        },
        &Clock::from_environment().unwrap(),
    );
    match taken {
        Ok(lease) => {
            println!("{}", json!({ "outcome": "acquired" }));
            wait();
            lease.release().unwrap();
            println!("{}", json!({ "outcome": "released" }));
        }
        Err(error) => {
            let outcome = if matches!(error, LeaseError::Contended(_)) {
                "contended"
            } else {
                "failed"
            };
            println!("{}", json!({ "message": error.to_string(), "outcome": outcome }));
        }
    }
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn one_engine_holds_the_lease_whatever_its_language() {
    let languages: [fn(&Store, &str) -> Peer; 2] = [Store::typescript, Store::rust];
    for [first, second] in [languages, [Store::rust, Store::typescript]] {
        let store = Store::new();
        let mut holder = first(&store, "engine-1");
        holder.go_on();
        assert_eq!(holder.answer()["outcome"], "acquired");

        let mut refused = second(&store, "engine-2");
        refused.go_on();
        assert_eq!(
            refused.answer(),
            json!({
                "message":
                    format!("Usage engine lock {} is owned by live PID {}.", store.lock().display(), holder.id()),
                "outcome": "contended",
            })
        );
        let held = LeaseState::Held {
            instance_id: "engine-1".to_owned(),
            pid: holder.id(),
            is_live: true,
        };
        assert_eq!(inspect_lease(&store.database()).unwrap().state, held);
        assert_eq!(
            ask_typescript("inspect", &json!({ "databasePath": store.database() })),
            json!({ "instanceId": "engine-1", "path": store.lock(), "pid": holder.id(), "state": "live" })
        );

        holder.go_on();
        assert_eq!(holder.answer()["outcome"], "released");
        let mut next = second(&store, "engine-3");
        next.go_on();
        assert_eq!(next.answer()["outcome"], "acquired");
    }
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn either_engine_recovers_the_lease_of_a_killed_one() {
    let languages: [fn(&Store, &str) -> Peer; 2] = [Store::typescript, Store::rust];
    for [first, second] in [languages, [Store::rust, Store::typescript]] {
        let store = Store::new();
        let mut killed = first(&store, "engine-1");
        killed.go_on();
        assert_eq!(killed.answer()["outcome"], "acquired");
        drop(killed);
        assert!(store.lock().exists());

        let mut next = second(&store, "engine-2");
        next.go_on();
        let answer = next.answer();
        assert_eq!(answer["outcome"], "acquired", "{answer}");
        next.go_on();
        assert_eq!(next.answer()["outcome"], "released");
        assert_eq!(std::fs::read_dir(store.path("store")).unwrap().count(), 0);
    }
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn one_start_of_both_languages_recovers_a_dead_lease() {
    for round in 0..8 {
        let store = Store::new();
        let mut killed = if round % 2 == 0 {
            store.typescript("engine-dead")
        } else {
            store.rust("engine-dead")
        };
        killed.go_on();
        assert_eq!(killed.answer()["outcome"], "acquired");
        drop(killed);

        let mut starts: Vec<Peer> = (0..3)
            .flat_map(|index| {
                [
                    store.typescript(&format!("typescript-{index}")),
                    store.rust(&format!("rust-{index}")),
                ]
            })
            .collect();
        for start in &mut starts {
            start.go_on();
        }
        let answers: Vec<Value> = starts.iter_mut().map(Peer::answer).collect();
        let count = |outcome: &str| answers.iter().filter(|answer| answer["outcome"] == outcome).count();
        assert_eq!((count("acquired"), count("contended")), (1, 5), "{answers:#?}");
        assert_eq!(std::fs::read_dir(store.path("store")).unwrap().count(), 1);
    }
}

fn reading(minute: u32, used_percent: u32) -> Value {
    json!({
        "observation": {
            "accountScope": "account-a", "machineId": "machine-one", "machineLabel": "Machine one",
            "observedAt": format!("2026-07-15T10:{minute}:00.000Z"), "plan": "pro", "providerGeneratedAt": null,
            "providerKey": "codex", "providerLabel": "Codex",
            "resetCreditSummary": { "availableCount": 0, "credits": [] },
            "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" },
            "state": "ok",
            "windows": [
                {
                    "blocked": false, "group": null, "id": "codex:weekly", "label": "7d", "limitSeconds": 604_800,
                    "remainingPercent": 100 - used_percent, "resetsAt": "2026-07-20T13:00:00.000Z", "scope": "global",
                    "usedPercent": used_percent,
                },
                {
                    "blocked": false, "group": null, "id": "Codex-primary", "label": "5h", "limitSeconds": 18_000,
                    "remainingPercent": 99.5, "resetsAt": null, "scope": "global", "usedPercent": 0.5,
                },
            ],
        },
        "sourceEventKey": format!("event-{minute}"),
    })
}

/// Imports the same readings in one language or the other, and gives the count of each answer.
fn import(store: &Path, is_rust: bool, readings: &[Value]) -> [u64; 3] {
    if is_rust {
        let batch = QuotaBatch {
            items: readings
                .iter()
                .map(|reading| QuotaItem {
                    observation: reading["observation"].clone().into(),
                    source_event_key: reading["sourceEventKey"].as_str().map(str::to_owned),
                })
                .collect(),
            cursors: Vec::new(),
            imported_at: "2026-07-15T12:00:00Z".parse().unwrap(),
        };
        let result = import_batch(
            &mut StoreWriter::open(store, &Clock::from_environment().unwrap()).unwrap(),
            &batch,
        )
        .unwrap();
        return [result.inserted, result.coalesced, result.unchanged].map(|count| u64::try_from(count).unwrap());
    }
    let batch = json!({ "checkpointUpdates": [], "importedAt": "2026-07-15T12:00:00.000Z", "items": readings });
    let result = ask_typescript("import", &json!({ "batch": batch, "dbPath": store }));
    ["inserted", "coalesced", "unchanged"].map(|key| result[key].as_u64().unwrap())
}

/// What a store holds of the observations, their windows and the cursors, but for the digest of what was read.
fn quota_rows(store: &Path) -> Vec<Vec<rusqlite::types::Value>> {
    StoreSnapshot::open(store)
        .unwrap()
        .read("rows", |connection| {
            let mut rows = Vec::new();
            for table in ["observations", "windows", "source_state"] {
                let mut statement = connection.prepare(&format!("SELECT * FROM provider_quota_{table}"))?;
                let kept: Vec<usize> = statement
                    .column_names()
                    .enumerate()
                    .filter_map(|(index, name)| (name != "content_hash").then_some(index))
                    .collect();
                let read = statement.query_map([], |row| kept.iter().map(|index| row.get(*index)).collect())?;
                for row in read {
                    rows.push(row?);
                }
            }
            Ok(rows)
        })
        .unwrap()
}

/// Escapes that `serde_json` refuses, in the text that both applications are given.
#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn a_text_cut_inside_a_character_is_stored_as_the_typescript_application_stores_it() {
    let mut cut = reading(10, 20);
    cut["observation"]["plan"] = "PLAN".into();
    cut["observation"]["windows"][0]["id"] = "ID".into();
    let batch = json!({
        "checkpointUpdates": [{
            "cursor": { "offset": "OFFSET" }, "cursorKey": "KEY", "machineId": "machine-one", "providerKey": "codex",
            "sourceKey": "codex-app-server",
        }],
        "importedAt": "2026-07-15T12:00:00.000Z",
        "items": [cut],
    })
    .to_string()
    .replace("PLAN", r"pro \ud83d")
    .replace("ID", r"\udc00 weekly")
    .replace("KEY", r"file \ud800\u0041")
    .replace("\"OFFSET\"", "-1e400");

    let [typescript, rust] = [Store::new(), Store::new()];
    std::fs::create_dir(typescript.path("store")).unwrap();
    let input = format!(r#"{{"batch":{batch},"dbPath":{}}}"#, json!(typescript.database()));
    assert_eq!(ask_typescript_as_written("import", &input)["inserted"], 1);

    let batch: Value = json_input::from_str(&batch).unwrap();
    let cursor = &batch["checkpointUpdates"][0];
    let text = |key: &str| cursor[key].as_str().unwrap().to_owned();
    let batch = QuotaBatch {
        items: vec![QuotaItem {
            observation: batch["items"][0]["observation"].clone().into(),
            source_event_key: batch["items"][0]["sourceEventKey"].as_str().map(str::to_owned),
        }],
        cursors: vec![QuotaCursorUpdate {
            source: QuotaSourceKey {
                provider_key: text("providerKey"),
                machine_id: text("machineId"),
                source_key: text("sourceKey"),
            },
            cursor_key: text("cursorKey"),
            cursor: cursor["cursor"].clone(),
        }],
        imported_at: "2026-07-15T12:00:00Z".parse().unwrap(),
    };
    import_batch(
        &mut StoreWriter::open(&rust.database(), &Clock::from_environment().unwrap()).unwrap(),
        &batch,
    )
    .unwrap();
    assert_eq!(quota_rows(&rust.database()), quota_rows(&typescript.database()));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn both_applications_bring_an_older_store_to_the_same_one() {
    let root = TempDir::new().unwrap();
    let stores = OlderStores::load();
    let cases: Vec<_> = stores.cases.iter().filter(|case| case.failure.is_none()).collect();
    let path_of = |language: &str, index: usize| root.path().join(format!("{language}-{index}/usage-store.sqlite"));
    let clock = Clock::frozen(stores.now.parse().unwrap());
    let migrate_all = |language: &str, is_rust: bool| {
        let paths: Vec<PathBuf> = (0..cases.len()).map(|index| path_of(language, index)).collect();
        if is_rust {
            for path in &paths {
                drop(StoreWriter::open(path, &clock).unwrap());
            }
        } else {
            ask_typescript("migrate", &json!({ "dbPaths": paths, "now": stores.now }));
        }
    };
    let contents = |language: &str| -> Vec<Contents> {
        (0..cases.len())
            .map(|index| contents_of(&path_of(language, index)))
            .collect()
    };
    let copies = |language: &str| -> Vec<Option<Value>> {
        (0..cases.len())
            .map(|index| {
                let directory = path_of(language, index).with_file_name("backups").join("pre-migration");
                let files = std::fs::read_dir(directory).ok()?;
                let mut manifests = files
                    .map(|file| file.unwrap().path())
                    .filter(|path| path.extension().is_some_and(|extension| extension == "json"));
                let manifest = std::fs::read(manifests.next().unwrap()).unwrap();
                assert_eq!(manifests.next(), None);
                let mut manifest: Value = serde_json::from_slice(&manifest).unwrap();
                // Two SQLite versions write the same copy with other bytes.
                manifest
                    .as_object_mut()
                    .unwrap()
                    .retain(|name, _| name != "bytes" && name != "sha256");
                Some(manifest)
            })
            .collect()
    };
    for (index, case) in cases.iter().enumerate() {
        for language in ["rust", "typescript"] {
            stores.build(case, &path_of(language, index));
        }
    }
    migrate_all("rust", true);
    migrate_all("typescript", false);
    let migrated = contents("rust");
    assert_eq!(migrated, contents("typescript"));
    assert_eq!(copies("rust"), copies("typescript"));

    // Each finds nothing left to do in the stores of the other.
    let before = (copies("rust"), copies("typescript"));
    migrate_all("typescript", true);
    migrate_all("rust", false);
    assert_eq!(migrated, contents("rust"));
    assert_eq!(migrated, contents("typescript"));
    assert_eq!((copies("rust"), copies("typescript")), before);
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn either_application_goes_on_with_the_store_of_the_other() {
    for is_rust_first in [true, false] {
        let store = Store::new();
        std::fs::create_dir(store.path("store")).unwrap();
        let database = store.database();
        assert_eq!(import(&database, is_rust_first, &[reading(10, 20)]), [1, 0, 0]);
        // Known, unchanged since, and changed: each depends on what the other one stored.
        let readings = [reading(10, 20), reading(15, 20), reading(16, 30)];
        assert_eq!(import(&database, !is_rust_first, &readings), [1, 1, 1]);
        assert_eq!(import(&database, is_rust_first, &readings), [0, 0, 3]);
        assert_eq!(import(&database, is_rust_first, &[reading(17, 30)]), [0, 1, 0]);
        let heads: Vec<(i64, String)> = StoreSnapshot::open(&database)
            .unwrap()
            .read("heads", |connection| {
                Ok(connection
                    .prepare("SELECT id, last_observed_at FROM provider_quota_observations ORDER BY id")?
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect::<Result<_, _>>()?)
            })
            .unwrap();
        assert_eq!(
            heads,
            [
                (1, "2026-07-15T10:15:00.000Z".to_owned()),
                (2, "2026-07-15T10:17:00.000Z".to_owned())
            ]
        );
    }
}
