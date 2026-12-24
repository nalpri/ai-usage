//! Commands over files of other machines, as a process of its own. What such files may hold is in `src/tests/files.rs`.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::fs::{File, write};
use std::io::pipe;

use rustix::fs::{CWD, FileType, Mode, mknodat};
use serde_json::json;
use support::{Answer, Machine};

const LIST: &str = "projects list --paths desk.json";
const MAX_BYTES: u64 = 64 * 1024 * 1024;

fn refusal(file: &str) -> Answer {
    Answer {
        code: Some(1),
        stdout: String::new(),
        stderr: format!("Error: Cannot read usage snapshot file: {file}\n"),
    }
}

/// An export without Sessions, with this list as its rows.
fn snapshot_with(rows: &str) -> String {
    let snapshot = json!({
        "schemaVersion": 3,
        "snapshotId": "snapshot-1",
        "generatedAt": support::GENERATED_AT,
        "machine": { "id": "machine-1", "label": "Desk" },
        "source": { "appVersion": null, "platform": "linux" },
        "rows": "<rows>",
        "warnings": [{ "message": "It said so." }],
    });
    snapshot.to_string().replace("\"<rows>\"", rows)
}

#[test]
fn a_file_is_found_from_where_the_person_is_and_no_store_is_made() {
    let machine = Machine::new();
    machine.engine("exit 9");
    write(machine.at("work/desk.json"), snapshot_with("[]")).unwrap();
    let answer = machine.run(LIST);
    assert_eq!(answer.code, Some(0));
    assert!(answer.stdout.starts_with("Project "), "{}", answer.stdout);
    assert_eq!(
        answer.stderr,
        "\n\u{1b}[1;33mWarnings:\u{1b}[0m\n\u{1b}[33m  ! It said so.\u{1b}[0m\n"
    );
    assert!(!machine.paths().database.exists());
}

/// Neither is waited for, nor read whole.
#[test]
fn a_pipe_and_a_file_that_is_too_large_are_refused() {
    let machine = Machine::new();
    mknodat(CWD, machine.at("work/pipe"), FileType::Fifo, Mode::RUSR, 0).unwrap();
    assert_eq!(machine.run("projects list --paths pipe"), refusal("pipe"));

    let text = snapshot_with("[]");
    let large = machine.at("work/desk.json");
    write(&large, &text).unwrap();
    File::options()
        .write(true)
        .open(&large)
        .unwrap()
        .set_len(MAX_BYTES + 1)
        .unwrap();
    assert_eq!(machine.run(LIST), refusal("desk.json"));
    let spaces = " ".repeat(usize::try_from(MAX_BYTES).unwrap() - text.len());
    write(&large, format!("{text}{spaces}")).unwrap();
    assert_eq!(machine.run(LIST).code, Some(0));
}

#[test]
fn a_table_that_nobody_reads_is_a_failure() {
    let machine = Machine::new();
    write(machine.at("work/desk.json"), snapshot_with("[]")).unwrap();
    let (reader, writer) = pipe().unwrap();
    drop(reader);
    let answer = Answer::of(machine.command(LIST).stdout(writer).output().unwrap());
    assert_eq!(answer.code, Some(1));
    assert!(
        answer.stderr.ends_with("Error: EPIPE: broken pipe, write\n"),
        "{}",
        answer.stderr
    );
}
