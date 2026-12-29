//! The engine with the TypeScript programs it has to work with. They need `bun` and the installed packages, so these
//! tests only run when they are asked for:
//!
//! ```text
//! bun install --frozen-lockfile --ignore-scripts
//! cargo test -p ai-usage-engine --test live -- --ignored
//! ```
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

#[path = "live/exports.rs"]
mod exports;
mod handed;
#[path = "live/locks.rs"]
mod locks;
#[path = "live/merges.rs"]
mod merges;
#[path = "../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
mod story;
mod support;

use std::fs::Permissions;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::TargetId;
use ai_usage_control::source_control::{Availability, LastOutcome, Reason, Warning};
use ai_usage_platform::clock::Clock;
use older_stores::OlderStores;
use serde_json::{Value, json};
use support::{Engine, LONGEST, Machine, answering};
use tokio_util::sync::CancellationToken;

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

/// A TypeScript program of the repository, for the machine.
fn typescript(machine: &Machine, program: &str, arguments: &[&str]) -> std::process::Command {
    let path = std::env::var_os("PATH").unwrap();
    let bun = std::env::split_paths(&path)
        .map(|directory| directory.join("bun"))
        .find(|program| program.is_file())
        .unwrap_or_else(|| panic!("bun is not on the PATH"));
    // With such a directory, a library of the TypeScript engine starts a client of its own, and not the one of the tests.
    assert!(!machine.path("home/.claude").exists());
    let mut process = machine.program(bun);
    process
        .arg("--no-env-file")
        .arg(repository().join(program))
        .args(arguments)
        .env("NO_COLOR", "1");
    process
}

async fn run(machine: &Machine, program: &str, arguments: &[&str]) -> Output {
    let mut process = typescript(machine, program, arguments);
    tokio::task::spawn_blocking(move || process.output())
        .await
        .unwrap()
        .unwrap()
}

fn text(output: &[u8]) -> &str {
    std::str::from_utf8(output).unwrap()
}

#[tokio::test]
#[ignore = "runs the TypeScript client, which needs bun and the installed packages"]
async fn the_typescript_client_drives_the_engine() {
    let machine = Machine::new(&answering());
    let _engine = machine.serve().await;
    let paths = machine.paths();
    let rendezvous = paths.rendezvous.to_str().unwrap();
    let arguments = [rendezvous, TargetId::of(&paths).as_str()].map(str::to_owned);
    let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let output = run(&machine, "crates/ai-usage-engine/tests/live/client.js", &arguments).await;
    assert!(output.status.success(), "{output:?}");
    let understood: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(understood["status"]["readiness"], "ready");
    assert_eq!(understood["ran"]["state"], "succeeded");
    // The report of the start does not have the reading that the run made.
    let first = &understood["status"]["sourceControl"]["publication"]["revision"];
    let second = &understood["published"]["output"]["publication"]["revision"];
    assert!(
        first.is_string() && second.is_string() && first != second,
        "{first} {second}"
    );
    assert_eq!(understood["refused"]["code"], "command-failed");
    assert_eq!(understood["again"]["admission"], "coalesced");
    assert_eq!(understood["reused"]["error"]["code"], "command-rejected");
    assert_eq!(understood["late"]["disposition"], "already-completed");
    assert_eq!(understood["early"]["disposition"], "cancelled");
}

#[tokio::test]
#[ignore = "runs the TypeScript command line, which needs bun and the installed packages"]
async fn the_typescript_command_line_reads_a_store_that_only_this_engine_opened() {
    let machine = Machine::new(&answering());
    std::fs::remove_file(machine.path("home/.config/ai-usage/machine.json")).unwrap();
    let engine = machine.serve().await;
    machine.ran(SourceId::CodexUsageLimits).await;
    assert_eq!(engine.stop().await.0, Some(0));
    let stored = run(&machine, "apps/cli/src/main.ts", &["quota", "--stored", "--json"]).await;
    let shown: Value = serde_json::from_slice(&stored.stdout).unwrap_or_else(|_| panic!("{stored:?}"));
    assert_eq!(shown["providers"][0]["windows"][0]["usedPercent"], 20, "{shown}");
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn a_check_and_a_backup_say_what_the_typescript_engine_says() {
    let machine = Machine::new(&answering());
    let same = async |mode: &[&str]| {
        let expected = run(&machine, "apps/usage-engine/src/main.ts", mode).await;
        let found = machine.run(mode).await;
        assert_eq!(found.status.code(), expected.status.code(), "{found:?} {expected:?}");
        assert_eq!(text(&found.stderr), text(&expected.stderr));
        let of = |output: &Output| -> Value { serde_json::from_slice(&output.stdout).unwrap() };
        (of(&found), of(&expected))
    };
    let check = async || {
        let (found, expected) = same(&["check"]).await;
        assert_eq!(found, expected);
    };
    check().await;
    let engine = machine.serve().await;
    machine.ran(SourceId::CodexUsageLimits).await;
    check().await;

    let (mut found, mut expected) = same(&["backup", "--to", "copies"]).await;
    for report in [&mut found, &mut expected] {
        // Each copy has a name and a date of its own.
        assert!(report["file"].take().is_string());
        assert!(report["manifest"]["createdAt"].take().is_string(), "{report}");
        report["manifest"]["file"].take();
        report["manifest"]["sha256"].take();
    }
    assert_eq!(found, expected);

    engine.signal(rustix::process::Signal::KILL);
    engine.ended().await;
    check().await;
    std::fs::write(machine.path("state/rendezvous.json"), "{").unwrap();
    check().await;
}

#[tokio::test]
#[ignore = "runs the TypeScript engine and command line, which need bun and the installed packages"]
async fn the_typescript_command_line_drives_the_engine() {
    let machine = Machine::new("exit 3");
    // The other engine made the report.
    let publish = r#"{"command":{"command":"publish"},"commandId":"command-1","protocolVersion":5}"#;
    let published = run(&machine, "apps/usage-engine/src/main.ts", &["once", publish]).await;
    assert!(published.status.success(), "{published:?}");

    let engine = machine.serve().await;
    let revision = machine.status().await.source_control.publication.revision;
    assert!(revision.is_some());
    let first = run(&machine, "apps/cli/src/main.ts", &["quota"]).await;
    assert!(first.status.success(), "{first:?}");
    assert!(text(&first.stdout).contains("No stored provider usage-limit observation is available."));
    assert!(text(&first.stderr).contains("Codex"), "{first:?}");

    machine.behaves(&answering());
    let fresh = run(&machine, "apps/cli/src/main.ts", &["quota"]).await;
    assert!(fresh.status.success(), "{fresh:?}");
    let shown = text(&fresh.stdout);
    assert!(
        shown.contains("Codex subscription quota") && shown.contains("20%"),
        "{shown}"
    );
    let asked = machine.conversations();
    let stored = run(&machine, "apps/cli/src/main.ts", &["quota", "--stored", "--json"]).await;
    let stored: Value = serde_json::from_slice(&stored.stdout).unwrap();
    assert_eq!(stored["providers"][0]["windows"][0]["usedPercent"], 20);
    assert_eq!(machine.conversations(), asked);

    assert!(machine.ran(SourceId::CodexUsageLimits).await.last_success_at.is_some());
    // Two readings, and the same report.
    assert_eq!(machine.status().await.source_control.publication.revision, revision);

    let label = run(&machine, "apps/cli/src/main.ts", &["machine", "set-label", "Desk"]).await;
    assert!(label.status.success(), "{label:?}");
    assert!(text(&label.stdout).contains("Desk"), "{label:?}");
    assert_eq!(engine.stop().await.0, Some(0));
}

/// The notes that are not compared.
const ONLY_THERE: [&str; 9] = [
    // A quota reading changes no report of this engine, so it counts no change of the data for one, and publishes none.
    "dataTarget",
    "previousPublishedGeneration",
    "publicationDataGeneration",
    "requestTarget",
    "servedProjectionChanged",
    // Fewer reports are published, so fewer are deleted.
    "deletedBytes",
    "deletedRevisions",
    "deletedRows",
    "expiredRevisions",
];

/// What an engine told, one text for the start and the first command, one for each other command, and one for the stop.
///
/// It leaves out what only the TypeScript engine does: the publications that follow a quota reading, each with its
/// retention and its look at the branches of Work. Such a publication may also be the one that a command waits for, and is
/// not left out then. A publication and a run that a command asks for go on together, so their order is not compared.
fn told_by(mut events: Vec<Value>) -> Vec<String> {
    let mut told = Vec::new();
    for events in events.split_inclusive_mut(|event| event["boundary"] == "engine.command") {
        let asks_for_one = events.last().is_some_and(|event| {
            let command = event["annotations"]["command"].as_str();
            matches!(command, Some("publish" | "set-source-enabled"))
        });
        let is_later =
            |event: &Value, boundary| event["boundary"] == boundary && event["annotations"]["phase"] != "startup";
        let follows_a_reading = |event: &Value| {
            let count = |name: &str| event["annotations"][name].as_u64();
            is_later(event, "publication") && count("dataTarget") > count("previousPublishedGeneration")
        };
        let published = events.iter().filter(|event| is_later(event, "publication")).count();
        let not_asked_for = published.saturating_sub(usize::from(asks_for_one));
        let after_readings = events.iter().filter(|event| follows_a_reading(event)).count();
        let mut publications = after_readings.min(not_asked_for);
        let mut retentions = publications;
        let left_out = events
            .iter()
            .filter(|event| follows_a_reading(event))
            .take(publications);
        let mut looks_at_branches = left_out.filter(|event| event["annotations"]["changed"] == true).count();
        let mut lines = Vec::new();
        for event in events {
            let left_out = if follows_a_reading(event) {
                &mut publications
            } else if is_later(event, "retention") {
                &mut retentions
            } else if event["boundary"] == "work.branches" {
                &mut looks_at_branches
            } else {
                &mut 0
            };
            if *left_out > 0 {
                *left_out -= 1;
                continue;
            }
            let notes = event["annotations"].as_object_mut().unwrap();
            notes.retain(|name, _| !ONLY_THERE.contains(&name.as_str()));
            lines.push(story::summary(event));
        }
        lines.sort();
        told.push(lines.join("\n"));
    }
    told
}

/// The members of an event in their order, and which program wrote it. No instance has the id of another one.
fn frame(event: &Value) -> (Vec<&String>, Value) {
    let mut resource = event["resource"].clone();
    assert!(resource["instanceId"].take().is_string());
    let same = serde_json::json!([event["schemaVersion"], event["event"], resource]);
    (event.as_object().unwrap().keys().collect(), same)
}

/// A machine with a store of the last release, in which something was changed.
fn with_store(statement: &str) -> Machine {
    let stores = OlderStores::load();
    let machine = Machine::new(&answering());
    let store = machine.path("store/usage.sqlite");
    stores.build(stores.released_ones().last().unwrap(), &store);
    rusqlite::Connection::open(store)
        .unwrap()
        .execute_batch(statement)
        .unwrap();
    machine
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_tell_the_same_events() {
    // Half a character takes more bytes in a report of the TypeScript engine.
    let whole_characters = r"UPDATE usage_rows SET row_json = replace(row_json, '\ud83d', '');";
    let machine = || {
        let machine = with_store(&format!("{whole_characters} {}", story::OLD_SKILLS));
        story::spoil_registry(&machine);
        machine
    };
    let mut attempts = 0;
    let reference = loop {
        let reference = machine();
        let engine = typescript(&reference, "apps/usage-engine/src/main.ts", &["serve", "--port", "0"]);
        let engine = reference.ready(reference.start_program(engine)).await;
        story::tell(&reference, engine).await;
        // When one write takes too long, it drops its events for half a minute.
        let said = std::fs::read_to_string(reference.path("errors")).unwrap();
        if !said.contains("Wide-event file") {
            break reference;
        }
        attempts += 1;
        assert!(attempts < 3, "the machine is too busy: {said}");
    };
    let found = machine();
    let engine = found.serve().await;
    story::tell(&found, engine).await;
    let (expected, found) = (story::events(&reference), story::events(&found));
    for kind in ["migration", "source.run", "engine.command"] {
        let of_kind = |events: &[Value]| events.iter().position(|event| event["boundary"] == kind).unwrap();
        assert_eq!(frame(&found[of_kind(&found)]), frame(&expected[of_kind(&expected)]));
    }
    let (expected, found) = (told_by(expected), told_by(found));
    assert_eq!(expected.len(), 13, "one for each command, and the stop");
    for (found, expected) in found.iter().zip(&expected) {
        assert_eq!(found, expected);
    }
    assert_eq!(found.len(), expected.len());
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_tell_the_same_of_a_single_command() {
    for behaviour in [answering(), "exit 3".to_owned()] {
        let ask = r#"{"command":{"command":"run-source","sourceId":"codex.usage-limits"},"commandId":"one","protocolVersion":5}"#;
        let reference = Machine::new(&behaviour);
        let output = run(&reference, "apps/usage-engine/src/main.ts", &["once", ask]).await;
        let found = Machine::new(&behaviour);
        assert_eq!(found.run(&["once", ask]).await.status.code(), output.status.code());
        let told = told_by(story::events(&found));
        assert_eq!(told, told_by(story::events(&reference)));
        assert!(told.concat().contains("source.run"), "{told:?}");

        // Then a stored reading cannot be read, and there is no new one.
        for machine in [&reference, &found] {
            let store = rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
            let damage = "UPDATE provider_quota_observations SET reset_credits_json = '{'";
            store.execute(damage, []).unwrap();
            machine.behaves("exit 3");
        }
        run(&reference, "apps/usage-engine/src/main.ts", &["once", ask]).await;
        found.run(&["once", ask]).await;
        let told = told_by(story::events(&found));
        assert_eq!(told, told_by(story::events(&reference)));
        assert!(told[1].contains(r#""inputCount":0"#), "{told:?}");
    }
}

/// The engine of either language.
async fn serve(machine: &Machine, is_reference: bool) -> Engine {
    if !is_reference {
        return machine.serve().await;
    }
    let engine = typescript(machine, "apps/usage-engine/src/main.ts", &["serve", "--port", "0"]);
    machine.ready(machine.start_program(engine)).await
}

/// Stops an engine whose log is compared. Either one drops events for half a minute when the disk takes more than a second
/// for one of them, and says so.
async fn stop_with_a_whole_log(engine: Engine) {
    let (code, said) = engine.stop().await;
    assert!(
        !said.contains("[wide-event"),
        "the machine is too slow for its log: {said}"
    );
    assert_eq!(code, Some(0));
}

async fn ask(machine: &Machine, command: Command) -> Result<ai_usage_control::output::Output, ErrorCode> {
    let ended = machine
        .client()
        .complete(&Execution::new(command, 5), &CancellationToken::new())
        .await;
    ended.map(|ended| ended.output).map_err(|error| error.code())
}

/// Every run of the Sessions of Codex, however it ends, and whatever it changes.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_tell_the_same_of_a_collection_of_sessions() {
    const SESSIONS: SourceId = SourceId::CodexSessions;
    let run = || Command::RunSource { source_id: SESSIONS };
    let used = |input: u64| {
        let used =
            json!({ "input_tokens": input, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": input + 10 });
        json!({ "type": "token_count", "info": { "total_token_usage": used, "last_token_usage": used } })
    };
    let copied = json!({ "type": "task_started", "turn_id": "external-import-turn-1" });
    let mut told = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("exit 3");
        let sessions = machine.path("home/.codex/sessions");
        let write = |id: &str, event: &Value, rest: &str| {
            let meta = json!({ "id": id, "cwd": "/work/parser", "originator": "codex_cli_rs", "source": "cli" });
            let line = |kind: &str, payload: &Value| {
                let record = json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": kind, "payload": payload });
                format!("{record}\n")
            };
            let text = [line("session_meta", &meta), line("event_msg", event), rest.to_owned()].concat();
            let directory = sessions.join("2026/05/01");
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(directory.join(format!("rollout-2026-05-01T10-00-00-{id}.jsonl")), text).unwrap();
        };
        write("one", &used(100), "");
        write("two", &used(200), "{\"cut\n");
        let engine = serve(&machine, is_reference).await;
        machine.ran(SESSIONS).await;
        let mut ended = vec![ask(&machine, run()).await];
        write("one", &used(300), "");
        write("two", &copied, "");
        for _ in 0..2 {
            ended.push(ask(&machine, run()).await);
        }
        stop_with_a_whole_log(engine).await;
        // The same Session is seen again, some hours later.
        rusqlite::Connection::open(machine.path("store/usage.sqlite"))
            .unwrap()
            .execute("UPDATE usage_rows SET last_seen_at = '2026-05-01T10:00:00.000Z'", [])
            .unwrap();
        let engine = serve(&machine, is_reference).await;
        machine.ran(SESSIONS).await;
        std::fs::remove_dir_all(&sessions).unwrap();
        std::fs::write(&sessions, "").unwrap();
        ended.push(ask(&machine, run()).await);
        stop_with_a_whole_log(engine).await;
        let mut runs = Vec::new();
        for mut event in story::events(&machine) {
            let notes = event["annotations"].as_object_mut().unwrap();
            if notes.get("sourceId") != Some(&json!("codex.sessions")) {
                continue;
            }
            // Sources that this engine does not have count changes of their own.
            if let Some(generation) = notes.get_mut("publicationDataGeneration") {
                assert!(generation.take().is_u64());
            }
            runs.push(story::summary(&event));
        }
        told.push((ended, runs));
    }
    let [(expected_ends, expected), (ends, found)] = told.as_slice() else {
        unreachable!();
    };
    assert_eq!(found, expected);
    assert_eq!(ends, expected_ends);
    assert_eq!(found.len(), 6, "{found:?}");
}

const SETTINGS: &str = "home/.config/ai-usage/config.json";

/// What an engine tells of a source: what it knows after each run, what it answers, and its log.
#[derive(Debug, PartialEq)]
struct Told {
    known: Vec<Known>,
    answers: Vec<Result<ai_usage_control::output::Output, ErrorCode>>,
    runs: Vec<String>,
}

#[derive(Debug, PartialEq)]
struct Known {
    availability: Availability,
    reason: Reason,
    outcome: LastOutcome,
    counts: [Option<u64>; 2],
    warnings: Vec<Warning>,
}

/// What an engine knows of a source once no run of it goes on.
async fn known_of(machine: &Machine, source_id: SourceId) -> Known {
    let deadline = Instant::now() + LONGEST;
    loop {
        let status = machine.status().await;
        let mut entries = status.source_control.sources.into_iter();
        let entry = entries.find(|entry| entry.id == source_id).unwrap();
        if entry.last_finished_at >= entry.last_started_at {
            return Known {
                availability: entry.availability,
                reason: entry.reason,
                outcome: entry.last_outcome,
                counts: [entry.input_count, entry.output_count],
                warnings: entry.warnings,
            };
        }
        assert!(Instant::now() < deadline, "{entry:?}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Its bytes are no text in UTF-8.
const NO_TEXT: &[u8] = b"{ \"synthetic\": \"\xff\" }";

/// What somebody does to a file.
enum Change<'a> {
    Writes(&'a [u8]),
    /// Nobody may read it.
    Locks,
    Removes,
    /// A directory in its place, which others may read.
    Shares,
}

/// Both engines run a source again after each change of a file, and tell the same.
async fn told_by_both(source_id: SourceId, prepare: impl Fn(&Machine), changes: &[(&str, Change<'_>)]) -> Told {
    let mut told = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("exit 3");
        prepare(&machine);
        let engine = serve(&machine, is_reference).await;
        machine.ran(source_id).await;
        let mut known = vec![known_of(&machine, source_id).await];
        let mut answers = Vec::new();
        for (name, change) in changes {
            let path = machine.path(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            match change {
                Change::Writes(text) => std::fs::write(path, text).unwrap(),
                Change::Locks => std::fs::set_permissions(path, Permissions::from_mode(0o000)).unwrap(),
                Change::Removes => std::fs::remove_file(path).unwrap(),
                Change::Shares => {
                    std::fs::create_dir(&path).unwrap();
                    std::fs::set_permissions(path, Permissions::from_mode(0o755)).unwrap();
                }
            }
            answers.push(ask(&machine, Command::RunSource { source_id }).await);
            known.push(known_of(&machine, source_id).await);
        }
        stop_with_a_whole_log(engine).await;
        let mut runs = story::events(&machine);
        runs.retain(|event| event["annotations"]["sourceId"] == source_id.as_str());
        for event in &mut runs {
            // Sources that this engine does not have count changes of their own.
            event["annotations"]
                .as_object_mut()
                .unwrap()
                .remove("publicationDataGeneration");
        }
        told.push(Told {
            known,
            answers,
            runs: runs.iter().map(story::summary).collect(),
        });
    }
    let [expected, found] = <[Told; 2]>::try_from(told).unwrap();
    assert_eq!(found, expected);
    found
}

/// Somebody writes the settings that the source reads, or changes what the application keeps for it.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_keep_what_they_know_of_a_source_that_is_misconfigured_while_they_serve() {
    const KEPT: &str = "installation/.ai-usage/cursor-exports";
    /// Of a request that no conversation has.
    const EXPORT: &[u8] =
        b"Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost
2026-06-01T10:00:00.000Z,one@example.com,Included,gpt-5,0,7,0,0,0.1\n";
    let used = |machine: &Machine| {
        let database = machine.path("home/.config/Cursor/User/globalStorage/state.vscdb");
        std::fs::create_dir_all(database.parent().unwrap()).unwrap();
        rusqlite::Connection::open(&database)
            .unwrap()
            .execute_batch(
                r#"CREATE TABLE cursorDiskKV (key, value); INSERT INTO cursorDiskKV VALUES
                ('bubbleId:one:1', '{"type":2,"tokenCount":{"inputTokens":5}}');"#,
            )
            .unwrap();
    };
    let changes = [
        (SETTINGS, Change::Writes(b"{")),
        (SETTINGS, Change::Writes(br#"{ "cursor": { "clusterGapMs": "long" } }"#)),
        (SETTINGS, Change::Writes(NO_TEXT)),
        (SETTINGS, Change::Writes(b"{}")),
        (KEPT, Change::Writes(b"no directory")),
        (KEPT, Change::Removes),
        ("installation/usage.csv", Change::Writes(EXPORT)),
        (
            SETTINGS,
            Change::Writes(br#"{ "cursor": { "usageExportPaths": ["usage.csv"] } }"#),
        ),
        (KEPT, Change::Shares),
    ];
    let Told { known, runs, .. } = told_by_both(SourceId::CursorSessions, used, &changes).await;
    assert_eq!(runs.len(), 10, "{runs:?}");
    let counts = |index: usize| known[index].counts;
    assert_eq!([counts(1), counts(2), counts(3), counts(5)], [counts(0); 4]);
    assert_eq!([counts(8), counts(9)], [[Some(2); 2]; 2]);
}

/// Somebody writes the settings while the engine serves, breaks them, puts them right, and wants no pull requests any more.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_tell_the_same_of_pull_requests_while_the_settings_change() {
    let followed = |machine: &Machine| {
        let gh = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs/gh");
        std::os::unix::fs::symlink(gh, machine.path("programs/gh")).unwrap();
        let title = json!({
            "isDraft": false, "number": 1, "title": "Water the beds", "updatedAt": "2026-05-01T10:00:00Z",
            "url": "https://github.com/example/garden/pull/1",
        });
        let with = |more: &Value| {
            let members = title.as_object().unwrap().iter().chain(more.as_object().unwrap());
            Value::from_iter(members.map(|(name, value)| (name.clone(), value.clone())))
        };
        let found = with(&json!({ "repository": { "nameWithOwner": "example/garden" } }));
        let shown = with(&json!({ "baseRefName": "main", "headRefName": "beds", "state": "OPEN" }));
        std::fs::create_dir_all(machine.path("programs/example/garden")).unwrap();
        let write = |name: &str, answer: &Value| std::fs::write(machine.path(name), format!("{answer}\n")).unwrap();
        write("programs/token-of-active--author=@me", &json!([found]));
        write("programs/example/garden/1", &shown);
    };
    let changes = [
        (SETTINGS, Change::Writes(b"{")),
        (SETTINGS, Change::Writes(br#"{ "github": { "enabled": "yes" } }"#)),
        (SETTINGS, Change::Writes(NO_TEXT)),
        (SETTINGS, Change::Locks),
        (SETTINGS, Change::Removes),
        (SETTINGS, Change::Writes(br#"{ "github": { "enabled": false } }"#)),
        (SETTINGS, Change::Removes),
    ];
    let Told { known, runs, .. } = told_by_both(SourceId::GithubPullRequests, followed, &changes).await;
    let counts: Vec<_> = known.iter().map(|known| known.counts.map(Option::unwrap)).collect();
    assert_eq!(counts, [[1, 1], [1, 1], [1, 1], [1, 1], [1, 1], [1, 1], [0, 0], [0, 0]]);
    // One that is switched off is not there to be run, until it is looked for again.
    assert_eq!(runs.len(), 7, "{runs:?}");
    assert!(runs.iter().any(|run| run.contains("EACCES")), "{runs:?}");
}

/// Where Claude Desktop keeps its Sessions.
const REGISTRY: &str = "home/.config/Claude/claude-code-sessions/account/home";

/// Claude Desktop has a Session in a directory of this name, about which it also says something else.
fn works_in(machine: &Machine, name: &str, mut session: Value) {
    let (registry, directory) = (machine.path(REGISTRY), machine.path(name));
    std::fs::create_dir_all(&registry).unwrap();
    std::fs::create_dir_all(&directory).unwrap();
    session["cliSessionId"] = json!(name);
    session["createdAt"] = json!(0);
    session["cwd"] = json!(directory);
    session["isArchived"] = json!(false);
    session["lastActivityAt"] = json!(Clock::from_environment().unwrap().now().as_millisecond());
    session["sessionId"] = json!(format!("local_{name}"));
    std::fs::write(registry.join(format!("local_{name}.json")), session.to_string()).unwrap();
}

/// The next look after the start is due after minutes.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_look_at_a_checkout_as_soon_as_claude_desktop_names_it() {
    const CHECKOUTS: SourceId = SourceId::CheckoutsStatus;
    const DESKTOP: SourceId = SourceId::ClaudeDesktopSessions;
    /// It knows no last commit.
    const GIT: &str = r#"#!/bin/sh
        case "$*" in *status*) printf '# branch.oid (initial)\n# branch.head main\n? file\n' ;; *) exit 1 ;; esac"#;
    let run = |source_id| Command::RunSource { source_id };
    let mut told = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("exit 3");
        let git = machine.path("programs/git");
        std::fs::write(&git, GIT).unwrap();
        std::fs::set_permissions(git, Permissions::from_mode(0o755)).unwrap();
        // Those after the one that was asked for. Its own event can come later than the answer.
        let looks = || {
            let mut events = story::events(&machine);
            events.retain(|event| event["annotations"]["sourceId"] == CHECKOUTS.as_str());
            let asked = |event: &Value| event["annotations"]["trigger"] == "manual";
            events
                .into_iter()
                .skip_while(|event| !asked(event))
                .skip(1)
                .collect::<Vec<_>>()
        };
        works_in(&machine, "one", json!({ "title": "One" }));
        let engine = serve(&machine, is_reference).await;
        machine.ran(DESKTOP).await;
        machine.ran(CHECKOUTS).await;
        ask(&machine, run(CHECKOUTS)).await.unwrap();
        for (name, title) in [("one", "Another title"), ("two", "Two")] {
            works_in(&machine, name, json!({ "title": title }));
            ask(&machine, run(DESKTOP)).await.unwrap();
        }
        let deadline = Instant::now() + LONGEST;
        while looks().is_empty() {
            assert!(
                Instant::now() < deadline,
                "nothing looked at the new one: {}",
                engine.errors()
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        stop_with_a_whole_log(engine).await;
        let looks: Vec<String> = looks().iter().map(story::summary).collect();
        let mut found = rows_of(&machine, "checkout_status_observations");
        for look in &mut found {
            // Its number and its date.
            look.remove(3);
            look.remove(0);
        }
        found.sort();
        found.dedup();
        let mut ran = rows_of(&machine, "work_fact_run_state");
        ran.retain(|run| run[0].contains(CHECKOUTS.as_str()));
        for run in &mut ran {
            run.remove(2);
        }
        told.push((looks, found, ran));
    }
    let [expected, found] = told.as_slice() else {
        unreachable!();
    };
    assert_eq!(found, expected);
    let (looks, found, _) = found;
    assert_eq!((looks.len(), found.len()), (1, 2), "{looks:?} {found:?}");
    assert!(looks[0].contains("dependency"), "{looks:?}");
}

/// What is stored of the Jira issues: the looks at them, what is left to look at, those of the login, and what the last run
/// said of itself. The dates of the engine are left out.
fn issues_of(machine: &Machine) -> [Vec<Vec<String>>; 4] {
    let undated = |table, dates: &[usize]| {
        let mut rows = rows_of(machine, table);
        for row in &mut rows {
            for date in dates.iter().rev() {
                assert!(row.remove(*date).starts_with("Text(\"20"), "{table}: {row:?}");
            }
        }
        rows
    };
    let left = "(SELECT machine_id, json_remove(state_json, '$.checkedThrough', '$.fullScanAt'),
                   json_extract(state_json, '$.checkedThrough') = json_extract(state_json, '$.fullScanAt')
                 FROM jira_sync_state)";
    [
        undated("jira_issue_observations", &[3]),
        rows_of(machine, left),
        undated("work_jira_intake", &[2, 4]),
        undated(
            "(SELECT * FROM work_fact_run_state WHERE source_id = 'jira.issues')",
            &[2],
        ),
    ]
}

/// There are more than one run looks at, so the next one comes long before it is due. Then nobody is signed in any more,
/// some change while no engine is there, Claude Desktop names another one, and `acli` goes away.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_look_at_the_same_jira_issues() {
    const JIRA: SourceId = SourceId::JiraIssues;
    const DESKTOP: SourceId = SourceId::ClaudeDesktopSessions;
    let run = |source_id| Command::RunSource { source_id };
    let mut told = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("exit 3");
        let programs = machine.path("programs");
        let acli = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs/acli");
        std::os::unix::fs::symlink(acli, programs.join("acli")).unwrap();
        let settings = machine.path(SETTINGS);
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::write(settings, r#"{ "jira": { "handedOffStatuses": [" In review "] } }"#).unwrap();
        let answers = |name: &str, answer: &Value, code: i32| {
            std::fs::write(programs.join(name), format!("{answer}\n")).unwrap();
            std::fs::write(programs.join(format!("{name}.code")), format!("{code}\n")).unwrap();
        };
        let finds = |search: &str, numbers: Vec<u64>| {
            let found = numbers.iter().map(|number| json!({ "key": format!("KEY-{number}") }));
            answers(search, &found.collect(), 0);
        };
        let shows = |number: u64, status: &str| {
            let status = json!({ "name": status, "statusCategory": { "key": "indeterminate" } });
            let comment =
                json!({ "author": { "displayName": "Somebody" }, "body": "Peas", "created": "2026-05-01T10:00:00Z" });
            let fields = json!({
                "assignee": { "displayName": "Somebody" }, "comment": { "comments": [comment], "total": 3 },
                "parent": { "key": "KEY-100" }, "status": status, "summary": format!("Water bed {number}"),
                "updated": "2026-05-01T12:00:00.000+0200",
            });
            answers(&format!("KEY-{number}"), &json!({ "fields": fields }), 0);
        };
        let runs = || {
            let mut events = story::events(&machine);
            events.retain(|event| event["annotations"]["sourceId"] == JIRA.as_str());
            events
        };
        // What an engine knows and has asked for by the time that this many runs are over.
        let after = async |count: usize| {
            let deadline = Instant::now() + LONGEST;
            while runs().len() < count {
                let told: Vec<String> = runs().iter().map(story::summary).collect();
                assert!(
                    Instant::now() < deadline,
                    "there are fewer runs than {count}: {told:#?}"
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let asked = programs.join("asked");
            let text = std::fs::read_to_string(&asked).unwrap_or_default();
            drop(std::fs::remove_file(asked));
            // Several are asked for at once.
            let mut asked: Vec<String> = text.lines().map(str::to_owned).collect();
            asked.sort();
            (known_of(&machine, JIRA).await, issues_of(&machine), asked)
        };
        // Nothing looks for Claude Desktop again once an engine has started.
        std::fs::create_dir_all(machine.path(REGISTRY)).unwrap();
        (1..=30).for_each(|number| shows(number, "To do"));
        answers("KEY-2", &json!({ "status": 404 }), 1);
        answers("KEY-5", &json!([]), 0);
        finds("assigned", (1..=25).collect());
        let engine = serve(&machine, is_reference).await;
        let mut seen = vec![after(2).await];

        answers("assigned", &json!({ "status": 401 }), 1);
        let mut answered = vec![ask(&machine, run(JIRA)).await];
        seen.push(after(3).await);
        stop_with_a_whole_log(engine).await;

        // The question about changes names whole minutes.
        let minutes_ago = Clock::from_environment().unwrap().now() - Duration::from_secs(600);
        let checked = "UPDATE jira_sync_state SET state_json = json_set(state_json, '$.checkedThrough', ?)";
        rusqlite::Connection::open(machine.path("store/usage.sqlite"))
            .unwrap()
            .execute(checked, [format!("{minutes_ago:.3}")])
            .unwrap();
        finds("assigned", (1..=25).filter(|number| *number != 7).collect());
        finds("changed", vec![3, 21]);
        shows(3, "In Review");
        shows(21, "Done");
        let engine = serve(&machine, is_reference).await;
        seen.push(after(4).await);

        works_in(&machine, "one", json!({ "branch": "feat/KEY-30", "title": "" }));
        answered.push(ask(&machine, run(DESKTOP)).await);
        seen.push(after(5).await);
        // It names no other issue, so nothing looks before it is asked to.
        works_in(&machine, "one", json!({ "branch": "fix/KEY-30", "title": "" }));
        answered.push(ask(&machine, run(DESKTOP)).await);
        answered.push(ask(&machine, run(JIRA)).await);
        seen.push(after(6).await);

        std::fs::remove_file(programs.join("acli")).unwrap();
        for _ in 0..2 {
            answered.push(ask(&machine, run(JIRA)).await);
            seen.push(after(7).await);
        }
        stop_with_a_whole_log(engine).await;
        let mut runs = runs();
        for event in &mut runs {
            // Sources that this engine does not have count changes of their own.
            let notes = event["annotations"].as_object_mut().unwrap();
            notes.remove("publicationDataGeneration");
        }
        let runs: Vec<String> = runs.iter().map(story::summary).collect();
        told.push((seen, answered, runs));
    }
    let [(expected_seen, expected_answers, expected_runs), (seen, answered, runs)] = told.as_slice() else {
        unreachable!();
    };
    for (index, (found, expected)) in seen.iter().zip(expected_seen).enumerate() {
        assert_eq!(found, expected, "look {index}");
    }
    assert_eq!(answered, expected_answers);
    assert_eq!(runs, expected_runs);
    // Each one was looked at once, two that changed and the one of Claude Desktop too, and one at each run. The store keeps
    // the last five looks at an issue.
    let looks: Vec<usize> = seen.iter().map(|(_, [looks, ..], _)| looks.len()).collect();
    assert_eq!(looks, [26, 27, 30, 32, 32, 32, 32], "{runs:?}");
    assert_eq!(runs.len(), 7, "{runs:?}");
    assert!(runs[4].contains("dependency") && runs[5].contains("manual"), "{runs:?}");
}

/// What both clients answer, whatever they are asked. `other` comes before the answers below it.
fn clients(other: &str) -> String {
    let account = json!({ "type": "chatgpt", "email": "person@example.test" });
    let limits = json!({ "accountId": "account-one", "rateLimits": { "primary": { "usedPercent": 20 } } });
    let signed_in = json!({ "loggedIn": true, "authMethod": "claude.ai", "orgId": "org-one" });
    format!(
        r#"case "$(basename "$0") $*" in
        {other}
        *' --version') say '1.2.3' ;;
        'claude auth status') say '{signed_in}' ;;
        'codex login status') ;;
        *) ask; say '{{"id":1,"result":{{}}}}'; ask
           ask; say '{{"id":2,"result":{{"account":{account}}}}}'
           ask; say '{{"id":3,"result":{limits}}}'; ask ;;
        esac"#
    )
}

/// The rows of a table, each a list of its columns as text.
fn rows_of(machine: &Machine, table: &str) -> Vec<Vec<String>> {
    let root = machine.path("");
    let root = root.to_str().unwrap().trim_end_matches('/');
    let store = rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
    let mut statement = store.prepare(&format!("SELECT * FROM {table} ORDER BY 1, 2")).unwrap();
    let columns = statement.column_count();
    let row = |row: &rusqlite::Row<'_>| {
        let text = |column| Ok(format!("{:?}", row.get::<_, rusqlite::types::Value>(column)?).replace(root, "<root>"));
        (0..columns).map(text).collect::<Result<Vec<_>, _>>()
    };
    statement.query_map([], row).unwrap().map(Result::unwrap).collect()
}

/// What is stored of the installed clients: the observations without their dates, and the accounts, which name the
/// observation of the same client that has their date.
fn executors_of(machine: &Machine) -> [Vec<Vec<String>>; 2] {
    let mut seen = rows_of(machine, "executor_observations");
    let mut accounts = rows_of(machine, "executor_account_changes");
    for account in &mut accounts {
        let harness = account[1].clone();
        for date in account.iter_mut().skip(3).filter(|date| *date != "Null") {
            let of_the_date = seen.iter().find(|row| row[2] == harness && row[3] == *date);
            *date = of_the_date.unwrap()[0].clone();
        }
    }
    for row in &mut seen {
        row.remove(3);
    }
    [seen, accounts]
}

/// The installed clients are looked at once by each engine that starts.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_observe_the_same_clients_at_each_start() {
    const EXECUTORS: SourceId = SourceId::ExecutorsCapabilities;
    let clients_of_starts = [
        clients(""),
        clients(""),
        clients(r#"'claude auth status') say '{"loggedIn":true,"orgId":"org-two"}' ;;"#),
        clients("'claude auth status' | 'codex login status') exit 1 ;;"),
        clients("'claude --version') stay ;; 'codex app-server'*) say 'person@example.test' ;;"),
        clients(r"'codex --version') printf '1.2\t(x)' ;;"),
        clients("*' --version') while :; do say '1.2.3 of a client that goes on and on'; done ;;"),
        clients(""),
    ];
    let mut told = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("");
        machine.install("claude");
        let mut starts = Vec::new();
        // What each engine says is lost when the next one starts.
        let mut said = String::new();
        for (index, behaviour) in clients_of_starts.iter().enumerate() {
            machine.behaves_always(behaviour);
            // Then one client is there, and then none.
            match clients_of_starts.len() - index {
                2 => std::fs::remove_file(machine.path("programs/claude")).unwrap(),
                1 => std::fs::remove_file(machine.path("programs/codex")).unwrap(),
                _ => {}
            }
            let engine = serve(&machine, is_reference).await;
            let entry = if machine.path("programs/codex").exists() {
                machine.ran(SourceId::CodexUsageLimits).await;
                machine.ran(EXECUTORS).await
            } else {
                // Every source was looked for once the last one was.
                let deadline = Instant::now() + LONGEST;
                loop {
                    let sources = machine.status().await.source_control.sources;
                    let entry = |id| sources.iter().find(|entry| entry.id == id).unwrap().clone();
                    let last = entry(SourceId::JiraIssues).reason.message;
                    if last != Some("Source detection has not completed.".to_owned()) {
                        break entry(EXECUTORS);
                    }
                    assert!(Instant::now() < deadline, "{sources:?}");
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            };
            assert_eq!(engine.stop().await.0, Some(0));
            said += &std::fs::read_to_string(machine.path("errors")).unwrap();
            starts.push((
                (entry.availability, entry.lifecycle, entry.reason, entry.last_outcome),
                (entry.input_count, entry.output_count, entry.warnings),
                entry.last_success_at.is_some(),
                executors_of(&machine),
                machine.noted("calls"),
            ));
        }
        if !is_reference {
            machine.has_no_client_left().await;
        }
        let mut runs = story::events(&machine);
        runs.retain(|event| event["annotations"]["sourceId"] == "executors.capabilities");
        let runs: Vec<String> = runs.iter().map(story::summary).collect();
        assert!(!said.is_empty());
        for personal in ["person@example.test", "org-one", "org-two", "account-one"] {
            assert!(!said.contains(personal) && !format!("{starts:?}{runs:?}").contains(personal));
        }
        told.push((starts, runs));
    }
    let [(expected_starts, expected_runs), (starts, runs)] = told.as_slice() else {
        unreachable!();
    };
    for (index, (found, expected)) in starts.iter().zip(expected_starts).enumerate() {
        assert_eq!(found, expected, "start {index}");
    }
    assert_eq!(runs, expected_runs);
    assert_eq!(runs.len(), clients_of_starts.len() - 1);
}

/// The store has another name than the configuration, and neither can be changed.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_end_the_same_when_a_name_could_not_be_put_back() {
    let mut ends = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("exit 3");
        let engine = serve(&machine, is_reference).await;
        machine.ran(SourceId::CodexUsageLimits).await;
        let lock = machine.path("home/.config/ai-usage/machine.json.lock");
        std::os::unix::fs::symlink("elsewhere", &lock).unwrap();
        let store = || rusqlite::Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let rename = || Command::SetMachineLabel {
            label: "Desk".to_owned(),
        };
        // The store takes the name before back, and then it does not.
        let put_back = ask(&machine, rename()).await;
        let kept = "CREATE TRIGGER kept BEFORE UPDATE ON usage_local_machine WHEN OLD.machine_label = 'Desk'
                    BEGIN SELECT RAISE(ABORT, 'kept'); END";
        store().execute_batch(kept).unwrap();
        let renamed = ask(&machine, rename()).await;
        let readiness = machine.status().await.readiness;
        let refused = ask(&machine, Command::Publish).await;
        let (code, said) = engine.stop().await;
        let last_words: Vec<String> = said.lines().rev().take(2).map(str::to_owned).collect();
        let mut commands = story::events(&machine);
        commands.retain(|event| event["boundary"] == "engine.command");
        let commands: Vec<String> = commands.iter().map(story::summary).collect();
        // Either engine puts right what the other one left.
        store().execute_batch("DROP TRIGGER kept").unwrap();
        std::fs::remove_file(&lock).unwrap();
        let engine = serve(&machine, !is_reference).await;
        assert_eq!(engine.stop().await.0, Some(0));
        let named: String = store()
            .query_row("SELECT machine_label FROM usage_local_machine", [], |row| row.get(0))
            .unwrap();
        assert_eq!(named, "Machine one");
        ends.push(((put_back, renamed, readiness, refused), code, last_words, commands));
    }
    assert_eq!(ends[1], ends[0]);
    assert_eq!((ends[0].1, ends[0].3.len()), (Some(1), 2));
}

/// What a program copied for a terminal, one text for each event, without what is never the same twice. It leaves out the
/// events that only the TypeScript engine has. A success shows its steps or not by how long they took, so at `info` only
/// its first line is compared.
fn shown_by(output: &Output, level: &str) -> Vec<String> {
    let is_first = |line: &str| line.get(8..9) == Some(".") && line.contains("Z  \u{1b}[");
    let mut events: Vec<Vec<String>> = Vec::new();
    for line in text(&output.stderr).lines() {
        if is_first(line) {
            events.push(Vec::new());
        } else if line.starts_with("usage-engine ") {
            continue;
        }
        let is_shared = |word: &&str| !word.split_once('=').is_some_and(|(name, _)| ONLY_THERE.contains(&name));
        let words = line
            .split(' ')
            .filter(is_shared)
            .map(|word| match word.split_once('=') {
                Some((name @ ("event" | "instance" | "publishedAt" | "queueDelayMs" | "revision"), _)) => {
                    format!("{name}=")
                }
                _ if word.ends_with("ms") && word.starts_with(|first: char| first.is_ascii_digit()) => "ms".to_owned(),
                _ if is_first(line) && word.ends_with('Z') => "time".to_owned(),
                _ => word.to_owned(),
            });
        let words: Vec<String> = words.collect();
        events.last_mut().unwrap().push(words.join(" "));
    }
    events.retain(|event| {
        let has = |text: &str| event.iter().any(|line| line.contains(text));
        // The report of the start has no request before it.
        !(event[0].contains("  publication  ") && has("queueDelayMs="))
    });
    if level == "info" {
        for event in &mut events {
            if event[0].contains('✓') {
                event.truncate(1);
            }
        }
    }
    let mut events: Vec<String> = events.iter().map(|event| event.join("\n")).collect();
    events.sort();
    events.dedup();
    events
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_show_the_same_on_a_terminal() {
    let ask =
        r#"{"command":{"command":"run-source","sourceId":"codex.usage-limits"},"commandId":"one","protocolVersion":5}"#;
    for behaviour in [answering(), "exit 3".to_owned()] {
        for level in ["debug", "info", "warn", "error"] {
            let show = async |machine: &Machine, mut engine: std::process::Command| {
                engine
                    .args(["once", ask])
                    .env("LOG_FORMAT", "pretty")
                    .env("LOG_LEVEL", level);
                let output = tokio::task::spawn_blocking(move || engine.output())
                    .await
                    .unwrap()
                    .unwrap();
                assert!(!story::events(machine).is_empty());
                shown_by(&output, level)
            };
            let reference = Machine::new(&behaviour);
            let engine = typescript(&reference, "apps/usage-engine/src/main.ts", &[]);
            let expected = show(&reference, engine).await;
            let found = Machine::new(&behaviour);
            let engine = found.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
            assert_eq!(show(&found, engine).await, expected, "{level}");
            assert_eq!(
                expected.is_empty(),
                level == "error" || (level == "warn" && behaviour != "exit 3"),
                "{level}"
            );
        }
    }
}

/// The TypeScript engine ends when its first report fails, so nothing more is compared.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_tell_the_same_of_a_first_report_that_fails() {
    let ask = r#"{"command":{"command":"publish"},"commandId":"one","protocolVersion":5}"#;
    let machine = || {
        with_store(
            "CREATE TRIGGER refusal BEFORE INSERT ON served_report_rows
             BEGIN SELECT RAISE(ABORT, 'no report'); END",
        )
    };
    let reference = machine();
    run(&reference, "apps/usage-engine/src/main.ts", &["once", ask]).await;
    let found = machine();
    found.run(&["once", ask]).await;
    let summaries = |machine| story::events(machine).iter().map(story::summary).collect::<Vec<_>>();
    let first = |events: Vec<String>| events.into_iter().find(|event| event.starts_with("publication"));
    let told = first(summaries(&found));
    assert_eq!(told, first(summaries(&reference)));
    assert!(told.unwrap().contains("storage-failure"));
}
