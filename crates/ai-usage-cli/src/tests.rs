//! The answers of the reference to the same lines on the same stores. See `tests/golden/make.js`.

#[path = "../tests/support/content.rs"]
#[allow(unreachable_pub, reason = "the tests of the program share it")]
mod content;
mod files;
mod published;
mod report;
mod work;

use std::collections::BTreeMap;
use std::fs::{DirBuilder, File, Permissions, set_permissions};
use std::io::{Read as _, Seek as _};
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_config::paths::RuntimePaths;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::EventLog;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::Value;
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

use crate::output::Output;
use crate::program::{FAILED, Program, tell_failure};
use crate::style::Colours;

#[derive(Deserialize)]
struct Golden {
    answers: Vec<Answer>,
    machine: Machine,
    now: Timestamp,
    /// `None` where no store was ever made.
    stores: BTreeMap<String, Option<Content>>,
}

#[derive(Deserialize)]
struct Machine {
    id: String,
    label: String,
}

#[derive(Deserialize)]
struct Content {
    damage: Option<String>,
    /// `Some(None)` for a store that no engine wrote its machine in.
    #[serde(default, deserialize_with = "stated")]
    machine: Option<Unnamed>,
    readings: Vec<Value>,
}

struct Unnamed;

fn stated<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<Unnamed>, D::Error> {
    <()>::deserialize(deserializer).map(|()| Some(Unnamed))
}

#[derive(Debug, Deserialize)]
struct Answer {
    arguments: String,
    code: u8,
    stderr: String,
    stdout: String,
    store: String,
    zone: String,
}

fn make(database: &Path, content: Content, machine: &Machine, now: Timestamp) {
    private_directory(database.parent().unwrap());
    let mut writer = StoreWriter::open(database, &Clock::frozen(now)).unwrap();
    if content.machine.is_none() {
        writer
            .transaction("test", |store| {
                store.execute(
                    "INSERT INTO usage_local_machine (singleton, machine_id, machine_label, updated_at)
                     VALUES (1, ?1, ?2, '2026-07-15T12:00:00.000Z')",
                    [&machine.id, &machine.label],
                )?;
                Ok(())
            })
            .unwrap();
    }
    let items = content.readings.into_iter().map(|observation| QuotaItem {
        observation: observation.into(),
        source_event_key: None,
    });
    let batch = QuotaBatch {
        items: items.collect(),
        cursors: Vec::new(),
        imported_at: now,
    };
    import_batch(&mut writer, &batch).unwrap();
    if let Some(damage) = content.damage {
        writer
            .transaction("test", |store| Ok(store.execute_batch(&damage)?))
            .unwrap();
    }
    drop(writer);
}

fn private_directory(directory: &Path) {
    let mut builder = DirBuilder::new();
    builder.recursive(true).mode(0o700).create(directory).unwrap();
}

/// Where the machines of a test live.
fn private_place() -> TempDir {
    let place = TempDir::new().unwrap();
    set_permissions(place.path(), Permissions::from_mode(0o700)).unwrap();
    place
}

/// A home for each store, by the name of the store. `None` is a home without one.
fn homes_of<T>(
    place: &Path,
    stores: BTreeMap<String, Option<T>>,
    make: impl Fn(&Path, T),
) -> BTreeMap<String, PathBuf> {
    let home_of = |(index, (name, content)): (usize, (String, Option<T>))| {
        let home = place.join(index.to_string());
        private_directory(&home);
        if let Some(content) = content {
            make(&paths_in(&home).database, content);
        }
        (name, home)
    };
    stores.into_iter().enumerate().map(home_of).collect()
}

/// The program at one moment, which may start no engine.
fn program_at<'a>(home: &Path, now: Timestamp, zone: &str, cancelled: &'a CancellationToken) -> Program<'a> {
    Program {
        cancelled,
        clock: Clock::frozen(now),
        engine: PathBuf::from("/dev/null/no-engine"),
        is_terminal: false,
        log: EventLog::none(),
        paths: paths_in(home),
        zone: TimeZone::get(zone).unwrap(),
    }
}

fn paths_in(home: &Path) -> RuntimePaths {
    let state = home.join("engine");
    RuntimePaths {
        database: home.join(".config/ai-usage/usage-store.sqlite"),
        home: home.to_owned(),
        inbox: home.join("inbox"),
        installation: home.join("installation"),
        rendezvous: state.join("rendezvous.json"),
        state,
        temporary_root: home.to_owned(),
        working_directory: home.to_owned(),
    }
}

/// The exit code and both outputs.
async fn run(program: &Program<'_>, arguments: &[String]) -> (u8, [String; 2]) {
    let files = [(); 2].map(|()| tempfile::tempfile().unwrap());
    let [output, errors] = files
        .each_ref()
        .map(|file| Output::of(file, CancellationToken::new()).unwrap());
    let code = match program.run(arguments, &output, &errors).await {
        Ok(code) => code,
        Err(error) => {
            tell_failure(&error, &errors, Colours { are_shown: false }).await;
            FAILED
        }
    };
    let written = files.map(|mut file: File| {
        let mut text = String::new();
        file.rewind().unwrap();
        file.read_to_string(&mut text).unwrap();
        text
    });
    (code, written)
}

/// The code of the signal is the answer: see `main.rs`.
#[test]
fn an_interrupted_read_says_nothing() {
    let home = TempDir::new().unwrap();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let program = program_at(home.path(), Timestamp::UNIX_EPOCH, "UTC", &cancelled);
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for arguments in [["quota", "--stored"], ["quota", "--history"], ["report", "--stored"]] {
        let (_, written) = runtime.block_on(run(&program, &arguments.map(str::to_owned)));
        assert_eq!(written, ["", ""], "{arguments:?}");
    }
}

#[test]
fn stored_quotas_are_shown_as_the_reference_shows_them() {
    let golden: Golden = serde_json::from_str(include_str!("../tests/golden/quota.json")).unwrap();
    let place = private_place();
    let homes = homes_of(place.path(), golden.stores, |database, content| {
        make(database, content, &golden.machine, golden.now);
    });
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let cancelled = CancellationToken::new();
    let mut different = Vec::new();
    for answer in &golden.answers {
        let home = &homes[&answer.store];
        let program = program_at(home, golden.now, &answer.zone, &cancelled);
        let arguments: Vec<String> = std::iter::once("quota")
            .chain(answer.arguments.split(' '))
            .map(str::to_owned)
            .collect();
        let (code, [stdout, stderr]) = runtime.block_on(run(&program, &arguments));
        let stderr = stderr.replace(home.to_str().unwrap(), "<home>");
        if (code, &stdout, &stderr) != (answer.code, &answer.stdout, &answer.stderr) {
            different.push(format!(
                "{} on `{}`: {code}\n{stdout}{stderr}\ninstead of {}\n{}{}",
                answer.arguments, answer.store, answer.code, answer.stdout, answer.stderr
            ));
        }
    }
    assert!(
        different.is_empty(),
        "{} of {} answers are different.\n\n{}",
        different.len(),
        golden.answers.len(),
        different.join("\n\n")
    );
}
