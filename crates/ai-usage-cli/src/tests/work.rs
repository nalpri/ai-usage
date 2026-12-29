//! Both outputs and the exit code of the real CLI on the same synthetic stores.
use crate::arguments::Command;
use crate::delegation::refused;
use crate::program::{FAILED, failure_line};
use crate::style::Colours;
use ai_usage_control::completion::Completion;
use ai_usage_control::document::Document as _;
use ai_usage_control::identity::CommandId;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tokio_util::sync::CancellationToken;

use super::{content::Content, homes_of, private_place, program_at, published, run};

#[derive(Deserialize)]
struct Golden {
    now: Timestamp,
    files: BTreeMap<String, String>,
    stores: BTreeMap<String, Option<Content>>,
    answers: Vec<Answer>,
}

#[derive(Deserialize)]
struct Answer {
    args: Vec<String>,
    store: String,
    code: u8,
    stderr: String,
    stdout: String,
    command: Option<Value>,
    reply: Option<Value>,
    source: Option<String>,
}

#[test]
fn stored_work_and_delegation_match_the_reference() {
    let golden: Golden = serde_json::from_str(include_str!("../../tests/golden/work.json")).unwrap();
    let place = private_place();
    let homes = homes_of(place.path(), golden.stores, |database, content: Content| {
        published::make(database, &content, golden.now);
    });
    for home in homes.values() {
        for (file, text) in &golden.files {
            std::fs::write(home.join(file), text).unwrap();
        }
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let cancelled = CancellationToken::new();
    let mut compared = 0;
    for answer in golden.answers {
        if answer.command.is_some() || answer.source.is_some() {
            continue;
        }
        let home = &homes[&answer.store];
        let program = program_at(home, golden.now, "UTC", &cancelled);
        let (code, [stdout, stderr]) = runtime.block_on(run(&program, &answer.args));
        let normalize = |text: String| text.replace(home.to_str().unwrap(), "<home>");
        assert_eq!(
            (code, normalize(stdout), normalize(stderr)),
            (answer.code, answer.stdout, answer.stderr),
            "{:?} on {}",
            answer.args,
            answer.store
        );
        compared += 1;
    }
    assert_eq!(compared, 216);
}

/// The exit code is the one of the signal: see `main.rs`.
#[test]
fn a_stopped_read_says_so() {
    let home = private_place();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let program = program_at(home.path(), Timestamp::UNIX_EPOCH, "UTC", &cancelled);
    let runtime = tokio::runtime::Runtime::new().unwrap();
    for (line, told) in [
        ("delegation list", "The delegation command was cancelled."),
        (
            "delegation status 10000000-0000-4000-8000-000000000001",
            "The delegation command was cancelled.",
        ),
        ("work context --checkout .", "The Work context read was cancelled."),
    ] {
        let arguments: Vec<_> = line.split(' ').map(str::to_owned).collect();
        let (_, said) = runtime.block_on(run(&program, &arguments));
        assert_eq!(said, [String::new(), format!("Error: {told}\n")], "{line}");
    }
}

/// Replay the completion through the control contract. No listener or installed provider is required.
#[test]
fn engine_commands_and_answers_match_the_reference() {
    let golden: Golden = serde_json::from_str(include_str!("../../tests/golden/work.json")).unwrap();
    let asked: Vec<_> = golden
        .answers
        .iter()
        .filter(|answer| answer.command.is_some())
        .collect();
    assert_eq!(asked.len(), 32);
    for answer in asked {
        let expected = (answer.code, answer.stdout.clone(), answer.stderr.clone());
        assert_eq!(replayed(&golden, answer, false), expected, "{:?}", answer.args);
        // Whoever stops the command is told that when it fails. An answer that came is shown.
        let stopped = if answer.reply.as_ref().unwrap()["state"] == "failed" {
            let told = "Error: The delegation command was cancelled.\n";
            (FAILED, String::new(), told.to_owned())
        } else {
            expected
        };
        assert_eq!(replayed(&golden, answer, true), stopped, "stopped {:?}", answer.args);
    }
}

fn replayed(golden: &Golden, answer: &Answer, is_stopped: bool) -> (u8, String, String) {
    let command = answer.command.as_ref().unwrap();
    let home = private_place();
    std::fs::write(home.path().join("request"), &golden.files["request"]).unwrap();
    let cancelled = CancellationToken::new();
    let program = program_at(home.path(), golden.now, "UTC", &cancelled);
    let Command::Delegation(options) = Command::parse(&answer.args).unwrap() else {
        unreachable!()
    };
    let mut reply = answer.reply.clone().unwrap();
    reply["command"] = command["command"].clone();
    reply["commandId"] = json!(CommandId::random());
    reply["completedAt"] = json!(format!("{:.3}", golden.now));
    let completion = Completion::read(&reply).unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let result = runtime.block_on(program.delegation_text(options, async |asked| {
        let sent: Value = serde_json::from_str(&asked.to_json().unwrap()).unwrap();
        assert_eq!(&sent, command);
        if is_stopped {
            cancelled.cancel();
        }
        completion.outcome.map_err(|error| refused(error.code))
    }));
    match result {
        Ok(text) => (0, text, String::new()),
        Err(error) => (
            FAILED,
            String::new(),
            failure_line(&error, Colours { are_shown: false }),
        ),
    }
}
