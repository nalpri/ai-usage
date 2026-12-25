//! An engine that changes the tasks of Work for the operator. What each command does to them is tested with the store.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

mod story;
mod support;

use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::Execution;
use ai_usage_control::output::Output;
use ai_usage_domain::work_command::{Link, Participant, WorkThreadCommand, WorkThreadFailure, WorkThreadResult};
use ai_usage_domain::work_thread::LinkKind;
use rusqlite::Connection;
use serde_json::{Value, json};
use support::Machine;
use tokio_util::sync::CancellationToken;

/// What Codex does. It gives nothing that an engine could read.
const CLIENT: &str = "exit 3";
const TICKET: &str = "jira:default/KEY-12";

async fn ask(machine: &Machine, input: &WorkThreadCommand) -> Result<WorkThreadResult, ErrorCode> {
    let run = Execution::new(Command::WorkThread { input: input.clone() }, 5);
    let ended = machine.client().complete(&run, &CancellationToken::new()).await;
    let output = ended.map(|completed| completed.output).map_err(|error| error.code())?;
    let Output::WorkThread { result } = output else {
        panic!("{output:?}");
    };
    Ok(result)
}

fn identity(number: u32) -> String {
    format!("00000000-0000-4000-8000-{number:012}")
}

fn create(command: u32, title: &str) -> WorkThreadCommand {
    WorkThreadCommand::Create {
        command_id: identity(command),
        intent: None,
        links: vec![Link {
            key: TICKET.to_owned(),
            kind: LinkKind::JiraIssue,
        }],
        objective: None,
        project_label: None,
        title: title.to_owned(),
    }
}

async fn created(machine: &Machine, command: u32, title: &str) -> String {
    match ask(machine, &create(command, title)).await {
        Ok(WorkThreadResult::Done {
            applied: true,
            follow_revision: 1,
            thread_id: Some(id),
        }) => id,
        other => panic!("{other:?}"),
    }
}

/// How each command about a task ended, for the log of events.
fn told(machine: &Machine) -> Vec<Value> {
    let events = story::events(machine).into_iter();
    events
        .filter(|event| event["annotations"]["command"] == "work-thread")
        .map(|event| json!([event["outcome"], event["error"]]))
        .collect()
}

fn done() -> Value {
    json!(["success", null])
}

/// Every command that the store keeps, the first one first.
fn kept(machine: &Machine) -> Vec<String> {
    let store = Connection::open(machine.path(machine.database)).unwrap();
    let mut commands = store
        .prepare("SELECT command_id FROM work_thread_commands ORDER BY rowid")
        .unwrap();
    let ids = commands.query_map([], |row| row.get(0)).unwrap();
    ids.map(Result::unwrap).collect()
}

/// The same command comes again when a client did not hear the answer, maybe because the engine ended.
#[tokio::test]
async fn a_command_that_comes_again_changes_nothing_more() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    let task = created(&machine, 1, "Beans").await;
    let nobody = WorkThreadCommand::Rename {
        command_id: identity(2),
        thread_id: identity(9),
        title: "Peas".to_owned(),
    };
    let not_found = WorkThreadResult::Refused {
        current_revision: None,
        failure: WorkThreadFailure::NotFound,
        message: "The work thread was not found".to_owned(),
    };
    let again = WorkThreadResult::Done {
        applied: false,
        follow_revision: 1,
        thread_id: Some(task),
    };
    assert_eq!(ask(&machine, &nobody).await, Ok(not_found.clone()));
    assert_eq!(ask(&machine, &create(1, "Beans")).await, Ok(again.clone()));
    assert_eq!(engine.stop().await, (Some(0), String::new()));

    let engine = machine.serve().await;
    assert_eq!(ask(&machine, &nobody).await, Ok(not_found));
    // It is the one of that identity, whatever it says.
    assert_eq!(ask(&machine, &create(1, "Carrots")).await, Ok(again));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    assert_eq!(kept(&machine), [identity(1), identity(2)]);

    assert_eq!(told(&machine), vec![done(); 5], "a refusal is an answer");
}

/// It belongs to this machine, and has the time of the command.
#[tokio::test]
async fn a_task_is_of_the_machine_that_the_engine_runs_on() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    let task = created(&machine, 1, "Beans").await;
    let known = std::fs::read_to_string(machine.path("home/.config/ai-usage/machine.json")).unwrap();
    let known: Value = serde_json::from_str(&known).unwrap();
    let store = Connection::open(machine.path(machine.database)).unwrap();
    let (owner, age): (String, i64) = store
        .query_row(
            "SELECT machine_id, unixepoch() - unixepoch(created_at) FROM work_threads WHERE thread_id = ?",
            [task],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    drop(store);
    assert_eq!(known["id"], json!(owner));
    assert!((0..60).contains(&age), "made {age} s ago");
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// A client hears no more than that it failed. The log says what the store refused.
#[tokio::test]
async fn an_answer_that_cannot_be_read_again_is_told_as_a_failure_of_the_store() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    created(&machine, 1, "Beans").await;
    let store = Connection::open(machine.path(machine.database)).unwrap();
    store
        .execute("UPDATE work_thread_commands SET result_json = 'Beans'", [])
        .unwrap();
    drop(store);
    assert_eq!(ask(&machine, &create(1, "Beans")).await, Err(ErrorCode::CommandFailed));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    let corrupt = json!({ "tag": "UsageStoreError", "code": "corrupt", "operation": "work-thread" });
    assert_eq!(told(&machine), [done(), json!(["failure", corrupt])]);
}

/// No client reads an answer with more words than the protocol allows. The store keeps it, as it was decided.
#[tokio::test]
async fn a_refusal_with_too_many_words_is_a_failure() {
    let machine = Machine::new(CLIENT);
    let engine = machine.serve().await;
    // With what is said of it, a name of 208 bytes makes 240 of them.
    let longest = format!("{}{}", "a".repeat(192), "é".repeat(8));
    let too_long = format!("{}{}", "a".repeat(191), "é".repeat(9));
    let kept_one = created(&machine, 1, "Beans").await;
    let other = created(&machine, 2, &longest).await;
    let combine = |command| WorkThreadCommand::Combine {
        command_id: identity(command),
        participants: [(&kept_one, 1), (&other, 2)]
            .map(|(id, expected_revision)| Participant {
                expected_revision,
                thread_id: id.clone(),
            })
            .to_vec(),
        thread_id: kept_one.clone(),
        ticket_key: TICKET.to_owned(),
    };
    let changed = WorkThreadResult::Refused {
        current_revision: Some(1),
        failure: WorkThreadFailure::RevisionConflict,
        message: format!("“{longest}” changed since the preview"),
    };
    assert_eq!(ask(&machine, &combine(3)).await, Ok(changed));
    let rename = WorkThreadCommand::Rename {
        command_id: identity(4),
        thread_id: other.clone(),
        title: too_long,
    };
    assert!(matches!(
        ask(&machine, &rename).await,
        Ok(WorkThreadResult::Done { applied: true, .. })
    ));
    for _ in 0..2 {
        assert_eq!(ask(&machine, &combine(5)).await, Err(ErrorCode::CommandFailed));
    }
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    assert_eq!(kept(&machine), (1..=5).map(identity).collect::<Vec<_>>());
    let failed = json!(["failure", { "tag": "Error" }]);
    assert_eq!(told(&machine)[..4], [(); 4].map(|()| done()));
    assert_eq!(told(&machine)[4..], [failed.clone(), failed]);
}
