//! `cursor import` as a process of its own. Both programs beside each other are in `tests/live.rs`.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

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
