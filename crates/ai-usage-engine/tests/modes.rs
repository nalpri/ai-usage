//! The engine for one command, the check and the backup, as programs.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

mod support;

use std::io::Write as _;
use std::process::Output;
use std::time::{Duration, Instant};

use rustix::process::{Pid, Signal, kill_process, test_kill_process};
use serde_json::{Value, json};
use support::{LONGEST, Machine, answering};

const FAILED: &str = "Usage engine failed to start or complete its command.\nusage-engine startupFailureKind=";
/// A client that asks for nothing and does not end.
const WAITING: &str = "leave_behind; arrive; while :; do sleep 1; done";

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
    String::from_utf8(output.stderr.clone()).unwrap()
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

    let failed = machine.run(&["once", &request(&json!({ "command": "publish" }))]).await;
    assert_eq!(failed.status.code(), Some(1), "{failed:?}");
    let outcome = document(&failed);
    assert_eq!(outcome["completion"]["state"], "failed");
    assert_eq!(outcome["completion"]["error"]["code"], "command-failed");
    assert!(errors(&failed).contains("usage-engine commandFailure=publish reason=not-ported\n"));

    let engine = machine.serve().await;
    let contended = machine.run(&["once", &run_codex()]).await;
    assert_eq!((contended.status.code(), contended.stdout.len()), (Some(1), 0));
    let expected = format!("{FAILED}writer-lock-contended startupPhase=writer-lease\n");
    assert_eq!(errors(&contended), expected);
    assert_eq!(engine.stop().await.0, Some(0));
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

#[tokio::test]
async fn an_outcome_that_nobody_reads_does_not_keep_the_signals_away() {
    let machine = Machine::new(&answering());
    let (unread, mut output) = std::io::pipe().unwrap();
    let command = run_codex();
    let engine = machine.start_with(&["once", &command], output.try_clone().unwrap());
    // Fills the pipe, then waits like the engine until the end of the test.
    let filling = std::thread::spawn(move || while output.write_all(&[b' '; 4096]).is_ok() {});
    machine.has("home/processes").await;
    machine.has_no_client_left().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    engine.signal(Signal::TERM);
    tokio::time::sleep(Duration::from_millis(50)).await;
    engine.signal(Signal::TERM);
    assert_eq!(engine.ended().await.0, Some(143));
    drop(unread);
    filling.join().unwrap();
}

/// Only Linux tells a process that its parent is gone.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn one_command_ends_with_the_program_that_asked_for_it() {
    let machine = Machine::new(WAITING);
    let mut parent = machine.program("/bin/sh");
    parent.args(["-c", "\"$0\" once \"$1\" & echo $! >home/engine; wait"]);
    parent.args([env!("CARGO_BIN_EXE_ai-usage-engine"), &run_codex()]);
    let mut parent = parent.spawn().unwrap();
    machine.has("home/arrived").await;
    let engine = machine.noted("engine").pop().unwrap();
    let engine = Pid::from_raw(engine.parse().unwrap()).unwrap();
    assert!(test_kill_process(engine).is_ok());
    kill_process(Pid::from_child(&parent), Signal::KILL).unwrap();
    parent.wait().unwrap();

    let deadline = Instant::now() + LONGEST;
    while test_kill_process(engine).is_ok() {
        assert!(Instant::now() < deadline, "the engine goes on");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    machine.has_no_client_left().await;
    assert_eq!(machine.stored(), ["usage.sqlite"]);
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

    std::fs::write(machine.path("taken"), "").unwrap();
    let refused = machine.run(&["backup", "--to", "taken"]).await;
    assert_eq!(refused.status.code(), Some(1));
    let report = document(&refused);
    assert_eq!(report["ok"], false);
    assert!(report["reason"].is_string(), "{report}");
}

#[tokio::test]
async fn what_is_no_mode_is_refused_before_anything_is_made() {
    let machine = Machine::new("");
    for arguments in [
        &[][..],
        &["watch"],
        &["serve", "--port", "none"],
        &["once", "{}"],
        &["check", "now"],
        &["backup", "copies"],
    ] {
        let refused = machine.run(arguments).await;
        assert_eq!(
            (refused.status.code(), refused.stdout.len()),
            (Some(1), 0),
            "{arguments:?}"
        );
        let said = errors(&refused);
        assert!(said.ends_with(&format!("{FAILED}startup-failure\n")), "{said}");
        assert_eq!(said.lines().count(), 3, "{said}");
    }
    assert!(!machine.path("store").exists() && !machine.path("state").exists());
}
