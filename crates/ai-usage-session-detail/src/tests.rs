use std::collections::HashMap;
use std::fs;
use std::path::Path;

use ai_usage_contract::{bounds, session};
use ai_usage_domain::json_output::to_vec;
use ai_usage_platform::clock::Clock;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::{Value, json, to_value};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

use super::{Facts, Harness, LocalSession, SessionDetail, Unread, read};

/// What `tests/golden/rules.js` had TypeScript answer.
#[derive(Deserialize)]
struct Golden {
    details: HashMap<String, Value>,
    cases: Vec<Case>,
    rows: Vec<Row>,
    comparisons: Vec<Comparison>,
}

#[derive(Deserialize)]
struct Case {
    rule: String,
    of: String,
    edits: Vec<Value>,
    refusal: Option<String>,
}

#[derive(Deserialize)]
struct Row {
    name: String,
    row: Value,
    facts: Value,
}

#[derive(Deserialize)]
struct Comparison {
    name: String,
    row: String,
    history: Value,
    consistency: Value,
}

fn golden() -> Golden {
    serde_json::from_str(include_str!("../tests/golden/rules.json")).unwrap()
}

/// Applies an edit, as `rules.js` does.
fn edit(detail: &mut Value, change: &Value) {
    let (place, name) = change["path"].as_str().unwrap().rsplit_once('/').unwrap();
    let parent = detail.pointer_mut(place).unwrap();
    if change.get("remove").is_some() {
        parent.as_object_mut().unwrap().remove(name).unwrap();
        return;
    }
    let counted = |name: &str| -> Option<(usize, String)> { serde_json::from_value(change.get(name)?.clone()).ok() };
    let value = if let Some((count, item)) = counted("list") {
        let items = (0..count).map(|n| serde_json::from_str(&item.replace("{n}", &n.to_string())).unwrap());
        Value::Array(items.collect())
    } else if let Some((count, part)) = counted("text") {
        part.repeat(count).into()
    } else {
        change["set"].clone()
    };
    match parent {
        Value::Array(items) => items[name.parse::<usize>().unwrap()] = value,
        Value::Object(members) => drop(members.insert(name.to_owned(), value)),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => panic!("{place} has no members"),
    }
}

impl Golden {
    fn detail_of(&self, case: &Case) -> Value {
        let mut detail = self.details[&case.of].clone();
        for change in &case.edits {
            edit(&mut detail, change);
        }
        detail
    }
}

#[test]
fn a_detail_is_refused_where_typescript_refuses_it() {
    let golden = golden();
    let mut differing = Vec::new();
    for case in &golden.cases {
        let detail = golden.detail_of(case);
        let checked = SessionDetail::checked(detail.clone());
        if checked.is_some() != case.refusal.is_none() {
            differing.push(&case.rule);
        } else if let Some(checked) = checked {
            let written: Value = serde_json::from_slice(&to_vec(&checked).unwrap()).unwrap();
            assert!(written == detail, "{} comes out changed", case.rule);
        }
    }
    assert!(differing.is_empty(), "{differing:#?}");
}

/// The contract tells the clients the form of a detail: its members, and how large each may be. TypeScript refuses the
/// others for what one member says of another.
#[test]
fn the_contract_takes_the_details_that_have_their_form() {
    const OF_THE_FORM: [&str; 9] = [
        "bounded",
        "exceeds its item budget",
        "is invalid",
        "must be a boolean",
        "must be a non-negative finite number",
        "must be a non-negative safe integer",
        "must be an ISO timestamp",
        "must be an object",
        "unknown fields",
    ];
    // One that may be null is read as null where it is missing, and is always written.
    let has_each_member = |case: &&Case| case.edits.iter().all(|edit| edit.get("remove").is_none());
    let golden = golden();
    let mut differing = Vec::new();
    for case in golden.cases.iter().filter(has_each_member) {
        let refusal = case.refusal.as_deref().unwrap_or_default();
        let has_form = !OF_THE_FORM.iter().any(|words| refusal.contains(words));
        let told = serde_json::from_value::<session::SessionDetail>(golden.detail_of(case));
        if told.is_ok_and(|detail| bounds::check(&detail).is_ok()) != has_form {
            differing.push((&case.rule, refusal));
        }
    }
    assert!(differing.is_empty(), "{differing:#?}");
}

#[test]
fn a_row_of_the_report_gives_the_facts_of_typescript() {
    for Row { name, row, facts } in golden().rows {
        assert!(Facts::of_row(&row) == Facts::of_history(facts), "{name}");
    }
}

#[test]
fn a_comparison_names_the_fields_of_typescript() {
    let golden = golden();
    for comparison in golden.comparisons {
        let row = golden.rows.iter().find(|row| row.name == comparison.row).unwrap();
        let report = Facts::of_row(&row.row).unwrap();
        let consistency = report.compared_with(&Facts::of_history(comparison.history).unwrap());
        assert_eq!(
            to_value(consistency).unwrap(),
            comparison.consistency,
            "{} beside {}",
            comparison.name,
            comparison.row
        );
    }
}

/// The whole answers that `ai-usage-sources` keeps from TypeScript. Each tool was asked for its Session `session`.
fn kept_analyses() -> Vec<(String, Value)> {
    #[derive(Deserialize)]
    struct Kept {
        name: String,
        compact: bool,
        expected: Value,
    }
    let kept = include_str!("../../ai-usage-sources/tests/golden/session-analysis.json");
    let kept = serde_json::from_str::<Vec<Kept>>(kept).unwrap();
    let whole = kept.into_iter().filter(|kept| !kept.compact);
    let whole: Vec<_> = whole.map(|kept| (kept.name, kept.expected)).collect();
    assert!(whole.len() > 2);
    whole
}

#[test]
fn what_the_sources_read_keeps_the_rules() {
    for (name, analysis) in kept_analyses() {
        assert!(super::checked(analysis, "session").is_some(), "{name}");
    }
}

#[test]
fn what_names_another_session_is_refused() {
    for (name, analysis) in kept_analyses() {
        for asked in ["other", "Session", "sess", "session-2", " session", ""] {
            let told = super::checked(analysis.clone(), asked);
            assert!(told.is_none(), "{name}: asked for {asked:?}");
        }
    }
}

fn clock() -> Clock {
    Clock::frozen(Timestamp::from_second(1_790_000_000).unwrap())
}

/// A home where Codex kept one Session that asked `model` one thing.
fn home_with(model: &str) -> TempDir {
    let home = TempDir::new().unwrap();
    let directory = home.path().join(".codex/sessions");
    fs::create_dir_all(&directory).unwrap();
    let events = [
        ("session_meta", json!({"id": "session"})),
        ("event_msg", json!({"type": "task_started", "turn_id": "t"})),
        ("turn_context", json!({"model": model, "turn_id": "t"})),
        (
            "event_msg",
            json!({"type": "user_message", "message": "Run the checks"}),
        ),
        ("event_msg", json!({"type": "task_complete", "turn_id": "t"})),
    ];
    let lines = events.iter().enumerate().map(|(second, (kind, payload))| {
        let timestamp = format!("2026-07-18T10:00:0{second}.000Z");
        format!(
            "{}\n",
            json!({"timestamp": timestamp, "type": kind, "payload": payload})
        )
    });
    fs::write(directory.join("rollout-session.jsonl"), lines.collect::<String>()).unwrap();
    home
}

fn read_codex(home: &Path, id: &str) -> Result<Option<LocalSession>, Unread> {
    read(home, Harness::Codex, id, &clock(), &CancellationToken::new())
}

#[test]
fn a_history_gives_a_detail_and_what_a_report_can_be_compared_with() {
    let home = home_with("gpt-5.5");
    let session = read_codex(home.path(), "session").ok().flatten().unwrap();
    let detail = to_value(session.detail).unwrap();
    assert_eq!(detail["sourceSessionId"], "session");
    assert_eq!(detail["prompts"][0]["text"], "Run the checks");
    assert_eq!(detail["observedAt"], "2026-09-21T14:13:20.000Z");
    let consistency = to_value(session.facts.compared_with(&session.facts)).unwrap();
    assert!(consistency["checkedFields"].as_array().unwrap().len() > 2);
}

#[test]
fn a_session_that_the_tool_does_not_know_gives_nothing() {
    let home = home_with("gpt-5.5");
    assert!(matches!(read_codex(home.path(), "other"), Ok(None)));
    let other = TempDir::new().unwrap();
    for harness in [Harness::Claude, Harness::Codex, Harness::OpenCode] {
        let found = read(other.path(), harness, "session", &clock(), &CancellationToken::new());
        assert!(matches!(found, Ok(None)), "{harness:?}");
    }
}

/// TypeScript passes over such a file, so the Session is not there. Its history is not an unreadable one.
#[test]
fn a_file_that_is_called_after_one_session_and_tells_another_gives_nothing() {
    let home = home_with("gpt-5.5");
    let sessions = home.path().join(".codex/sessions");
    fs::rename(
        sessions.join("rollout-session.jsonl"),
        sessions.join("rollout-other-session.jsonl"),
    )
    .unwrap();
    assert!(matches!(read_codex(home.path(), "other-session"), Ok(None)));
    assert!(matches!(read_codex(home.path(), "session"), Ok(Some(_))));
}

#[test]
fn a_detail_that_no_page_would_take_is_an_unreadable_history() {
    let home = home_with(&"m".repeat(257));
    assert_eq!(read_codex(home.path(), "session").err(), Some(Unread::Unreadable));
}

#[test]
fn a_read_that_is_given_up_tells_nothing() {
    let home = home_with("gpt-5.5");
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    let given_up = read(home.path(), Harness::Codex, "session", &clock(), &cancellation);
    assert_eq!(given_up.err(), Some(Unread::Cancelled));
}
