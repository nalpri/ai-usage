//! `cursor import` as a process of its own. Both programs beside each other are in `tests/live.rs`.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::fs::{read, write};

use serde_json::{Value, json};
use support::{Answer, Machine, asked, done, engine_that};

const NAME: &str = "0123456789ab-usage.csv";

fn imported(already_imported: bool) -> Value {
    json!({ "alreadyImported": already_imported, "artifactName": NAME, "kind": "cursor-import" })
}

#[test]
fn an_export_is_handed_to_the_engine_as_the_file_that_was_named() {
    let machine = Machine::new();
    let installation = machine.paths().installation;
    let kept = installation.join(".ai-usage/cursor-exports").join(NAME);
    let elsewhere = machine.at("other/./usage.csv").to_string_lossy().into_owned();
    for (is_known, named, file, told) in [
        (false, "usage.csv", "work/usage.csv", "Imported Cursor usage export"),
        (true, "../other/usage.csv", "other/usage.csv", "Already imported"),
        (true, elsewhere.as_str(), "other/usage.csv", "Already imported"),
    ] {
        engine_that(&machine, &done("import-cursor", &imported(is_known)));
        let shown = Answer {
            code: Some(0),
            stdout: format!("{told}: {}\n", kept.display()),
            stderr: String::new(),
        };
        assert_eq!(machine.run(&format!("cursor import {named}")), shown, "{named}");
        // The engine looks at the file, and is the one that says what is wrong with it.
        let input = json!({ "filePath": machine.at(file), "kind": "operator-file" });
        let asked_for = json!({ "command": "import-cursor", "input": input });
        assert_eq!(asked(&machine), Some(asked_for), "{named}");
    }
}

#[test]
fn an_export_that_was_imported_is_in_the_next_report() {
    let machine = Machine::new();
    machine.install_engine();
    let export = "Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost\n\
                  2026-05-01T10:00:00.000Z,one,Included,gpt-5,0,40,0,2,0.01\n";
    write(machine.at("work/usage.csv"), export).unwrap();
    let mut told = Vec::new();
    for words in ["Imported Cursor usage export: ", "Already imported: "] {
        let answer = machine.run("cursor import usage.csv");
        assert_eq!((answer.code, answer.stderr.as_str()), (Some(0), ""));
        let path = answer
            .stdout
            .strip_prefix(words)
            .and_then(|path| path.strip_suffix('\n'));
        told.push(path.unwrap().to_owned());
    }
    assert_eq!(told[0], told[1]);
    assert_eq!(read(&told[0]).unwrap(), export.as_bytes());
    let report = machine.run("report --json");
    assert_eq!(report.code, Some(0), "{report:?}");
    let rows: Vec<Value> = serde_json::from_str(&report.stdout).unwrap();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!((&rows[0]["harness"], &rows[0]["tokIn"]), (&json!("Cursor"), &json!(40)));

    write(machine.at("work/usage.csv"), "Date,User\n").unwrap();
    let refused = machine.run("cursor import usage.csv");
    assert_eq!((refused.code, refused.stdout.as_str()), (Some(1), ""));
    assert!(!refused.stderr.is_empty());

    // Neither program tells the log how the file of the person is called, or what is in it.
    let events = machine.events();
    assert!(events.iter().any(|event| event["boundary"] == "engine.command"));
    for event in events.iter().map(Value::to_string) {
        assert!(
            ["usage.csv", "User"].iter().all(|private| !event.contains(private)),
            "{event}"
        );
    }
}

#[test]
fn a_line_that_names_no_file_starts_nothing() {
    let machine = Machine::new();
    engine_that(&machine, &json!("no answer is expected"));
    for (line, refusal) in [
        ("cursor", "Unknown cursor subcommand:"),
        ("cursor import", "cursor import expects a value"),
        ("cursor import a.csv b.csv", "Unknown option for cursor import: b.csv"),
    ] {
        assert_eq!(machine.run(line), Answer::failed(refusal), "{line}");
        assert_eq!(asked(&machine), None, "{line}");
    }
}
