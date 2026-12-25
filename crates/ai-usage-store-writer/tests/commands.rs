//! What the operator does to the tasks of Work, beside the TypeScript application.
//!
//! `golden/commands.jsonl` has a case for each rule, which `typescript/commands.js` writes. The other test is run as the
//! one of `branches.rs` is.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

#[path = "older_stores/mod.rs"]
mod older_stores;
#[path = "work_cases/mod.rs"]
mod work_cases;

use std::path::Path;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::vocabulary::Vocabulary;
use ai_usage_domain::work_command::{FollowStateChange, Link, Participant, WorkThreadCommand, WorkThreadResult};
use ai_usage_domain::work_thread::{LinkKind, Wait};
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::work::carry_out;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use tempfile::TempDir;
use work_cases::{agree, agree_at_random, failure_of};

const MACHINE: &str = "desk";

#[derive(Deserialize)]
struct Facts {
    command: Value,
    /// Another id of this machine.
    machine: Option<String>,
    now: String,
}

/// A command that the TypeScript application was given, as the protocol of the engine reads it.
struct Given<'a>(&'a Value);

impl Given<'_> {
    fn text(&self, name: &str) -> String {
        self.maybe(name).unwrap_or_else(|| panic!("no {name} in {}", self.0))
    }

    fn maybe(&self, name: &str) -> Option<String> {
        self.0.get(name)?.as_str().map(str::to_owned)
    }

    fn word<T: Vocabulary>(&self, name: &str) -> Option<T> {
        self.maybe(name).map(|text| T::from_text(&text).unwrap())
    }

    fn revision(&self) -> u64 {
        self.0["expectedRevision"].as_u64().unwrap()
    }

    fn each<T>(&self, name: &str, of: impl Fn(Given<'_>) -> T) -> Vec<T> {
        let list = self.0[name].as_array().unwrap();
        list.iter().map(|entry| of(Given(entry))).collect()
    }

    fn wait(&self) -> Option<Wait> {
        let wait = Given(&self.0["waitingOn"]);
        Some(Wait {
            kind: wait.word("kind")?,
            link_key: wait.text("linkKey"),
            since: Instant::parse(&wait.text("since")).unwrap(),
        })
    }

    fn command(&self) -> WorkThreadCommand {
        let (command_id, thread_id) = (self.text("commandId"), || self.text("threadId"));
        match self.text("op").as_str() {
            "create" => WorkThreadCommand::Create {
                command_id,
                intent: self.word("intent"),
                links: self.each("links", |link| Link {
                    key: link.text("key"),
                    kind: link.word::<LinkKind>("kind").unwrap(),
                }),
                objective: self.maybe("objective"),
                project_label: self.maybe("projectLabel"),
                title: self.text("title"),
            },
            "set-follow-state" => WorkThreadCommand::SetFollowState(FollowStateChange {
                acknowledged_remainders: self
                    .each("acknowledgedRemainders", |text| text.0.as_str().unwrap().to_owned()),
                command_id,
                expected_revision: self.revision(),
                reason: self.maybe("reason"),
                thread_id: thread_id(),
                to: self.word("to").unwrap(),
                waiting_for: self.maybe("waitingFor"),
                waiting_on: self.wait(),
            }),
            "link" => WorkThreadCommand::Link {
                command_id,
                key: self.text("key"),
                kind: self.word("kind").unwrap(),
                thread_id: thread_id(),
            },
            "detach-link" => WorkThreadCommand::DetachLink {
                command_id,
                link_id: self.text("linkId"),
                thread_id: thread_id(),
            },
            "detach-session" => WorkThreadCommand::DetachSession {
                command_id,
                key: self.text("key"),
                thread_id: thread_id(),
            },
            "set-note" => WorkThreadCommand::SetNote {
                command_id,
                note: self.maybe("note"),
                thread_id: thread_id(),
            },
            "rename" => WorkThreadCommand::Rename {
                command_id,
                thread_id: thread_id(),
                title: self.text("title"),
            },
            "combine" => WorkThreadCommand::Combine {
                command_id,
                participants: self.each("participants", |participant| Participant {
                    expected_revision: participant.revision(),
                    thread_id: participant.text("threadId"),
                }),
                thread_id: thread_id(),
                ticket_key: self.text("ticketKey"),
            },
            "separate" => WorkThreadCommand::Separate {
                command_id,
                expected_revision: self.revision(),
                thread_id: thread_id(),
            },
            "dismiss-intake" => WorkThreadCommand::DismissIntake {
                command_id,
                dismissed: self.0["dismissed"].as_bool().unwrap(),
                key: self.text("key"),
            },
            other => panic!("no command {other}"),
        }
    }
}

fn place_of(store: &Path, id: &str) -> String {
    let store = Connection::open(store).unwrap();
    let place = store.query_row("SELECT rowid FROM work_threads WHERE thread_id = ?", [id], |row| {
        row.get::<_, i64>(0)
    });
    format!("made at {}", place.unwrap())
}

fn act(writer: &mut StoreWriter, store: &Path, facts: &Facts) -> Value {
    let command = Given(&facts.command).command();
    let machine = facts.machine.as_deref().unwrap_or(MACHINE);
    let result = match carry_out(writer, machine, &command, Instant::parse(&facts.now).unwrap()) {
        Ok(result) => result,
        Err(error) => return failure_of(&error),
    };
    let is_new = matches!(command, WorkThreadCommand::Create { .. });
    let mut answer = match result {
        WorkThreadResult::Done {
            applied,
            follow_revision,
            thread_id,
        } => json!({
            "applied": applied,
            "revision": follow_revision,
            // The identity of a new task is another one in each run, so that its place among the tasks tells which one it
            // is.
            "task": thread_id.map(|id| if is_new { place_of(store, &id) } else { id }),
        }),
        WorkThreadResult::Refused {
            current_revision,
            failure,
            message,
        } => json!({ "failure": failure, "message": message, "revision": current_revision }),
    };
    answer.as_object_mut().unwrap().retain(|_, value| !value.is_null());
    answer
}

#[test]
fn each_command_does_what_it_does_in_the_typescript_store() {
    let cases = include_str!("golden/commands.jsonl").lines();
    let met = agree(cases.map(str::to_owned), act);
    let refusals = [
        "corrupt",
        "invalid-input",
        "invalid-link",
        "invalid-transition",
        "not-found",
        "revision-conflict",
        "stale-preview",
        "task-combined",
    ];
    for refusal in refusals {
        assert!(met.contains_key(refusal), "no {refusal} in {met:?}");
    }
}

/// The sentence of a refusal cuts a name after 60 units. TypeScript tells the half of a letter that this can leave, and
/// writes it as an escape into the JSON that it stores.
#[test]
fn half_of_a_letter_is_told_and_stored_as_the_sign_for_an_unknown_one() {
    let directory = TempDir::new().unwrap();
    let path = directory.path().canonicalize().unwrap().join("usage-store.sqlite");
    let mut writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
    let mut minute = 0;
    let mut does = |command: &WorkThreadCommand| {
        minute += 1;
        let now = Instant::parse(&format!("2026-07-15T10:{minute:02}:00.000Z")).unwrap();
        carry_out(&mut writer, MACHINE, command, now).unwrap()
    };
    let ticket = "jira:default/KEY-12";
    let id_of = |number: u8| format!("40000000-0000-4000-8000-0000000000{number:02}");
    let mut tasks = Vec::new();
    for number in 1..=2 {
        let made = does(&WorkThreadCommand::Create {
            command_id: id_of(number),
            intent: None,
            links: vec![Link {
                key: ticket.to_owned(),
                kind: LinkKind::JiraIssue,
            }],
            objective: None,
            project_label: None,
            title: format!("a{}", "\u{1f33f}".repeat(40)),
        });
        let WorkThreadResult::Done {
            thread_id: Some(task), ..
        } = made
        else {
            panic!("{made:?}");
        };
        tasks.push(task);
    }
    let kept = tasks[0].clone();
    does(&WorkThreadCommand::SetNote {
        command_id: id_of(3),
        note: Some("Mind the slugs".to_owned()),
        thread_id: kept.clone(),
    });
    let refused = does(&WorkThreadCommand::Combine {
        command_id: id_of(4),
        participants: tasks
            .into_iter()
            .map(|thread_id| Participant {
                expected_revision: 1,
                thread_id,
            })
            .collect(),
        thread_id: kept,
        ticket_key: ticket.to_owned(),
    });
    let WorkThreadResult::Refused { message, .. } = refused else {
        panic!("{refused:?}");
    };
    let name = format!("a{}\u{fffd}", "\u{1f33f}".repeat(29));
    assert_eq!(message, format!("“{name}” has a note; move or clear it first."));
    let stored: String = Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT result_json ->> '$.message' FROM work_thread_commands WHERE command_id = ?",
            [id_of(4)],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, message);
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    agree_at_random("commands.js", act);
}
