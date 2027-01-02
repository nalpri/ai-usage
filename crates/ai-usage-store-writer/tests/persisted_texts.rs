//! What is kept as JSON, as it was written once: it is still read, and nothing of it is left out.
//!
//! The rows of `persisted/rows.sql` are only added to, see there.
#![allow(
    clippy::indexing_slicing,
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::IssueKey;
use ai_usage_domain::vocabulary::Vocabulary;
use ai_usage_domain::work_command::WorkThreadCommand;
use ai_usage_domain::work_thread::{EventKind, FollowState, ThreadEvent};
use ai_usage_platform::clock::Clock;
use ai_usage_store::work::requests::codex_work;
use ai_usage_store::work::sessions::attention::{Selection, registry};
use ai_usage_store::work::threads::events;
use ai_usage_store::{StoreSnapshot, delegations, reviews};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::jira_issues::{Left, checkpoint};
use ai_usage_store_writer::work::carry_out;
use jiff::tz::TimeZone;
use rusqlite::Connection;
use serde_json::{Map, Value, json};
use tempfile::TempDir;

const ROWS: &str = include_str!("persisted/rows.sql");

/// What was stored of one row: each text by the name of its column.
type Stored = Map<String, Value>;

struct Store {
    _directory: TempDir,
    path: PathBuf,
    writer: StoreWriter,
}

impl Store {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("usage.sqlite");
        let clock = Clock::frozen("2026-12-05T12:00:00Z".parse().unwrap());
        let writer = StoreWriter::open(&path, &clock).unwrap();
        let db = Connection::open(&path).unwrap();
        // The entries are there without their tasks.
        db.execute_batch(&format!("PRAGMA foreign_keys = OFF; BEGIN; {ROWS} COMMIT;"))
            .unwrap();
        Self {
            _directory: directory,
            path,
            writer,
        }
    }

    fn snapshot(&self) -> StoreSnapshot {
        StoreSnapshot::open(&self.path).unwrap()
    }

    /// The rows of a table by one of its columns. There is at least one.
    fn stored(&self, table: &str, key: &str) -> BTreeMap<String, Stored> {
        let db = Connection::open(&self.path).unwrap();
        let mut statement = db.prepare(&format!("SELECT * FROM {table}")).unwrap();
        let names: Vec<String> = statement.column_names().map(str::to_owned).collect();
        let mut rows = statement.query([]).unwrap();
        let mut stored = BTreeMap::new();
        while let Some(row) = rows.next().unwrap() {
            let texts = names.iter().filter_map(|name| {
                let text = row.get_ref(name.as_str()).unwrap().as_str().ok()?;
                Some((name.clone(), Value::from(text)))
            });
            let texts: Stored = texts.collect();
            stored.insert(texts[key].as_str().unwrap().to_owned(), texts);
        }
        assert!(!stored.is_empty(), "{table}");
        stored
    }
}

/// What the text of this column holds.
fn held(stored: &Stored, column: &str) -> Value {
    serde_json::from_str(stored[column].as_str().unwrap()).unwrap()
}

/// Whether each column that holds JSON was read whole. A column is called like the field, with `_json` after it.
fn assert_whole(stored: &Stored, read: &Value) {
    let mut columns = 0;
    for column in stored.keys().filter(|column| column.ends_with("_json")) {
        let mut words = column.trim_end_matches("_json").split('_');
        let mut field = words.next().unwrap().to_owned();
        for word in words {
            let (first, rest) = word.split_at(1);
            field.push_str(&first.to_uppercase());
            field.push_str(rest);
        }
        assert_eq!(read[&field], held(stored, column), "{column}");
        columns += 1;
    }
    assert!(columns > 0);
}

#[test]
fn every_kind_of_entry_in_the_history_of_a_task() {
    let store = Store::new();
    let stored = store.stored("work_thread_events", "event_id");
    let tasks: BTreeSet<&str> = stored.values().map(|row| row["thread_id"].as_str().unwrap()).collect();
    let read = events(&store.snapshot(), &tasks.into_iter().collect::<Vec<_>>()).unwrap();
    assert_eq!((read.events.len(), read.skipped), (stored.len(), 0));
    let written = |event: &ThreadEvent| {
        json!({
            "acknowledgedRemainders": event.acknowledged,
            "at": event.at,
            "eventId": event.id,
            "fromState": event.from.map(FollowState::text),
            "kind": event.kind.text(),
            "linkKey": event.link_key,
            "reason": event.reason,
            "threadId": event.thread_id,
            "toState": event.to.map(FollowState::text),
        })
    };
    for event in &read.events {
        assert_eq!(written(event), held(&stored[&event.id], "event_json"));
    }
    let kinds: BTreeSet<&str> = read.events.iter().map(|event| event.kind.text()).collect();
    assert_eq!(kinds, EventKind::ALL.iter().map(|kind| kind.text()).collect());
}

#[test]
fn the_answer_to_a_command_that_comes_again() {
    let mut store = Store::new();
    for (id, stored) in store.stored("work_thread_commands", "command_id") {
        let command = WorkThreadCommand::Rename {
            command_id: id,
            thread_id: "04d6f700-1169-4828-87b3-5a3d3e399e87".to_owned(),
            title: "Is not done again".to_owned(),
        };
        let now = Instant::parse("2026-12-05T10:10:00.000Z").unwrap();
        let answer = carry_out(&mut store.writer, "machine-corpus", &command, now).unwrap();
        let mut expected = held(&stored, "result_json");
        expected["applied"] = json!(false);
        assert_eq!(serde_json::to_value(answer).unwrap(), expected);
    }
}

#[test]
fn what_the_last_look_at_jira_left() {
    let mut store = Store::new();
    for (machine, stored) in store.stored("jira_sync_state", "machine_id") {
        let Left::Checkpoint(left) = checkpoint(&mut store.writer, &machine).unwrap() else {
            panic!("{stored:?}");
        };
        let keys = |keys: &[IssueKey]| json!(keys.iter().map(IssueKey::as_str).collect::<Vec<_>>());
        let read = json!({
            "checkedThrough": left.checked_through,
            "fullScanAt": left.full_check_at,
            "knownKeys": keys(&left.known),
            "pendingKeys": keys(&left.pending),
        });
        assert_eq!(read, held(&stored, "state_json"));
    }
}

#[test]
fn a_delegated_job_and_what_was_found_of_it() {
    let store = Store::new();
    let stored = store.stored("delegation_jobs", "job_id");
    let read = delegations::query_delegation_jobs(&store.snapshot(), &delegations::Query::default()).unwrap();
    assert_eq!((read.jobs.len(), read.skipped), (stored.len(), 0));
    for job in &read.jobs {
        assert_whole(&stored[job["jobId"].as_str().unwrap()], job);
    }
    let found = store.stored("delegation_evaluations", "evaluation_id");
    let ids: Vec<&str> = stored.keys().map(String::as_str).collect();
    let read = delegations::query_delegation_evaluations(&store.snapshot(), &ids).unwrap();
    assert_eq!((read.evaluations.len(), read.skipped), (found.len(), 0));
    for evaluation in &read.evaluations {
        assert_whole(&found[evaluation["evaluationId"].as_str().unwrap()], evaluation);
    }
}

#[test]
fn an_attempt_of_a_review() {
    let store = Store::new();
    let stored = store.stored("review_attempts", "attempt_id");
    let read = reviews::query_review_attempts(&store.snapshot(), &reviews::Query::default()).unwrap();
    assert_eq!((read.attempts.len(), read.skipped), (stored.len(), 0));
    for attempt in &read.attempts {
        assert_whole(&stored[attempt["attemptId"].as_str().unwrap()], attempt);
    }
}

#[test]
fn a_session_of_claude_desktop() {
    let store = Store::new();
    let stored = store.stored("claude_desktop_sessions", "desktop_session_id");
    let read = registry(&store.snapshot(), None, Selection::All, &TimeZone::UTC).unwrap();
    assert_eq!((read.sessions.len(), read.skipped), (stored.len(), 0));
    for session in &read.sessions {
        assert_whole(
            &stored[&session.desktop_session_id],
            &serde_json::to_value(session).unwrap(),
        );
    }
}

#[test]
fn what_codex_recorded_of_its_requests() {
    let store = Store::new();
    let stored = store.stored("codex_work_observations", "source_session_id");
    let ids: Vec<&str> = stored.keys().map(String::as_str).collect();
    let read = codex_work(&store.snapshot(), "machine-corpus", &ids).unwrap();
    assert_eq!((read.of_session.len(), read.skipped), (stored.len(), 0));
    for (id, (observation, _)) in &read.of_session {
        let observation = serde_json::to_value(observation).unwrap();
        assert_eq!(observation, held(&stored[id], "observation_json"));
    }
}
