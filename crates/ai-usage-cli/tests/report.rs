//! `report` from the outside: its reader, and the engine that it asks to read the histories. What it shows of a store is
//! compared with the reference in `src/tests/report.rs`.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "a fixture that cannot be made and an answer nobody expects fail the test"
)]

mod support;

use std::fs::{OpenOptions, create_dir_all, hard_link, remove_file, write};
use std::io::Read as _;
use std::path::Path;
use std::process::Stdio;
use std::thread::sleep;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use rustix::process::{Pid, Signal, kill_process};
use serde_json::{Value, json};
use support::{Answer, INSTANCE, Machine, answering, source, status};

const NOT_PORTED: &str =
    "The Rust command line does not have the command `report` yet. Use the TypeScript application.\n";
const OF_A_REPORT: [SourceId; 5] = [
    SourceId::ClaudeSessions,
    SourceId::CodexSessions,
    SourceId::OpencodeSessions,
    SourceId::CursorSessions,
    SourceId::RtkSavings,
];

/// What an engine answers after it read these sources.
fn collected(sources: &[Value]) -> Value {
    let publication = json!({ "publishedAt": support::GENERATED_AT, "revision": "revision-1" });
    json!({
        "completion": {
            "command": "collect-fresh-report",
            "commandId": "<command>",
            "completedAt": support::GENERATED_AT,
            "output": { "kind": "collection", "publication": publication, "sources": sources },
            "state": "succeeded",
        },
        "instanceId": INSTANCE,
        "kind": "command-completed",
        "protocolVersion": 5,
        "status": status(),
    })
}

/// The same command, which failed.
fn failed() -> Value {
    let mut outcome = collected(&[]);
    outcome["completion"] = json!({
        "command": "collect-fresh-report",
        "commandId": "<command>",
        "completedAt": support::GENERATED_AT,
        "error": { "code": "command-failed", "message": "Usage engine command did not complete." },
        "state": "failed",
    });
    outcome
}

#[test]
fn a_report_is_of_what_the_engine_just_published() {
    let machine = Machine::new();
    machine.publish("three");
    let stored = machine.run("report --stored --json");
    assert_eq!((stored.code, stored.stderr.as_str()), (Some(0), ""));
    machine.engine(&answering(&collected(&OF_A_REPORT.map(source))));
    assert_eq!(machine.run("report --json"), stored);

    // The sources are the ones that were asked for, in the order of the catalogue.
    let codex = [SourceId::CodexSessions, SourceId::RtkSavings].map(source);
    machine.engine(&answering(&collected(&codex)));
    let scope = Answer::failed("Usage engine collection result has invalid source scope.");
    assert_eq!(machine.run("--json"), scope);
    assert_eq!(
        machine.run("--json --harness codex"),
        machine.run("--stored --json --harness codex")
    );

    // A revision that is not there any more is not replaced by the current one.
    let mut other = collected(&OF_A_REPORT.map(source));
    other["completion"]["output"]["publication"]["revision"] = json!("revision-2");
    machine.engine(&answering(&other));
    let answer = machine.run("report");
    assert_eq!((answer.code, answer.stdout.as_str()), (Some(1), ""));
    assert!(
        answer.stderr.ends_with("Revision revision-2 is unavailable\n"),
        "{}",
        answer.stderr
    );
}

#[test]
fn a_source_that_failed_is_told_beside_the_report() {
    let machine = Machine::new();
    machine.publish("three");
    let mut sources = OF_A_REPORT.map(source);
    for entry in &mut sources {
        if entry["id"] == "codex.sessions" || entry["id"] == "cursor.sessions" {
            entry["lastOutcome"] = json!("failed");
        }
    }
    machine.engine(&answering(&collected(&sources)));
    let stored = machine.run("report --stored --csv");
    let answer = machine.run("report --csv");
    assert_eq!((answer.code, &answer.stdout), (Some(0), &stored.stdout));
    let told: Vec<&str> = answer.stderr.lines().filter(|line| line.starts_with("  ! ")).collect();
    assert_eq!(told.len(), 2, "{}", answer.stderr);
    assert!(
        told[0].starts_with("  ! codex: ") && told[1].starts_with("  ! cursor: "),
        "{told:?}"
    );
    let table = machine.run("report");
    assert_eq!(table.stderr, "");
    assert!(told.iter().all(|line| table.stdout.contains(line)), "{}", table.stdout);
}

/// A report without them would look like the whole one.
#[test]
fn a_source_that_the_engine_does_not_have_refuses_the_report() {
    let machine = Machine::new();
    machine.publish("three");
    let mut outcome = failed();
    let sources = outcome["status"]["sourceControl"]["sources"].as_array_mut().unwrap();
    for source in sources {
        if source["id"] == "cursor.sessions" {
            source["availability"] = json!("unsupported");
        }
    }
    machine.engine(&answering(&outcome));
    for line in ["", "report --json", "--harness cursor"] {
        let refused = Answer {
            code: Some(64),
            stdout: String::new(),
            stderr: NOT_PORTED.to_owned(),
        };
        assert_eq!(machine.run(line), refused, "{line}");
    }
    // It has all that this one needs, so the command failed for another reason.
    let failed = Answer::failed("Usage engine command did not complete.");
    assert_eq!(machine.run("report --no-cursor"), failed);
    // Nor does a report need a source that is disabled.
    let mut disabled = outcome.clone();
    let sources = disabled["status"]["sourceControl"]["sources"].as_array_mut().unwrap();
    for source in sources {
        source["policy"] = json!("disabled");
        source["lifecycle"] = json!("dormant");
    }
    machine.engine(&answering(&disabled));
    assert_eq!(machine.run("report"), failed);
    // So did one that says something else than that the command failed.
    outcome["completion"]["error"] = json!({ "code": "aborted", "message": "The engine was told to stop." });
    machine.engine(&answering(&outcome));
    let stopped = Answer::failed("The engine was told to stop.");
    assert_eq!(machine.run("report --json"), stopped);
}

/// As the test before, with the engine itself.
#[test]
fn the_engine_beside_this_program_refuses_a_report_so_that_it_is_understood() {
    let machine = Machine::new();
    let engine = Path::new(env!("CARGO_BIN_EXE_ai-usage")).with_file_name("ai-usage-engine");
    assert!(engine.is_file(), "make it first: cargo build --package ai-usage-engine");
    let installed = machine.at("installation/bin/ai-usage-engine");
    remove_file(&installed).unwrap();
    hard_link(engine, installed).unwrap();
    assert_eq!(machine.run("report --json").code, Some(0));

    let history = machine.at("home/.config/Cursor/User/globalStorage/state.vscdb");
    create_dir_all(history.parent().unwrap()).unwrap();
    write(&history, "").unwrap();
    let refused = machine.run("report --json");
    assert_eq!((refused.code, &*refused.stderr), (Some(64), NOT_PORTED));
    assert_eq!(machine.run("report --json --harness claude").code, Some(0));
    remove_file(history).unwrap();
    assert_eq!(machine.run("report --json").code, Some(0));
}

/// Every form of a report is a document, unlike the other tables.
#[test]
fn a_report_that_nobody_reads_whole_is_a_failure() {
    let machine = Machine::new();
    machine.publish("three");
    for line in ["", "--json", "--csv", "--payload-json"] {
        let answer = |out: Stdio| {
            let mut command = machine.command("report --stored");
            command.args(line.split_whitespace()).stdout(out).stderr(Stdio::piped());
            Answer::of(command.spawn().unwrap().wait_with_output().unwrap())
        };
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        assert_eq!(
            answer(writer.into()),
            Answer::failed("EPIPE: broken pipe, write"),
            "{line}"
        );
        let device = OpenOptions::new().write(true).open("/dev/full").unwrap();
        assert_eq!(
            answer(device.into()),
            Answer::failed("The output could not be written: No space left on device (os error 28)"),
            "{line}"
        );
    }
}

/// More than a pipe holds, for a reader that begins late. A person who stops the program meanwhile still gets the rest of
/// it, and the exit code tells the signal.
#[test]
fn a_slow_reader_gets_all_of_it() {
    let machine = Machine::new();
    machine.publish("random 24");
    let line = "report --stored --payload-json";
    let expected = machine.run(line).stdout;
    assert!(expected.len() > 64 * 1024, "{}", expected.len());
    for (signal, code) in [(None, 0), (Some(Signal::INT), 130), (Some(Signal::TERM), 143)] {
        let mut child = machine
            .command(line)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        // The report has begun when its first character is there.
        let mut reader = child.stdout.take().unwrap();
        let mut bytes = vec![0];
        reader.read_exact(&mut bytes).unwrap();
        if let Some(signal) = signal {
            kill_process(Pid::from_child(&child), signal).unwrap();
        }
        sleep(Duration::from_millis(300));
        assert!(child.try_wait().unwrap().is_none(), "it did not wait");
        reader.read_to_end(&mut bytes).unwrap();
        let text = String::from_utf8(bytes).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(code));
        assert!(text == expected, "{signal:?}: {} of {}", text.len(), expected.len());
    }
}

#[test]
fn a_report_that_has_begun_ends_with_its_terminal() {
    let machine = Machine::new();
    machine.publish("random 24");
    let mut child = machine
        .command("report --stored --payload-json")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut reader = child.stdout.take().unwrap();
    reader.read_exact(&mut [0]).unwrap();
    kill_process(Pid::from_child(&child), Signal::HUP).unwrap();
    // The reader is there, and reads nothing.
    let has_ended = (0..200).any(|_| {
        sleep(Duration::from_millis(50));
        child.try_wait().unwrap().is_some()
    });
    assert!(has_ended, "it waits for its reader");
    assert_eq!(child.wait().unwrap().code(), Some(129));
}

/// The report is whole without them, and the exit code says that something was not told.
#[test]
fn warnings_that_nobody_can_be_told_do_not_keep_the_report() {
    let machine = Machine::new();
    machine.publish("three with warnings");
    let line = "report --stored --json";
    let expected = machine.run(line);
    assert!(expected.stderr.contains("Codex said so."), "{}", expected.stderr);
    let device = OpenOptions::new().write(true).open("/dev/full").unwrap();
    let answer = Answer::of(machine.command(line).stderr(device).output().unwrap());
    assert_eq!((answer.code, &answer.stdout), (Some(1), &expected.stdout));
}
