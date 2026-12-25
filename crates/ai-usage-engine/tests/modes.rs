//! The engine for one command, the check and the backup, as programs.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

mod support;

use std::io::Write as _;
use std::os::unix::process::CommandExt as _;
use std::process::{Output, Stdio};
use std::time::{Duration, Instant};

use ai_usage_control::status::Readiness;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use rusqlite::{Connection, OpenFlags};
use rustix::process::{Pid, Signal, kill_process, kill_process_group, test_kill_process};
use serde_json::{Value, json};
use support::{LONGEST, Machine, answering};

const FAILED: &str = "Usage engine failed to start or complete its command.\nusage-engine startupFailureKind=";
/// A client that asks for nothing and does not end.
const WAITING: &str = "leave_behind; arrive; stay";
/// What a harness leaves whose Sessions this engine does not collect yet.
/// Of Cursor, which the engine leaves out where there is one.
const EXPORT: &str = "installation/.ai-usage/cursor-exports/0123456789ab-usage.csv";
/// What Claude Code keeps of the first request of a Session.
const REQUEST_OF_ONE: &str = r#"{"display":"Begin","project":"/work","sessionId":"one","timestamp":1777629600000}"#;

fn request(command: &Value) -> String {
    json!({ "command": command, "commandId": "command-1", "protocolVersion": 5 }).to_string()
}

fn run_codex() -> String {
    request(&json!({ "command": "run-source", "sourceId": "codex.usage-limits" }))
}

/// The one line of standard output.
fn document(output: &Output) -> Value {
    let text = std::str::from_utf8(&output.stdout).unwrap();
    assert_eq!(text.lines().count(), 1, "{output:?}");
    serde_json::from_str(text).unwrap()
}

fn errors(output: &Output) -> String {
    support::own_words(std::str::from_utf8(&output.stderr).unwrap())
}

#[tokio::test]
async fn one_command_runs_and_leaves_nothing_but_what_it_stored() {
    let machine = Machine::new(&answering());
    let ran = machine.run(&["once", &run_codex()]).await;
    assert_eq!(ran.status.code(), Some(0), "{ran:?}");
    let outcome = document(&ran);
    assert_eq!(outcome["kind"], "command-completed");
    assert_eq!(outcome["completion"]["commandId"], "command-1");
    assert_eq!(outcome["completion"]["state"], "succeeded");
    let sources = outcome["status"]["sourceControl"]["sources"].as_array().unwrap();
    let source = sources
        .iter()
        .find(|source| source["id"] == "codex.usage-limits")
        .unwrap();
    assert_eq!(
        (&source["lastOutcome"], &source["inputCount"]),
        (&json!("success"), &json!(1))
    );
    // What nobody asked for did not run.
    assert_eq!(machine.noted("processes").len(), 1);
    machine.has_no_client_left().await;
    assert_eq!(machine.stored(), ["usage.sqlite"]);
    assert!(!machine.path("state/rendezvous.json").exists());

    let renaming = json!({ "command": "set-machine-label", "label": "Another name" });
    let renamed = machine.run(&["once", &request(&renaming)]).await;
    assert_eq!(renamed.status.code(), Some(0), "{renamed:?}");
    let label = &document(&renamed)["completion"]["output"]["machine"]["label"];
    assert_eq!(label, "Another name");

    let refused = json!({ "command": "run-source", "sourceId": "claude.sessions" });
    let failed = machine.run(&["once", &request(&refused)]).await;
    assert_eq!(failed.status.code(), Some(1), "{failed:?}");
    let outcome = document(&failed);
    assert_eq!(outcome["completion"]["state"], "failed");
    assert_eq!(outcome["completion"]["error"]["code"], "command-failed");
    // Its event says why.
    assert_eq!(errors(&failed), support::NOTHING_LEFT);

    let engine = machine.serve().await;
    let contended = machine.run(&["once", &run_codex()]).await;
    assert_eq!((contended.status.code(), contended.stdout.len()), (Some(1), 0));
    let expected = format!("{FAILED}writer-lock-contended startupPhase=writer-lease\n");
    assert_eq!(errors(&contended), expected);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// A harness that was never used is missing from no report. One that was used is, as long as this engine leaves it out.
#[tokio::test]
async fn a_report_is_refused_when_a_history_would_be_left_out() {
    let machine = Machine::new(&answering());
    let report = request(&json!({ "command": "collect-fresh-report", "harness": null, "includeCursor": true }));
    let collected = machine.run(&["once", &report]).await;
    assert_eq!(collected.status.code(), Some(0), "{collected:?}");
    let sources = &document(&collected)["completion"]["output"]["sources"];
    let sources = sources.as_array().unwrap().iter();
    let found: Vec<_> = sources.map(|source| (&source["id"], &source["availability"])).collect();
    let absent = json!("not-detected");
    let sessions = ["claude", "codex", "opencode", "cursor"].map(|harness| json!(format!("{harness}.sessions")));
    let ids = sessions.into_iter().chain([json!("rtk.savings")]).collect::<Vec<_>>();
    assert_eq!(found, ids.iter().map(|id| (id, &absent)).collect::<Vec<_>>());

    for (input, text) in [("home/.claude/history.jsonl", REQUEST_OF_ONE), (EXPORT, "")] {
        let input = machine.path(input);
        std::fs::create_dir_all(input.parent().unwrap()).unwrap();
        std::fs::write(input, text).unwrap();
    }
    let sessions = || {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let count = store.query_row("SELECT count(*) FROM usage_rows", (), |row| row.get::<_, u64>(0));
        count.unwrap()
    };
    let refused = machine.run(&["once", &report]).await;
    assert_eq!(refused.status.code(), Some(1), "{refused:?}");
    let expected = "usage-engine commandFailure=collect-fresh-report reason=not-ported\n";
    assert!(errors(&refused).contains(expected), "{refused:?}");
    // Not even what it could read is in the report.
    assert_eq!(sessions(), 0);

    // Whoever disables a source does not expect it in a report.
    let disabling = json!({ "command": "set-source-enabled", "enabled": false, "sourceId": "cursor.sessions" });
    for command in [request(&disabling), report] {
        let ran = machine.run(&["once", &command]).await;
        assert_eq!(ran.status.code(), Some(0), "{ran:?}");
    }
    assert_eq!(sessions(), 1);
}

/// The engine looks for what it leaves out before it reads anything, and once more when the turn of that comes.
#[tokio::test]
async fn a_history_that_comes_while_others_are_read_is_missed_as_well() {
    let machine = Machine::new(&answering());
    for (input, text) in [
        ("home/.claude/history.jsonl", REQUEST_OF_ONE),
        ("home/.codex/session_index.jsonl", ""),
    ] {
        std::fs::create_dir_all(machine.path(input).parent().unwrap()).unwrap();
        std::fs::write(machine.path(input), text).unwrap();
    }
    // The engine waits for this cache for some seconds, once it has stored the Sessions of Claude Code.
    let cache = machine.path("home/.config/ai-usage/codex-session-facts-cache.sqlite");
    let cache = Connection::open(cache).unwrap();
    cache.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let report = json!({ "command": "collect-fresh-report", "harness": null, "includeCursor": true });
    let engine = machine.start(&["once", &request(&report)]);
    // An open that makes a missing file could come between the engine's look for its store and the making of it.
    let stored = || {
        let store = machine.path("store/usage.sqlite");
        let store = Connection::open_with_flags(store, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
        let count = store.query_row("SELECT count(*) FROM usage_rows", (), |row| row.get::<_, u64>(0));
        count.ok()
    };
    let deadline = Instant::now() + LONGEST;
    while stored() != Some(1) {
        assert!(Instant::now() < deadline, "nothing was stored: {}", engine.errors());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let left_out = machine.path(EXPORT);
    std::fs::create_dir_all(left_out.parent().unwrap()).unwrap();
    std::fs::write(left_out, "").unwrap();
    cache.execute_batch("ROLLBACK").unwrap();
    let expected = "usage-engine commandFailure=collect-fresh-report reason=not-ported\n";
    assert_eq!(engine.ended().await, (Some(1), expected.to_owned()));
}

#[tokio::test]
async fn one_command_that_is_interrupted_says_so_with_its_code() {
    for (signal, code) in [(Signal::TERM, 143), (Signal::INT, 130)] {
        let machine = Machine::new(WAITING);
        let command = run_codex();
        let engine = machine.start(&["once", &command]);
        machine.has("home/arrived").await;
        engine.signal(signal);
        assert_eq!(engine.ended().await, (Some(code), String::new()));
        machine.has_no_client_left().await;
        assert_eq!(machine.stored(), ["usage.sqlite"]);
    }
}

/// What the command changed is there already, so what follows from it is done before the engine ends.
#[tokio::test]
async fn one_command_that_has_changed_something_is_interrupted_after_its_source() {
    let waits = "arrive; while [ ! -e \"$HOME/go\" ]; do sleep 0.01; done";
    let machine = Machine::new(&format!("{waits}\n{}", answering()));
    let policy = |enabled| {
        let command = "set-source-enabled";
        request(&json!({ "command": command, "enabled": enabled, "sourceId": "codex.usage-limits" }))
    };
    assert_eq!(machine.run(&["once", &policy(false)]).await.status.code(), Some(0));
    let engine = machine.start(&["once", &policy(true)]);
    machine.has("home/arrived").await;
    engine.signal(Signal::TERM);
    // An engine that stopped its source at once would end it meanwhile.
    tokio::time::sleep(Duration::from_millis(300)).await;
    std::fs::write(machine.path("home/go"), "").unwrap();
    assert_eq!(engine.ended().await, (Some(143), String::new()));
    let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
    let count = "SELECT count(*) FROM provider_quota_latest_heads";
    assert_eq!(store.query_row(count, (), |row| row.get::<_, u64>(0)).unwrap(), 1);
}

#[tokio::test]
async fn an_outcome_that_nobody_reads_keeps_neither_the_store_nor_the_signals() {
    let machine = Machine::new(&answering());
    let (unread, mut output) = std::io::pipe().unwrap();
    let command = run_codex();
    let engine = machine.start_with(&["once", &command], output.try_clone().unwrap());
    // Fills the pipe, then waits like the engine until the end of the test.
    let filling = std::thread::spawn(move || while output.write_all(&[b' '; 4096]).is_ok() {});
    machine.has("home/processes").await;
    machine.has_no_client_left().await;
    let deadline = Instant::now() + LONGEST;
    while machine.stored() != ["usage.sqlite"] {
        assert!(Instant::now() < deadline, "the store is not free");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    // Another engine can have it already.
    assert_eq!(machine.run(&["once", &command]).await.status.code(), Some(0));

    // The second signal ends at once what the first one leaves a few seconds to.
    engine.signal(Signal::TERM);
    tokio::time::sleep(Duration::from_millis(100)).await;
    engine.signal(Signal::INT);
    let (code, said) = engine.ended().await;
    assert_eq!(code, Some(130));
    assert!(said.contains("forced shutdown"), "{said}");
    drop(unread);
    filling.join().unwrap();
}

/// Only Linux tells a process that its parent is gone.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn one_command_ends_with_the_program_that_asked_for_it() {
    // In a terminal, Ctrl-C reaches both. The end of the parent is then no second signal.
    for (signal, reaches_both) in [(Signal::KILL, false), (Signal::INT, true), (Signal::TERM, true)] {
        let machine = Machine::new(WAITING);
        let mut parent = machine.program("/bin/sh");
        parent.args(["-c", "\"$0\" once \"$1\" & echo $! >home/engine; wait"]);
        parent.args([env!("CARGO_BIN_EXE_ai-usage-engine"), &run_codex()]);
        let mut parent = parent.process_group(0).stderr(Stdio::null()).spawn().unwrap();
        machine.has("home/arrived").await;
        let engine = machine.noted("engine").pop().unwrap();
        let engine = Pid::from_raw(engine.parse().unwrap()).unwrap();
        assert!(test_kill_process(engine).is_ok());
        let parent_id = Pid::from_child(&parent);
        if reaches_both {
            kill_process_group(parent_id, signal).unwrap();
        } else {
            kill_process(parent_id, signal).unwrap();
        }
        parent.wait().unwrap();

        let deadline = Instant::now() + LONGEST;
        while test_kill_process(engine).is_ok() {
            assert!(Instant::now() < deadline, "the engine goes on");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        machine.has_no_client_left().await;
        // One that was forced to end leaves its lock.
        assert_eq!(machine.stored(), ["usage.sqlite"], "{signal:?}");
    }
}

/// The host sends the signal of the end of a parent for less than that, and anybody else can.
#[tokio::test]
async fn an_engine_goes_on_while_the_program_that_started_it_does() {
    let machine = Machine::new(WAITING);
    let command = run_codex();
    let engine = machine.start(&["once", &command]);
    machine.has("home/arrived").await;
    engine.signal(Signal::USR2);
    tokio::time::sleep(Duration::from_millis(300)).await;
    // It would tell 143 if it had stopped already.
    engine.signal(Signal::INT);
    assert_eq!(engine.ended().await, (Some(130), String::new()));

    let engine = machine.serve().await;
    engine.signal(Signal::USR2);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(machine.status().await.readiness, Readiness::Ready);
    assert_eq!(engine.stop().await.0, Some(0));
}

#[tokio::test]
async fn a_check_tells_what_there_is_and_changes_nothing() {
    let machine = Machine::new(&answering());
    let states = |report: &Value| {
        let state = |name: &str| report[name]["state"].as_str().unwrap().to_owned();
        (state("lock"), state("rendezvous"), state("store"))
    };
    let check = async |expected: (&str, &str, &str), is_ok: bool| {
        let checked = machine.run(&["check"]).await;
        let report = document(&checked);
        let (lock, rendezvous, store) = expected;
        assert_eq!(
            states(&report),
            (lock.to_owned(), rendezvous.to_owned(), store.to_owned())
        );
        assert_eq!((&report["ok"], checked.status.success()), (&json!(is_ok), is_ok));
        assert_eq!(errors(&checked), "");
        report
    };

    check(("absent", "absent", "unavailable"), false).await;
    assert!(!machine.path("store").exists());

    let engine = machine.serve().await;
    let instance = machine.status().await.instance_id().as_str().to_owned();
    let report = check(("live", "valid", "compatible"), true).await;
    assert_eq!(
        (&report["lock"]["instanceId"], &report["rendezvous"]["instanceId"]),
        (&json!(instance), &json!(instance))
    );
    let way = std::fs::read(machine.path("state/rendezvous.json")).unwrap();
    engine.stop().await;
    check(("absent", "absent", "compatible"), true).await;

    let killed = machine.serve().await;
    killed.signal(Signal::KILL);
    killed.ended().await;
    check(("stale", "valid", "compatible"), false).await;
    std::fs::write(machine.path("state/rendezvous.json"), way).unwrap();
    check(("stale", "mismatched", "compatible"), false).await;
    std::fs::write(machine.path("state/rendezvous.json"), "{").unwrap();
    check(("stale", "unsafe", "compatible"), false).await;
}

#[tokio::test]
async fn a_store_is_copied_while_an_engine_writes_it() {
    let machine = Machine::new(&answering());
    let engine = machine.serve().await;
    let copied = machine.run(&["backup", "--to", "copies"]).await;
    assert_eq!((copied.status.code(), errors(&copied)), (Some(0), String::new()));
    let report = document(&copied);
    assert_eq!(report["ok"], true);
    // A relative directory starts where the operator is.
    assert!(machine.path("copies").join(report["file"].as_str().unwrap()).is_file());
    assert_eq!(engine.stop().await.0, Some(0));

    // It may lead through a directory that is not there.
    let copied = machine.run(&["backup", "--to", "none/../other/./copies"]).await;
    let report = document(&copied);
    assert!(
        machine
            .path("other/copies")
            .join(report["file"].as_str().unwrap())
            .is_file()
    );
    assert!(!machine.path("none").exists());

    std::fs::write(machine.path("taken"), "").unwrap();
    let refused = machine.run(&["backup", "--to", "taken"]).await;
    assert_eq!(refused.status.code(), Some(1));
    let report = document(&refused);
    assert_eq!(report["ok"], false);
    assert!(report["reason"].is_string(), "{report}");
}

#[tokio::test]
async fn a_copy_that_is_interrupted_is_finished() {
    let machine = Machine::new("");
    let mut store =
        StoreWriter::open(&machine.path("store/usage.sqlite"), &Clock::from_environment().unwrap()).unwrap();
    // Large enough to be interrupted.
    let fill = "CREATE TABLE filling AS
                WITH RECURSIVE counted(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counted WHERE n < 64)
                SELECT randomblob(1000000) AS content FROM counted";
    store
        .transaction("fill", |transaction| Ok(transaction.execute_batch(fill)?))
        .unwrap();
    drop(store);

    let copying = machine.start_with(&["backup", "--to", "copies"], Stdio::null());
    let deadline = Instant::now() + LONGEST;
    let is_partial = || machine.names_in("copies").iter().any(|name| name.contains("partial"));
    while !is_partial() {
        assert!(Instant::now() < deadline, "no copy begins");
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    // It is held, so that it is certain to be still at it when the signal comes.
    copying.signal(Signal::STOP);
    copying.signal(Signal::TERM);
    assert!(is_partial(), "the copy ended before the signal");
    copying.signal(Signal::CONT);
    assert_eq!(copying.ended().await, (Some(0), String::new()));
    let names = machine.names_in("copies");
    assert_eq!(names.len(), 2, "{names:?}");
    assert!(!names.iter().any(|name| name.contains("partial")), "{names:?}");
}

#[tokio::test]
async fn what_is_no_mode_is_refused_before_anything_is_made() {
    let machine = Machine::new("");
    for arguments in [
        &[][..],
        &["watch"],
        &["serve", "--port", "none"],
        &["once", "{}"],
        &["once", "{\"secret\\nname\":1}"],
        &["check", "now"],
        &["backup", "copies"],
    ] {
        let refused = machine.run(arguments).await;
        assert_eq!(
            (refused.status.code(), refused.stdout.len()),
            (Some(1), 0),
            "{arguments:?}"
        );
        // Nothing of what was asked is told.
        assert_eq!(errors(&refused), format!("{FAILED}startup-failure\n"));
    }
    assert!(!machine.path("store").exists() && !machine.path("state").exists());
}
