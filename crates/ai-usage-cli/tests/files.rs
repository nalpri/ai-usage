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
fn what_nobody_reads_is_a_failure() {
    let machine = Machine::new();
    write(machine.at("work/desk.json"), snapshot_with("[]")).unwrap();
    for line in [LIST, "merge desk.json", "merge desk.json --payload-json"] {
        let (reader, writer) = pipe().unwrap();
        drop(reader);
        let answer = Answer::of(machine.command(line).stdout(writer).output().unwrap());
        assert_eq!(answer.code, Some(1), "{line}");
        assert!(
            answer.stderr.ends_with("Error: EPIPE: broken pipe, write\n"),
            "{line}: {}",
            answer.stderr
        );
    }
}

/// The names that this machine gave to projects are the only thing it adds, and it may have none.
#[test]
fn files_are_merged_without_a_store_and_without_an_engine() {
    let machine = Machine::new();
    machine.engine("exit 9");
    write(machine.at("work/desk.json"), snapshot_with("[]")).unwrap();
    let before = machine.files();
    let answer = machine.run("merge desk.json --json");
    assert_eq!((answer.code, answer.stdout.as_str()), (Some(0), "[]\n"));
    assert_eq!(answer.stderr, "\nWarnings:\n  ! It said so.\n");
    assert_eq!(machine.files(), before);

    // A store with other things in it but no report has none either, and stays as it was.
    machine.fill();
    let before = machine.files();
    assert_eq!(machine.run("merge desk.json --json"), answer);
    assert_eq!(machine.files(), before);
}

/// The Sessions of this machine would be missing from it, and nobody could tell.
#[test]
fn files_are_not_merged_with_this_machine_yet() {
    let machine = Machine::new();
    machine.engine("exit 9");
    write(machine.at("work/desk.json"), snapshot_with("[]")).unwrap();
    let refused = Answer {
        code: Some(64),
        stdout: String::new(),
        stderr:
            "The Rust command line does not have the command `merge --local` yet. Use the TypeScript application.\n"
                .to_owned(),
    };
    for line in [
        "merge --local",
        "merge desk.json --local --json",
        "merge missing.json --local",
    ] {
        assert_eq!(machine.run(line), refused, "{line}");
    }
    assert!(!machine.paths().database.exists());
}
