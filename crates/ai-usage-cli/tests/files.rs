//! Commands over files of other machines, as a process of its own. What such files may hold is in `src/tests/files.rs`.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::fs::write;
use std::io::pipe;

use rustix::fs::{CWD, FileType, Mode, mknodat};
use serde_json::{Value, from_str, json};
use support::{Answer, Machine};

const LIST: &str = "projects list --paths desk.json";
const MAX_BYTES: usize = 64 * 1024 * 1024;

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

/// An export with a Session for each of these projects, all of one place. The names are written as they are in JSON, and the
/// Sessions of another place are others.
fn snapshot_of(place: &str, projects: &[&str]) -> String {
    let golden: Value = from_str(include_str!("golden/files.json")).unwrap();
    let mut row: Value = from_str(golden["many"]["row"].as_str().unwrap()).unwrap();
    row["project"] = "<project>".into();
    row["source"]["sourcePath"] = place.into();
    row["source"]["sourceSessionId"] = format!("{place}/<id>").into();
    let row = row.to_string();
    let rows = projects.iter().enumerate();
    let rows = rows.map(|(id, project)| row.replace("<id>", &id.to_string()).replace("<project>", project));
    snapshot_with(&format!("[{}]", rows.collect::<Vec<_>>().join(",")))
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

    // Blanks at the end say nothing, so the size is all that is wrong with the first.
    let text = snapshot_with("[]");
    let of_size = |bytes: usize| format!("{text}{}", " ".repeat(bytes - text.len()));
    write(machine.at("work/desk.json"), of_size(MAX_BYTES + 1)).unwrap();
    assert_eq!(machine.run(LIST), refusal("desk.json"));
    write(machine.at("work/desk.json"), of_size(MAX_BYTES)).unwrap();
    assert_eq!(machine.run(LIST).code, Some(0));
}

/// An export has the name of a project in one of its Sessions, and all the others of the same place get it.
#[test]
#[cfg(target_os = "linux")]
fn the_sessions_of_a_place_share_the_name_of_its_project() {
    let machine = Machine::new();
    let mut projects = ["atlas"; 400];
    let name = "A".repeat(1 << 20);
    projects[0] = &name;
    write(machine.at("work/desk.json"), snapshot_of("/synthetic/atlas", &projects)).unwrap();
    // With a name for each Session, they would take 400 MB more.
    let none = machine.run_within(200, "merge desk.json --json --min-tokens 6001");
    assert_eq!((none.code, none.stdout.as_str()), (Some(0), "[]\n"), "{}", none.stderr);
    let all = machine.run_within(200, "merge desk.json");
    assert_eq!(all.code, Some(0), "{}", all.stderr);
    assert!(all.stdout.contains("400 sessions"), "{}", all.stdout);
}

/// Only two Sessions say the id of their root, and all the others are below the second one.
#[test]
#[cfg(target_os = "linux")]
fn the_sessions_of_a_campaign_share_the_id_of_its_root() {
    let machine = Machine::new();
    let root = "r".repeat(1 << 20);
    let mut export: Value = from_str(&snapshot_of("/synthetic/atlas", &["atlas"; 400])).unwrap();
    for (index, row) in export["rows"].as_array_mut().unwrap().iter_mut().enumerate() {
        let (id, parent) = match index {
            0 => (root.clone(), Value::Null),
            1 => ("1".to_owned(), root.as_str().into()),
            _ => (index.to_string(), "1".into()),
        };
        row["source"]["sourceSessionId"] = id.into();
        row["source"]["parentSourceSessionId"] = parent;
    }
    write(machine.at("work/desk.json"), export.to_string()).unwrap();
    // With an id for each Session, they would take 400 MB more.
    let answer = machine.run_within(200, "merge desk.json --limit 1");
    assert_eq!(answer.code, Some(0), "{}", answer.stderr);
    assert!(answer.stdout.contains("400"), "{}", answer.stdout);
}

/// What nobody looks into takes no more than its text does.
#[test]
#[cfg(target_os = "linux")]
fn what_is_beside_the_sessions_is_not_held_as_values() {
    let machine = Machine::new();
    for (member, item) in [("datasets", "0"), ("datasets", r#"{"":0}"#), ("facets", r#"{"":0}"#)] {
        let items = vec![item; 8_000_000 / (item.len() + 1)].join(",");
        let text = snapshot_with("[]").replacen('{', &format!(r#"{{"{member}":{{"x":[{items}]}},"#), 1);
        write(machine.at("work/desk.json"), text).unwrap();
        let answer = machine.run_within(200, "merge desk.json --payload-json");
        assert_eq!(answer.code, Some(0), "{member} of {item}: {}", answer.stderr);
        assert_eq!(answer.stdout.contains(&items), member == "datasets");
    }
}

/// A text that was cut in the middle of a character needs a mark that no other text holds, and there are 32 of them.
#[test]
fn files_that_leave_no_mark_for_a_name_that_was_cut_are_refused_by_name() {
    let machine = Machine::new();
    let marks: String = ('\u{fdd0}'..='\u{fdef}').collect();
    let (first, last) = marks.split_at(marks.len() / 2);
    for (file, project) in [("one.json", first), ("two.json", last), ("cut.json", r"cut \ud83e")] {
        write(machine.at(&format!("work/{file}")), snapshot_of(file, &[project])).unwrap();
    }
    assert_eq!(machine.run("merge one.json two.json --json").code, Some(0));
    assert_eq!(machine.run("merge cut.json two.json --json").code, Some(0));
    assert_eq!(machine.run("merge one.json two.json cut.json"), refusal("cut.json"));
    assert_eq!(machine.run("merge cut.json one.json two.json"), refusal("two.json"));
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
