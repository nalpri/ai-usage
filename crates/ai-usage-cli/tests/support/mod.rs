//! A machine of its own for each test: a home, a store and an installation that nothing else uses.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::panic,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::{DirBuilder, Permissions, hard_link, read_dir, set_permissions, write};
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::paths::{Environment, RuntimePaths};
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};
use serde_json::{Value, json};
use tempfile::TempDir;

pub const INSTANCE: &str = "11111111-1111-4111-8111-111111111111";
pub const GENERATED_AT: &str = "2026-07-29T12:00:00.000Z";

const DIRECTORIES: [&str; 8] = [
    "home",
    "installation",
    "installation/bin",
    "programs",
    "state",
    "store",
    "temporary",
    "work",
];
const VARIABLES: [(&str, &str); 13] = [
    ("AI_USAGE_DATABASE_PATH", "store/usage.sqlite"),
    ("AI_USAGE_ENGINE_STATE_DIR", "state"),
    ("AI_USAGE_HOME", "home"),
    ("AI_USAGE_LOG_DIR", "logs"),
    ("AI_USAGE_TEMP_ROOT", "temporary"),
    ("CODEX_HOME", "home/.codex"),
    ("HOME", "home"),
    ("PATH", "programs"),
    ("TMPDIR", "temporary"),
    ("XDG_CACHE_HOME", "home/.cache"),
    ("XDG_CONFIG_HOME", "home/.config"),
    ("XDG_DATA_HOME", "home/.local/share"),
    ("XDG_STATE_HOME", "home/.local/state"),
];

pub struct Machine {
    root: TempDir,
}

/// A program of the machine that runs the tests.
pub fn installed(program: &str) -> PathBuf {
    let path = std::env::var_os("PATH").unwrap();
    std::env::split_paths(&path)
        .map(|directory| directory.join(program))
        .find(|program| program.is_file())
        .unwrap_or_else(|| panic!("{program} is not on the PATH"))
}

impl Machine {
    pub fn new() -> Self {
        // Beside the program under test, so that it can be linked instead of copied.
        let root = TempDir::new_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
        set_permissions(root.path(), Permissions::from_mode(0o700)).unwrap();
        for directory in DIRECTORIES {
            DirBuilder::new()
                .mode(0o700)
                .create(root.path().join(directory))
                .unwrap();
        }
        let machine = Self { root };
        hard_link(env!("CARGO_BIN_EXE_ai-usage"), machine.program()).unwrap();
        // An engine is started as `ai-usage-engine once <request>` where the person is. As a shell, it runs the script
        // `once` that a test wrote there. A program that a test wrote could not be started while another test starts one:
        // the new process would still hold the file open for writing.
        symlink("/bin/sh", machine.at("installation/bin/ai-usage-engine")).unwrap();
        machine
    }

    pub fn at(&self, place: &str) -> PathBuf {
        self.root.path().join(place)
    }

    pub fn program(&self) -> PathBuf {
        self.at("installation/bin/ai-usage")
    }

    pub fn environment(&self) -> Vec<(&'static str, PathBuf)> {
        VARIABLES.map(|(name, place)| (name, self.at(place))).to_vec()
    }

    pub fn paths(&self) -> RuntimePaths {
        let variables = self.environment();
        let variable = |name: &str| -> Option<OsString> {
            let found = variables.iter().find(|(known, _)| *known == name);
            found.map(|(_, value)| value.clone().into_os_string())
        };
        let environment = Environment {
            variable: &variable,
            system_home: None,
            working_directory: Some(self.at("work")),
        };
        RuntimePaths::resolve(&environment, Some(&self.at("installation"))).unwrap()
    }

    /// The command line, with the options after `ai-usage`.
    pub fn command(&self, line: &str) -> Command {
        let mut command = Command::new(self.program());
        command
            .args(line.split_whitespace())
            .env_clear()
            .envs(self.environment())
            .env("TZ", "Europe/Paris")
            .current_dir(self.at("work"))
            .stdin(Stdio::null());
        command
    }

    pub fn run(&self, line: &str) -> Answer {
        Answer::of(self.command(line).output().unwrap())
    }

    /// Puts the script in the place of the engine that is started for one command.
    pub fn engine(&self, script: &str) {
        write(self.at("work/once"), script).unwrap();
    }

    /// Makes a store with one old reading of one provider.
    pub fn fill(&self) {
        self.store_of(vec![reading()]);
    }

    /// Makes a store without any reading.
    pub fn found(&self) {
        self.store_of(Vec::new());
    }

    fn store_of(&self, readings: Vec<Value>) {
        let clock = Clock::frozen(GENERATED_AT.parse().unwrap());
        let mut writer = StoreWriter::open(&self.at("store/usage.sqlite"), &clock).unwrap();
        writer
            .transaction("test", |store| {
                store.execute(
                    "INSERT INTO usage_local_machine (singleton, machine_id, machine_label, updated_at)
                     VALUES (1, 'machine-1', 'Desk', ?1)",
                    [GENERATED_AT],
                )?;
                Ok(())
            })
            .unwrap();
        let batch = QuotaBatch {
            items: readings
                .into_iter()
                .map(|observation| QuotaItem {
                    observation,
                    source_event_key: None,
                })
                .collect(),
            cursors: Vec::new(),
            imported_at: GENERATED_AT.parse().unwrap(),
        };
        import_batch(&mut writer, &batch).unwrap();
        writer.quiesce().unwrap();
    }

    /// What the log of events holds, oldest first.
    pub fn events(&self) -> Vec<Value> {
        let files = read_dir(self.at("logs")).into_iter().flatten();
        let files = files.map(|file| file.unwrap().path());
        let mut files: Vec<_> = files
            .filter(|file| file.extension().is_some_and(|kind| kind == "ndjson"))
            .collect();
        files.sort();
        let texts = files.into_iter().map(|file| std::fs::read_to_string(file).unwrap());
        texts
            .flat_map(|text| {
                let lines = text.lines().map(|line| serde_json::from_str(line).unwrap());
                lines.collect::<Vec<Value>>()
            })
            .collect()
    }

    fn is_of_program(&self, path: &Path) -> bool {
        ["installation", "logs"]
            .into_iter()
            .any(|place| path.starts_with(self.at(place)))
    }

    /// Every file and its bytes, without the program, its log and what a reader leaves beside a store.
    pub fn files(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut files = BTreeMap::new();
        let mut left = vec![self.root.path().to_owned()];
        while let Some(directory) = left.pop() {
            for entry in read_dir(directory).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    left.push(path);
                } else if !self.is_of_program(&path) && !is_left_by_reader(&path) {
                    files.insert(path.clone(), std::fs::read(path).unwrap());
                }
            }
        }
        files
    }
}

fn is_left_by_reader(path: &Path) -> bool {
    path.extension().is_some_and(|extension| {
        extension == "sqlite-shm" || extension == "sqlite-wal" && path.metadata().is_ok_and(|file| file.len() == 0)
    })
}

#[derive(Debug, Eq, PartialEq)]
pub struct Answer {
    /// `None` for a program that a signal ended.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl Answer {
    pub fn of(output: Output) -> Self {
        Self {
            code: output.status.code(),
            stdout: String::from_utf8(output.stdout).unwrap(),
            stderr: String::from_utf8(output.stderr).unwrap(),
        }
    }

    pub fn failed(message: &str) -> Self {
        Self {
            code: Some(1),
            stdout: String::new(),
            stderr: format!("Error: {message}\n"),
        }
    }
}

/// What an event says, without its times and ids.
pub fn told(event: &Value) -> Value {
    json!({
        "annotations": event["annotations"],
        "boundary": event["boundary"],
        "error": event["error"],
        "outcome": event["outcome"],
        "services": event["services"],
    })
}

pub fn reading() -> Value {
    json!({
        "accountScope": null,
        "machineId": "machine-1",
        "machineLabel": "Desk",
        "observedAt": GENERATED_AT,
        "plan": "pro",
        "providerGeneratedAt": null,
        "providerKey": "codex",
        "providerLabel": "Codex",
        "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" },
        "state": "ok",
        "windows": [{
            "blocked": false,
            "group": "5h",
            "id": "primary",
            "label": "5h",
            "limitSeconds": 18000,
            "remainingPercent": null,
            "resetsAt": null,
            "scope": "provider",
            "usedPercent": 20,
        }],
    })
}

/// The entry of a source that was read.
pub fn source(id: SourceId) -> Value {
    let definition = id.definition();
    json!({
        "availability": "detected",
        "cadenceMs": definition.cadence.as_millis(),
        "id": id,
        "label": definition.label,
        "lastOutcome": "success",
        "lifecycle": "dormant",
        "policy": "enabled",
        "reason": { "code": "none" },
        "warnings": [],
    })
}

/// An engine that is ready.
pub fn status() -> Value {
    json!({
        "currentPublication": null,
        "degradedReason": null,
        "generatedAt": GENERATED_AT,
        "generation": 1,
        "instanceId": INSTANCE,
        "protocolVersion": 5,
        "readiness": "ready",
        "sourceControl": {
            "generatedAt": GENERATED_AT,
            "generation": 1,
            "instanceId": INSTANCE,
            "publication": {
                "acknowledgedRequestGeneration": 0,
                "dirty": false,
                "dirtyGeneration": 0,
                "lastOutcome": "not-run",
                "pendingDemand": false,
                "publishedGeneration": 0,
                "queued": false,
                "requestedGeneration": 0,
                "rtkCompletedGeneration": 0,
                "rtkRequiredGeneration": 0,
                "running": false,
            },
            "queueDepth": 0,
            "runningCount": 0,
            "sources": SourceId::ALL.map(source),
        },
        "storeSchemaVersion": 5,
    })
}
