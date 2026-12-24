//! The Sessions of a harness, from the histories on the machine to the report that is served.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

mod support;

use std::fs;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::{Command, Harness};
use ai_usage_control::execution::Execution;
use ai_usage_control::output::Output;
use ai_usage_control::source_control::{Availability, LastOutcome, PublicationOutcome};
use ai_usage_store::StoreSnapshot;
use serde_json::{Value, json};
use support::{Machine, answering};
use tokio_util::sync::CancellationToken;

const CODEX: SourceId = SourceId::CodexSessions;

/// A Session of one answer, as Codex writes it.
fn history(id: &str, cwd: &str, input: u64) -> String {
    let used =
        json!({ "input_tokens": input, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": input + 10 });
    let info = json!({ "total_token_usage": used, "last_token_usage": used });
    let records = [
        (
            "session_meta",
            json!({ "id": id, "cwd": cwd, "originator": "codex_cli_rs", "source": "cli" }),
        ),
        (
            "turn_context",
            json!({ "turn_id": "turn-1", "model": "gpt-5", "cwd": cwd }),
        ),
        (
            "event_msg",
            json!({ "type": "user_message", "message": "Fix the parser" }),
        ),
        ("event_msg", json!({ "type": "token_count", "info": info })),
    ];
    let line = |(kind, payload): (&str, Value)| {
        let record = json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": kind, "payload": payload });
        format!("{record}\n")
    };
    records.map(line).concat()
}

trait Codex {
    fn codex_wrote(&self, id: &str, text: &str);
    fn served(&self) -> Vec<Served>;
    async fn ask(&self, command: Command) -> Output;
}

#[derive(Debug, PartialEq)]
struct Served {
    session: String,
    machine: String,
    input: u64,
}

fn served(session: &str, machine: &str, input: u64) -> Served {
    Served {
        session: session.to_owned(),
        machine: machine.to_owned(),
        input,
    }
}

impl Codex for Machine {
    fn codex_wrote(&self, id: &str, text: &str) {
        let directory = self.path("home/.codex/sessions/2026/05/01");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join(format!("rollout-2026-05-01T10-00-00-{id}.jsonl")), text).unwrap();
    }

    /// The Sessions of the report that is served.
    fn served(&self) -> Vec<Served> {
        let store = StoreSnapshot::open(&self.path("store/usage.sqlite")).unwrap();
        let read = store.read("readServedSessions", |store| {
            let mut statement =
                store.prepare("SELECT row_json FROM served_report_rows JOIN served_report_current USING (revision)")?;
            let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        });
        let sessions = read.unwrap().into_iter().map(|row| {
            let row: Value = serde_json::from_str(&row).unwrap();
            let source = &row["source"];
            served(
                source["sourceSessionId"].as_str().unwrap(),
                source["machineLabel"].as_str().unwrap(),
                row["tokIn"].as_u64().unwrap(),
            )
        });
        let mut sessions: Vec<_> = sessions.collect();
        sessions.sort_by(|left, right| left.session.cmp(&right.session));
        sessions
    }

    async fn ask(&self, command: Command) -> Output {
        let run = Execution::new(command, 5);
        let ended = self.client().complete(&run, &CancellationToken::new()).await;
        ended.unwrap().output
    }
}

#[tokio::test]
async fn sessions_are_collected_and_published() {
    let machine = Machine::new(&answering());
    // Codex was stopped while it wrote, and went on later.
    let cut = r#"{"timestamp":"2026-05-01T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count""#;
    machine.codex_wrote("one", &format!("{cut}\n{}", history("one", "/work/parser", 100)));
    let engine = machine.serve().await;
    let entry = machine.ran(CODEX).await;
    assert_eq!(
        (entry.availability, entry.last_outcome),
        (Availability::Detected, LastOutcome::Warning)
    );
    assert_eq!((entry.input_count, entry.output_count), (Some(1), Some(1)));
    let told: Vec<_> = entry
        .warnings
        .iter()
        .map(|warning| warning.message.as_deref().unwrap())
        .collect();
    let dropped = "Codex sessions dropped 1 unreadable history record(s); the affected sessions are lower bounds.";
    assert_eq!(told, [dropped]);

    // Whoever asks for a fresh report gets one with what was written since.
    machine.codex_wrote("two", &history("two", "/work/lexer", 200));
    let fresh = Command::CollectFreshReport {
        harness: Some(Harness::Codex),
        include_cursor: false,
    };
    let Output::Collection { publication, sources } = machine.ask(fresh.clone()).await else {
        panic!("no collection");
    };
    let codex = sources.iter().find(|source| source.id == CODEX).unwrap();
    assert_eq!(
        (codex.last_outcome, codex.output_count),
        (LastOutcome::Warning, Some(2))
    );
    let first = [served("one", "Machine one", 100), served("two", "Machine one", 200)];
    assert_eq!(machine.served(), first);

    // Nothing changed, so the report is the same.
    let Output::Collection { publication: again, .. } = machine.ask(fresh).await else {
        panic!("no collection");
    };
    assert_eq!(again.revision, publication.revision);

    let state = machine.status().await.source_control.publication;
    assert_eq!((state.last_outcome, state.dirty), (PublicationOutcome::Success, false));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

#[tokio::test]
async fn a_machine_has_its_new_name_everywhere() {
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    let rename = Command::SetMachineLabel {
        label: "Desk".to_owned(),
    };
    let Output::Machine { machine: renamed } = machine.ask(rename).await else {
        panic!("no machine");
    };
    assert_eq!(renamed.label, "Desk");
    assert_eq!(machine.served(), [served("one", "Desk", 100)]);
    // The rows that come later have it too.
    machine.codex_wrote("two", &history("two", "/work/lexer", 200));
    machine.ask(Command::RunSource { source_id: CODEX }).await;
    assert_eq!(
        machine.served(),
        [served("one", "Desk", 100), served("two", "Desk", 200)]
    );
    assert_eq!(engine.stop().await, (Some(0), String::new()));
    let identity = machine.path("home/.config/ai-usage/machine.json");
    let kept: Value = serde_json::from_str(&fs::read_to_string(&identity).unwrap()).unwrap();
    assert_eq!(kept["label"], "Desk");

    // Somebody changes the file while no engine runs.
    fs::write(&identity, json!({ "id": kept["id"], "label": "Laptop" }).to_string()).unwrap();
    let engine = machine.serve().await;
    assert_eq!(
        machine.served(),
        [served("one", "Laptop", 100), served("two", "Laptop", 200)]
    );
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// The name in the configuration has the last word, and neither changes when it cannot.
#[tokio::test]
async fn a_machine_keeps_its_name_when_the_configuration_refuses_another_one() {
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    fs::write(machine.path("home/.config/ai-usage/machine.json"), "{ damaged").unwrap();
    let rename = Execution::new(
        Command::SetMachineLabel {
            label: "Desk".to_owned(),
        },
        5,
    );
    let ended = machine.client().complete(&rename, &CancellationToken::new()).await;
    assert!(ended.is_err());
    machine.ask(Command::Publish).await;
    assert_eq!(machine.served(), [served("one", "Machine one", 100)]);
    let expected = "usage-engine commandFailure=set-machine-label reason=configuration-refused\n";
    assert_eq!(engine.stop().await, (Some(0), expected.to_owned()));
}
