//! `machine` as a process of its own. Both programs beside each other are in `tests/live.rs`.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::fs::read_to_string;

use rusqlite::Connection;
use serde_json::{Value, json};
use support::{Answer, INSTANCE, Machine, answering, status};

/// What an engine writes after this command.
fn done(command: &str, output: &Value) -> Value {
    json!({
        "completion": {
            "command": command,
            "commandId": "<command>",
            "completedAt": support::GENERATED_AT,
            "output": output,
            "state": "succeeded",
        },
        "instanceId": INSTANCE,
        "kind": "command-completed",
        "protocolVersion": 5,
        "status": status(),
    })
}

/// Keeps what the engine was asked beside its answer.
fn engine_that(machine: &Machine, outcome: &Value) {
    let record = "printf '%s' \"$1\" > \"$AI_USAGE_TEMP_ROOT/seen\"\n";
    machine.engine(&format!("{record}{}", answering(outcome)));
}

/// The command that the engine got, if one was started. The next one is told apart from it.
fn asked(machine: &Machine) -> Option<Value> {
    let place = machine.at("temporary/seen");
    let request: Value = serde_json::from_str(&read_to_string(&place).ok()?).unwrap();
    std::fs::remove_file(place).unwrap();
    Some(request["command"].clone())
}

#[test]
fn a_machine_that_is_known_needs_no_engine() {
    let machine = Machine::new();
    machine.fill();
    engine_that(&machine, &json!("no answer is expected"));
    let shown = Answer {
        code: Some(0),
        stdout: "Machine: Desk\nID: machine-1\n".to_owned(),
        stderr: String::new(),
    };
    assert_eq!(machine.run("machine"), shown);
    assert_eq!(asked(&machine), None);
}

#[test]
fn an_engine_is_asked_to_publish_a_machine_that_is_not_known() {
    let machine = Machine::new();
    let publication = json!({ "publishedAt": support::GENERATED_AT, "revision": "revision-1" });
    engine_that(
        &machine,
        &done("publish", &json!({ "kind": "publication", "publication": publication })),
    );
    // This one says that it did and leaves no store, which is read again all the same.
    let answer = machine.run("machine");
    assert_eq!((answer.code, answer.stdout.as_str()), (Some(1), ""));
    assert!(
        answer.stderr.starts_with("Error: openUsageStoreReader "),
        "{}",
        answer.stderr
    );
    assert_eq!(asked(&machine), Some(json!({ "command": "publish" })));

    // The same for a store that no engine wrote its machine in, or none of this version. A newer one is not for it.
    machine.fill();
    for (change, refusal, is_asked) in [
        (
            "DELETE FROM usage_local_machine",
            "The usage engine has not published its local machine identity.",
            true,
        ),
        (
            "PRAGMA user_version = 4",
            "Usage store schema 4 is older than required schema 5",
            true,
        ),
        (
            "PRAGMA user_version = 99",
            "Usage store schema 99 is newer than supported schema 5",
            false,
        ),
    ] {
        let store = Connection::open(machine.paths().database).unwrap();
        store.execute_batch(change).unwrap();
        drop(store);
        let answer = machine.run("machine");
        assert_eq!((answer.code, answer.stdout.as_str()), (Some(1), ""), "{change}");
        assert!(
            answer.stderr.ends_with(&format!(": {refusal}\n")),
            "{change}: {}",
            answer.stderr
        );
        assert_eq!(asked(&machine).is_some(), is_asked, "{change}");
    }
}

#[test]
fn a_new_name_is_shown_as_the_engine_kept_it() {
    let machine = Machine::new();
    let kept = json!({ "id": "machine-1", "label": "Büro" });
    engine_that(
        &machine,
        &done("set-machine-label", &json!({ "kind": "machine", "machine": kept })),
    );
    let renamed = Answer {
        code: Some(0),
        stdout: "Machine: Büro\nID: machine-1\n".to_owned(),
        stderr: String::new(),
    };
    assert_eq!(machine.run("machine set-label Office"), renamed);
    let asked_for = json!({ "command": "set-machine-label", "label": "Office" });
    assert_eq!(asked(&machine), Some(asked_for));

    for (line, refusal) in [
        ("machine set-label", "machine set-label expects a value"),
        ("machine set-label --force", "machine set-label expects a value"),
        (
            "machine set-label Office Desk",
            "Unknown option for machine set-label: Desk",
        ),
        ("machine show", "Unknown machine subcommand: show"),
    ] {
        assert_eq!(machine.run(line), Answer::failed(refusal), "{line}");
        assert_eq!(asked(&machine), None, "{line}");
    }
}
