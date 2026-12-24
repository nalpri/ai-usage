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
use rusqlite::Connection;
use serde_json::{Value, json};
use support::{Machine, answering};
use tokio_util::sync::CancellationToken;

const CODEX: SourceId = SourceId::CodexSessions;
const RTK: SourceId = SourceId::RtkSavings;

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
    /// RTK made the output of a command shorter while the Sessions of [`history`] ran.
    fn rtk_saved(&self, directory: &str, tokens: u64);
    fn served_rows(&self) -> Vec<Value>;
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

    fn rtk_saved(&self, directory: &str, tokens: u64) {
        let rtk = self.path("home/.local/share/rtk");
        fs::create_dir_all(&rtk).unwrap();
        let history = Connection::open(rtk.join("history.db")).unwrap();
        let script = format!(
            "CREATE TABLE commands (timestamp TEXT NOT NULL, project_path TEXT, input_tokens INTEGER NOT NULL,
                                    output_tokens INTEGER NOT NULL, saved_tokens INTEGER NOT NULL);
             INSERT INTO commands VALUES ('2026-05-01T10:01:00.5+00:00', '{directory}', 90, 20, {tokens})"
        );
        history.execute_batch(&script).unwrap();
    }

    /// The rows of the report that is served, in the order of their Sessions.
    fn served_rows(&self) -> Vec<Value> {
        let store = StoreSnapshot::open(&self.path("store/usage.sqlite")).unwrap();
        let read = store.read("readServedSessions", |store| {
            let mut statement =
                store.prepare("SELECT row_json FROM served_report_rows JOIN served_report_current USING (revision)")?;
            let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        });
        let rows = read.unwrap().into_iter();
        let mut rows: Vec<Value> = rows.map(|row| serde_json::from_str(&row).unwrap()).collect();
        rows.sort_by_key(|row| row["source"]["sourceSessionId"].to_string());
        rows
    }

    fn served(&self) -> Vec<Served> {
        let sessions = self.served_rows().into_iter().map(|row| {
            let source = &row["source"];
            served(
                source["sourceSessionId"].as_str().unwrap(),
                source["machineLabel"].as_str().unwrap(),
                row["tokIn"].as_u64().unwrap(),
            )
        });
        sessions.collect()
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

    // Whoever asks for a run is answered once what it changed is published.
    machine.codex_wrote("two", &history("two", "/work/lexer", 200));
    let run = Command::RunSource { source_id: CODEX };
    machine.ask(run.clone()).await;
    let first = [served("one", "Machine one", 100), served("two", "Machine one", 200)];
    assert_eq!(machine.served(), first);
    let published = machine.status().await.current_publication();
    assert!(published.is_some());

    // Nothing changed, so the report is the same.
    machine.ask(run).await;
    assert_eq!(machine.status().await.current_publication(), published);

    let state = machine.status().await.source_control.publication;
    assert_eq!((state.last_outcome, state.dirty), (PublicationOutcome::Success, false));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

#[tokio::test]
async fn a_fresh_report_has_the_sessions_and_what_rtk_saved_in_them() {
    let fresh = || Command::CollectFreshReport {
        harness: Some(Harness::Codex),
        include_cursor: false,
    };
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    let Output::Collection { sources, .. } = machine.ask(fresh()).await else {
        panic!("no collection");
    };
    let told: Vec<_> = sources.iter().map(|source| (source.id, source.availability)).collect();
    assert_eq!(
        told,
        [(CODEX, Availability::Detected), (RTK, Availability::NotDetected)]
    );
    let saved = || {
        let rows = machine.served_rows().into_iter();
        rows.map(|row| row["rtkSavedTokens"].as_u64()).collect::<Vec<_>>()
    };
    assert_eq!(saved(), [None]);

    machine.rtk_saved("/work/lexer/src", 30);
    machine.ask(Command::DetectAll).await;
    assert_eq!(machine.ran(RTK).await.last_outcome, LastOutcome::Success);
    machine.codex_wrote("two", &history("two", "/work/lexer", 200));
    let Output::Collection { sources, publication } = machine.ask(fresh()).await else {
        panic!("no collection");
    };
    let counts: Vec<_> = sources
        .iter()
        .map(|source| (source.input_count, source.output_count))
        .collect();
    assert_eq!(counts, [(Some(2), Some(2)), (Some(2), Some(1))]);
    assert_eq!(saved(), [None, Some(30)]);
    assert_eq!(machine.status().await.current_publication(), Some(publication));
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
