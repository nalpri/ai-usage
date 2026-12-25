//! The Sessions of a harness, from the histories on the machine to the report that is served.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

mod story;
mod support;

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::slice;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::{Command, Harness};
use ai_usage_control::envelope::Admission;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::event::Payload;
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::CommandId;
use ai_usage_control::output::Output;
use ai_usage_control::source_control::{Availability, LastOutcome, Lifecycle, PublicationOutcome};
use ai_usage_control::status::Readiness;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use jiff::SignedDuration;
use rusqlite::Connection;
use rustix::process::Signal;
use serde_json::{Value, json};
use support::{LONGEST, Machine, answering};
use tokio_util::sync::CancellationToken;

const CLAUDE: SourceId = SourceId::ClaudeSessions;
const CODEX: SourceId = SourceId::CodexSessions;
const DESKTOP: SourceId = SourceId::ClaudeDesktopSessions;
const OPENCODE: SourceId = SourceId::OpencodeSessions;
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

/// One of the last hour, which the operator began on a branch of `garden/allotment`.
fn history_on(id: &str, cwd: &str, host: &str, branch: &str) -> String {
    let began = Clock::from_environment().unwrap().now() - SignedDuration::from_hours(1);
    let place = json!({ "branch": branch, "repository_url": format!("git@{host}:garden/allotment.git") });
    history(id, cwd, 100)
        .replace("2026-05-01T10:00:00.000Z", &format!("{began:.3}"))
        .replace(
            "\"originator\"",
            &format!("\"git\":{place},\"thread_source\":\"user\",\"originator\""),
        )
}

/// A Session of one answer, as Claude Code writes it.
fn transcript(id: &str, input: u64) -> String {
    let answer = json!({
        "id": format!("{id}-1"), "role": "assistant", "model": "claude-sonnet-4-5", "content": [],
        "usage": { "input_tokens": input, "output_tokens": 10 },
    });
    let messages = [
        ("user", json!({ "role": "user", "content": "Fix the parser" })),
        ("assistant", answer),
    ];
    let line = |(kind, message): (&str, Value)| {
        let record = json!({
            "timestamp": "2026-05-01T10:00:00.000Z", "type": kind, "sessionId": id, "cwd": "/work/parser",
            "message": message,
        });
        format!("{record}\n")
    };
    messages.map(line).concat()
}

/// A Session of one answer, as OpenCode writes it.
fn answer(database: &Connection, session: &str, input: u64, date: &Value) {
    let message = json!({
        "role": "assistant", "providerID": "openai", "modelID": "gpt-5.5", "time": { "created": date },
        "tokens": { "input": input, "output": 10 },
    });
    let statement = "INSERT INTO message (session_id, time_created, data) VALUES (?, 0, ?)";
    database.execute(statement, (session, message.to_string())).unwrap();
}

fn rename(label: &str) -> Command {
    Command::SetMachineLabel {
        label: label.to_owned(),
    }
}

trait Histories {
    fn claude_wrote(&self, path: &str, text: &str);
    fn codex_wrote(&self, id: &str, text: &str);
    /// RTK made the output of a command shorter while the Sessions of [`history`] ran.
    fn rtk_saved(&self, directory: &str, tokens: u64);
    fn served_rows(&self) -> Vec<Value>;
    /// OpenCode, which has its database open and its log beside it.
    fn opencode(&self) -> Connection;
    fn served(&self) -> Vec<Served>;
    async fn ask(&self, command: Command) -> Output;
    /// From now on the configuration takes no other name, and the store does not take the one before back from `Desk`.
    /// What is returned puts that right.
    fn keeps_its_new_name(&self) -> impl FnOnce();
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

impl Histories for Machine {
    fn claude_wrote(&self, path: &str, text: &str) {
        let path = self.path("home/.claude/projects/-work-parser").join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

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

    fn opencode(&self) -> Connection {
        let directory = self.path("home/.local/share/opencode");
        fs::create_dir_all(&directory).unwrap();
        let database = Connection::open(directory.join("opencode.db")).unwrap();
        let tables = "PRAGMA journal_mode = WAL;
            CREATE TABLE session (id, parent_id, title, directory, summary_additions, summary_deletions);
            CREATE TABLE message (id INTEGER PRIMARY KEY, session_id, time_created, data);
            CREATE TABLE part (id, message_id, session_id, time_created, data);";
        database.execute_batch(tables).unwrap();
        database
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

    fn keeps_its_new_name(&self) -> impl FnOnce() {
        // No writer takes a lock that is a link.
        let lock = self.path("home/.config/ai-usage/machine.json.lock");
        symlink("elsewhere", &lock).unwrap();
        let store = self.path("store/usage.sqlite");
        let run = |store: &Path, script| Connection::open(store).unwrap().execute_batch(script).unwrap();
        run(
            &store,
            "CREATE TRIGGER kept BEFORE UPDATE ON usage_local_machine
             WHEN OLD.machine_label = 'Desk' BEGIN SELECT RAISE(ABORT, 'kept'); END",
        );
        move || {
            run(&store, "DROP TRIGGER kept");
            fs::remove_file(&lock).unwrap();
        }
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

    // Nothing changed, so nobody asks for another report.
    let publications = async || {
        let state = machine.status().await.source_control.publication;
        (
            state.requested_generation,
            state.dirty_generation,
            state.published_generation,
        )
    };
    let before = publications().await;
    machine.ask(run).await;
    assert_eq!(publications().await, before);
    assert_eq!(machine.status().await.current_publication(), published);

    let state = machine.status().await.source_control.publication;
    assert_eq!((state.last_outcome, state.dirty), (PublicationOutcome::Success, false));
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// The store has the new name already. Whoever wants a report of now is not given the one with the old name.
#[tokio::test]
async fn a_report_with_the_name_from_before_is_not_a_fresh_one() {
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    let fresh = Command::CollectFreshReport {
        harness: None,
        include_cursor: false,
    };
    machine.ask(fresh.clone()).await;
    let run = |script| {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        store.execute_batch(script).unwrap();
    };
    run("CREATE TRIGGER kept BEFORE INSERT ON served_report_revisions BEGIN SELECT RAISE(ABORT, 'kept'); END");
    for command in [rename("Desk"), fresh.clone(), fresh.clone()] {
        let request = Execution::new(command, 5);
        let ended = machine.client().complete(&request, &CancellationToken::new()).await;
        assert_eq!(ended.unwrap_err().code(), ErrorCode::CommandFailed);
    }
    let publication = machine.status().await.source_control.publication;
    assert!(publication.pending_demand);
    assert_eq!(machine.served(), [served("one", "Machine one", 100)]);
    run("DROP TRIGGER kept");
    machine.ask(fresh).await;
    assert_eq!(machine.served(), [served("one", "Desk", 100)]);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// Claude Code has a file for each Session, and one for each agent that a Session started.
#[tokio::test]
async fn the_sessions_of_claude_code_outlive_its_transcripts() {
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    machine.claude_wrote("two.jsonl", &transcript("two", 200));
    machine.claude_wrote("two/subagents/agent-three.jsonl", &transcript("two", 300));
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    let entry = machine.ran(CLAUDE).await;
    assert_eq!((entry.input_count, entry.output_count), (Some(2), Some(2)));
    let told: Vec<_> = entry.warnings.iter().map(|warning| warning.code.as_str()).collect();
    assert_eq!(told, ["claude.settings"]);
    let run = |source_id| Command::RunSource { source_id };
    machine.ask(run(CLAUDE)).await;
    let sessions = [
        served("agent-three", "Machine one", 300),
        served("one", "Machine one", 100),
        served("two", "Machine one", 200),
    ];
    assert_eq!(machine.served(), sessions);

    // Claude Code deletes what is old, and the operator may delete the rest.
    fs::remove_file(machine.path("home/.claude/projects/-work-parser/two.jsonl")).unwrap();
    machine.ask(run(CLAUDE)).await;
    assert_eq!(machine.served(), sessions);
    fs::rename(machine.path("home/.claude"), machine.path("elsewhere")).unwrap();
    machine.ask(run(CLAUDE)).await;
    let status = machine.status().await;
    let mut entries = status.source_control.sources.iter();
    let entry = entries.find(|entry| entry.id == CLAUDE).unwrap();
    assert_eq!(
        (entry.availability, entry.last_outcome),
        (Availability::NotDetected, LastOutcome::Skipped)
    );
    machine.ask(Command::Publish).await;
    assert_eq!(machine.served(), sessions);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// A Session that nobody asked anything has only its id for a name.
#[tokio::test]
async fn a_session_of_claude_code_has_the_title_that_claude_desktop_gave_it() {
    let machine = Machine::new(&answering());
    let transcript = transcript("one", 100);
    machine.claude_wrote("one.jsonl", transcript.split_once('\n').unwrap().1);
    let registry = machine.path("home/.config/Claude/claude-code-sessions/account/home");
    fs::create_dir_all(&registry).unwrap();
    let names = |title: &str| {
        let session = json!({
            "cliSessionId": "one", "createdAt": 0, "cwd": "/work/parser", "isArchived": false, "lastActivityAt": 0,
            "sessionId": "local_a", "title": title,
        });
        fs::write(registry.join("local_a.json"), session.to_string()).unwrap();
    };
    let name = || -> String {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let query = "SELECT row_json ->> 'name' FROM served_report_rows JOIN served_report_current USING (revision)";
        store.query_row(query, [], |row| row.get(0)).unwrap()
    };
    names("The parser");
    let engine = machine.serve().await;
    machine.ran(CLAUDE).await;
    let entry = machine.ran(DESKTOP).await;
    assert_eq!((entry.input_count, entry.output_count), (Some(1), Some(1)));
    assert!(entry.warnings.is_empty(), "{:?}", entry.warnings);
    machine.ask(Command::Publish).await;
    assert_eq!(name(), "The parser");

    names("The other parser");
    machine.ask(Command::RunSource { source_id: DESKTOP }).await;
    machine.ask(Command::Publish).await;
    assert_eq!(name(), "The other parser");
    assert_eq!(engine.stop().await.0, Some(0));
}

/// OpenCode goes on while its database is read, and nobody waits for the other.
#[tokio::test]
async fn the_sessions_of_opencode_are_read_while_it_runs() {
    let machine = Machine::new(&answering());
    let opencode = machine.opencode();
    let date = json!(1_777_629_600_000_u64);
    answer(&opencode, "one", 100, &date);
    let engine = machine.serve().await;
    let entry = machine.ran(OPENCODE).await;
    assert_eq!((entry.input_count, entry.output_count), (Some(1), Some(1)));
    assert!(entry.warnings.is_empty(), "{:?}", entry.warnings);

    // What it writes is in its log only.
    answer(&opencode, "two", 200, &date);
    let run = || machine.ask(Command::RunSource { source_id: OPENCODE });
    run().await;
    machine.ask(Command::Publish).await;
    let sessions = [served("one", "Machine one", 100), served("two", "Machine one", 200)];
    assert_eq!(machine.served(), sessions);

    // It may keep everybody out, and it may go away with all that it has.
    let alone = "PRAGMA locking_mode = EXCLUSIVE; DELETE FROM message WHERE session_id = 'one';";
    opencode.execute_batch(alone).unwrap();
    run().await;
    let status = machine.status().await;
    let entry = status.source_control.sources.iter().find(|entry| entry.id == OPENCODE);
    let told = entry.unwrap().warnings.iter().map(|warning| warning.code.as_str());
    assert_eq!(told.collect::<Vec<_>>(), ["openDatabase"]);
    opencode.close().unwrap();
    fs::rename(machine.path("home/.local/share/opencode"), machine.path("elsewhere")).unwrap();
    run().await;
    machine.ask(Command::Publish).await;
    assert_eq!(machine.served(), sessions);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// The names of hosts, the shared branches and the default branch are those that the machine says at that moment.
#[tokio::test]
async fn the_tasks_of_work_follow_a_report_that_says_something_new() {
    let machine = Machine::new(&answering());
    let clone = machine.path("work/allotment");
    fs::create_dir_all(clone.join(".git/refs/remotes/origin")).unwrap();
    fs::write(
        clone.join(".git/refs/remotes/origin/HEAD"),
        "ref: refs/remotes/origin/usual\n",
    )
    .unwrap();
    fs::create_dir_all(machine.path("home/.ssh")).unwrap();
    let hosts = "Host gh-work\n  HostName github.com\nHost lab\n  HostName lab.example\n";
    fs::write(machine.path("home/.ssh/config"), hosts).unwrap();
    let settings = json!({ "github": { "hostAliases": { "lab": "gitlab.example" }, "sharedBranches": ["release"] } });
    fs::write(machine.path("home/.config/ai-usage/config.json"), settings.to_string()).unwrap();
    let wrote = |id: &str, host: &str, branch: &str| {
        machine.codex_wrote(id, &history_on(id, clone.to_str().unwrap(), host, branch));
    };
    let tasks = || -> Vec<(String, String)> {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let mut tasks = store
            .prepare("SELECT origin_key, title FROM work_threads ORDER BY origin_key")
            .unwrap();
        let tasks = tasks.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        tasks.collect::<Result<_, _>>().unwrap()
    };
    let of = |branch: &str, title: &str| (format!("branch:{branch}"), title.to_owned());
    for (id, host, branch) in [
        ("a", "gh-work", "feature/a"),
        ("b", "gh-work", "usual"),
        ("c", "lab", "release"),
    ] {
        wrote(id, host, branch);
    }

    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    machine.ask(Command::Publish).await;
    let first = of("github.com/garden/allotment@feature/a", "feature/a");
    assert_eq!(tasks(), slice::from_ref(&first));

    let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
    store.execute("UPDATE work_threads SET title = 'My name'", ()).unwrap();
    drop(store);
    wrote("d", "gh-work", "feature/a");
    wrote("e", "lab", "feature/e");
    machine.ask(Command::RunSource { source_id: CODEX }).await;
    machine.ask(Command::Publish).await;
    let second = of("gitlab.example/garden/allotment@feature/e", "feature/e");
    assert_eq!(tasks(), [(first.0, "My name".to_owned()), second]);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// The task that nobody can read keeps the branches from all of them, and nothing else. They follow as soon as it is put
/// right, though the report has nothing new to say then, and by the same configuration.
#[tokio::test]
async fn a_look_at_the_branches_that_fails_is_told_and_made_up_for() {
    let machine = Machine::new(&answering());
    let settings = json!({ "github": { "hostAliases": { "lab": "github.com" }, "sharedBranches": ["release"] } });
    fs::write(machine.path("home/.config/ai-usage/config.json"), settings.to_string()).unwrap();
    let wrote = |id: &str, host: &str, branch: &str| {
        machine.codex_wrote(id, &history_on(id, "/work/allotment", host, branch));
    };
    let run = |script: &str| {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        store.execute_batch(script).unwrap();
    };
    let held = || -> Vec<(String, String)> {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let mut held = store
            .prepare(
                "SELECT title, replace(link_key, 'branch:github.com/garden/allotment@', '')
                 FROM work_threads JOIN work_thread_links USING (thread_id) WHERE kind = 'branch' ORDER BY 1, 2",
            )
            .unwrap();
        let held = held.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        held.collect::<Result<_, _>>().unwrap()
    };
    let of = |title: &str, branch: &str| (title.to_owned(), branch.to_owned());
    wrote("a", "github.com", "fix/KEY-12/plan");
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    machine.ask(Command::Publish).await;
    run("UPDATE work_threads SET title = 'Beans', note = ''");
    for (id, host, branch) in [
        ("b", "github.com", "fix/KEY-12/build"),
        ("c", "lab", "feature/c"),
        ("d", "lab", "release"),
    ] {
        wrote(id, host, branch);
    }
    machine.ask(Command::RunSource { source_id: CODEX }).await;
    machine.ask(Command::Publish).await;
    assert_eq!(machine.served().len(), 4);
    assert_eq!(held(), [of("Beans", "fix/KEY-12/plan")]);

    run("UPDATE work_threads SET note = NULL");
    machine.ask(Command::Publish).await;
    let all = [
        of("Beans", "fix/KEY-12/build"),
        of("Beans", "fix/KEY-12/plan"),
        of("feature/c", "feature/c"),
    ];
    assert_eq!(held(), all);
    machine.ask(Command::Publish).await;
    assert_eq!(engine.stop().await, (Some(0), String::new()));

    let looks = story::events(&machine).into_iter();
    let looks = looks.filter(|event| event["boundary"] == "work.branches");
    let failures: Vec<Option<String>> = looks
        .map(|event| (event["outcome"] != "success").then(|| event["error"].to_string()))
        .collect();
    let unreadable = r#"{"tag":"UsageStoreError","code":"corrupt","operation":"work-thread"}"#;
    assert!(
        failures.iter().flatten().all(|error| error == unreadable),
        "{failures:?}"
    );
    let made_up_for = failures.rsplit(Option::is_some).next().unwrap();
    assert!(made_up_for.len() == 1 && failures.len() > 2, "{failures:?}");
}

/// The engines of these tests run in Paris. What one of another zone kept of the same file does not hold there.
#[tokio::test]
async fn a_date_without_an_offset_is_one_of_the_machine() {
    let machine = Machine::new(&answering());
    let local = |text: String| text.replace("10:00:00.000Z", "10:00:00");
    machine.codex_wrote("one", &local(history("one", "/work/parser", 100)));
    machine.claude_wrote("two.jsonl", &local(transcript("two", 200)));
    answer(&machine.opencode(), "three", 300, &json!("2026-05-01T10:00:00"));
    // What is read of a database that was just written is not kept.
    let database = fs::File::options()
        .write(true)
        .open(machine.path("home/.local/share/opencode/opencode.db"));
    let long_ago = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_777_629_600);
    database.unwrap().set_modified(long_ago).unwrap();
    for (zone, start) in [
        ("Asia/Tokyo", "2026-05-01T01:00:00.000Z"),
        ("Europe/Paris", "2026-05-01T08:00:00.000Z"),
    ] {
        let mut program = machine.program(env!("CARGO_BIN_EXE_ai-usage-engine"));
        program.arg("serve").args(["--port", "0"]).env("TZ", zone);
        let engine = machine.ready(machine.start_program(program)).await;
        for source_id in [CODEX, CLAUDE, OPENCODE] {
            machine.ask(Command::RunSource { source_id }).await;
        }
        machine.ask(Command::Publish).await;
        assert_eq!(engine.stop().await, (Some(0), String::new()));
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let mut rows = store
            .prepare("SELECT row_json ->> 'date' FROM usage_rows ORDER BY row_json ->> 'date'")
            .unwrap();
        let dates = rows.query_map((), |row| row.get::<_, String>(0)).unwrap();
        assert_eq!(dates.map(Result::unwrap).collect::<Vec<_>>(), [start; 3], "{zone}");
    }
}

/// Whoever changed something is told so and finds it in the report, also when the engine is told to end meanwhile. What
/// the engine queued by itself is left to the next one.
#[tokio::test]
async fn a_command_that_changed_something_ends_before_the_engine() {
    let machine = Machine::new(&answering());
    machine.claude_wrote("one.jsonl", &transcript("one", 100));
    machine.codex_wrote("two", &history("two", "/work/parser", 200));
    // The engine waits for this cache for some seconds. Its next report comes after the Sessions.
    let cache = machine.path("home/.config/ai-usage/claude-session-facts-cache.sqlite");
    let cache = Connection::open(cache).unwrap();
    cache.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let engine = machine.serve().await;
    let client = machine.client();
    let mut changes = client.changes();
    assert!(matches!(changes.next().await.unwrap().payload, Payload::Status(_)));
    for label in ["Desk", "Never"] {
        let admitted = client.execute(&rename(label), &CommandId::random()).await;
        assert!(admitted.unwrap().admission.is_ok());
    }
    let name = || {
        let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
        let name = store.query_row("SELECT machine_label FROM usage_local_machine", (), |row| row.get(0));
        name.unwrap_or_else(|_| String::new())
    };
    while name() != "Desk" {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    engine.signal(Signal::TERM);
    let mut ended = async || {
        let ended = async {
            loop {
                if let Payload::CommandCompleted(completion) = changes.next().await.unwrap().payload {
                    break completion.outcome.map_err(|error| error.code);
                }
            }
        };
        tokio::time::timeout(LONGEST, ended).await.unwrap()
    };
    // The one that waited for its turn never has it.
    assert_eq!(ended().await, Err(ErrorCode::Aborted));
    cache.execute_batch("ROLLBACK").unwrap();
    let Ok(Output::Machine { machine: renamed }) = ended().await else {
        panic!("no machine");
    };
    assert_eq!(renamed.label, "Desk");
    assert_eq!(engine.ended().await, (Some(0), String::new()));
    assert_eq!(machine.served(), [served("one", "Desk", 100)]);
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
    let Output::Machine { machine: renamed } = machine.ask(rename("Desk")).await else {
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

/// The scan waits for its cache, which somebody else holds, until the quota was read.
#[tokio::test]
async fn a_quota_is_read_while_the_histories_are_scanned() {
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    assert_eq!(engine.stop().await, (Some(0), String::new()));

    let cache = Connection::open(machine.path("home/.config/ai-usage/codex-session-facts-cache.sqlite")).unwrap();
    cache.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let engine = machine.serve().await;
    machine.ran(SourceId::CodexUsageLimits).await;
    let status = machine.status().await;
    let mut entries = status.source_control.sources.iter();
    let scan = entries.find(|entry| entry.id == CODEX).unwrap();
    assert_eq!(
        (scan.lifecycle, scan.last_outcome),
        (Lifecycle::Running, LastOutcome::NotRun)
    );
    cache.execute_batch("ROLLBACK").unwrap();
    assert_eq!(machine.ran(CODEX).await.last_outcome, LastOutcome::Success);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// A store that has another name than the configuration would mix both, so nothing is written until the next start.
#[tokio::test]
async fn an_engine_that_cannot_put_a_name_back_writes_nothing_any_more() {
    let machine = Machine::new("arrive; stay");
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    // The provider is asked at the same time, and does not answer.
    machine.has("home/arrived").await;
    let repair = machine.keeps_its_new_name();

    // Two commands wait behind the one that fails.
    let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
    store.execute_batch("BEGIN IMMEDIATE").unwrap();
    let client = machine.client();
    let mut changes = client.changes();
    assert!(changes.next().await.is_ok());
    let disable = Command::SetSourceEnabled {
        enabled: false,
        source_id: SourceId::ClaudeUsageLimits,
    };
    for (name, command) in [
        ("rename", rename("Desk")),
        ("disable", disable),
        ("publish", Command::Publish),
    ] {
        let admitted = client.execute(&command, &CommandId::parse(name).unwrap()).await;
        assert_eq!(admitted.unwrap().admission, Ok(Admission::Accepted), "{name}");
    }
    store.execute_batch("ROLLBACK").unwrap();
    // An engine cannot leave a store as one file while somebody else has it open.
    drop(store);
    let mut told = Vec::new();
    let telling = async {
        while told.len() < 4 {
            match changes.next().await.unwrap().payload {
                Payload::CommandCompleted(ended) => {
                    let code = ended.outcome.unwrap_err().code.to_string();
                    told.push([ended.command_id.to_string(), code]);
                }
                Payload::Status(status) => {
                    let Readiness::Degraded(reason) = status.readiness else {
                        unreachable!("the engine is {:?}", status.readiness);
                    };
                    told.push(["status".to_owned(), reason.code]);
                }
                Payload::SourceControl(_) | Payload::ReportPublished(_) => {}
            }
        }
    };
    tokio::time::timeout(LONGEST, telling).await.unwrap();
    let expected = [
        ["rename", "command-failed"],
        ["status", "mutation-consistency-unknown"],
        ["disable", "engine-busy"],
        ["publish", "engine-busy"],
    ];
    assert_eq!(told, expected);
    assert!(!machine.path("home/.config/ai-usage/config.json").exists());
    // No source goes on, and nothing else begins.
    machine.has_no_client_left().await;
    let publish = Execution::new(Command::Publish, 5);
    let refused = client.complete(&publish, &CancellationToken::new()).await;
    assert_eq!(refused.unwrap_err().code(), ErrorCode::EngineUnavailable);
    let expected = "usage-engine cleanupFailure=runtime
Usage engine failed to start or complete its command.
usage-engine startupFailureKind=startup-failure
";
    assert_eq!(engine.stop().await, (Some(1), expected.to_owned()));

    // The configuration has the last word at the next start.
    repair();
    machine.behaves(&answering());
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    assert_eq!(machine.served(), [served("one", "Machine one", 100)]);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}

/// The name in the configuration has the last word, and neither changes when it cannot.
#[tokio::test]
async fn a_machine_keeps_its_name_when_the_configuration_refuses_another_one() {
    let machine = Machine::new(&answering());
    machine.codex_wrote("one", &history("one", "/work/parser", 100));
    let engine = machine.serve().await;
    machine.ran(CODEX).await;
    // Nothing is written through a link.
    let configuration = machine.path("home/.config/ai-usage/machine.json");
    fs::rename(&configuration, machine.path("machine.json")).unwrap();
    symlink(machine.path("machine.json"), &configuration).unwrap();
    let rename = Execution::new(rename("Desk"), 5);
    let ended = machine.client().complete(&rename, &CancellationToken::new()).await;
    assert!(ended.is_err());
    machine.ask(Command::Publish).await;
    assert_eq!(machine.served(), [served("one", "Machine one", 100)]);
    assert_eq!(engine.stop().await, (Some(0), String::new()));
}
