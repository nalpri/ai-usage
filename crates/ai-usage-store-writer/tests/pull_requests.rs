//! Looks at pull requests, and the ones that a store names: the same as `golden/make-pull-request-stores.js` had from the
//! TypeScript application.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::{
    Checks, History, Milestone, MilestoneKind, PullRequest, PullRequestLink, PullRequestLook, Role, State, Unseen,
};
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::pull_requests::{
    Declared, Linked, desktop_links, import_looks, reported_links, task_links, without_merged,
};
use jiff::Timestamp;
use rusqlite::Connection;
use rusqlite::types::{Value as Stored, ValueRef};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tempfile::TempDir;

const MACHINE: &str = "desk";
const NOW: &str = "2026-07-15T10:00:00Z";

#[derive(Deserialize)]
struct Store {
    steps: Vec<Step>,
    /// Rows of the tables that name pull requests.
    named: BTreeMap<String, Vec<Map<String, Value>>>,
    /// Breaks one of them.
    spoiler: Option<String>,
    limit: usize,
    asked: Value,
}

#[derive(Deserialize)]
struct Step {
    observations: Vec<Observation>,
    /// All rows after the import, or only their ids.
    rows: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Observation {
    account_label: Option<String>,
    base_ref: Option<String>,
    checks_rollup: Option<String>,
    closed_at: Option<Instant>,
    created_at: Option<Instant>,
    cross_repository: Option<bool>,
    discovery_role: Option<String>,
    draft: Option<bool>,
    head_ref: Option<String>,
    history: Option<Milestones>,
    host: String,
    machine_id: String,
    mergeable: Option<String>,
    merged_at: Option<Instant>,
    merge_state_status: Option<String>,
    number: u64,
    observed_at: Instant,
    outcome: String,
    outcome_message: Option<String>,
    repository: String,
    review_decision: Option<String>,
    state: Option<String>,
    title: Option<String>,
    unresolved_review_threads: Option<u64>,
    updated_at: Option<Instant>,
    url: Option<String>,
}

#[derive(Deserialize)]
struct Milestones {
    complete: bool,
    items: Vec<Event>,
}

#[derive(Deserialize)]
struct Event {
    actor: Option<String>,
    at: Instant,
    kind: String,
}

fn one_of<T: Copy>(name: &str, all: &[(&str, T)]) -> T {
    let found = all.iter().find(|(known, _)| *known == name);
    found.unwrap_or_else(|| unreachable!("{name}")).1
}

impl From<Milestones> for History {
    fn from(given: Milestones) -> Self {
        let kinds = [("approved", MilestoneKind::Approved), ("closed", MilestoneKind::Closed)];
        let item = |event: Event| Milestone {
            actor: event.actor,
            at: event.at,
            kind: one_of(&event.kind, &kinds),
        };
        Self {
            is_complete: given.complete,
            items: given.items.into_iter().map(item).collect(),
        }
    }
}

impl From<Observation> for PullRequestLook {
    fn from(given: Observation) -> Self {
        let roles = [Role::Author, Role::Reviewer, Role::TeamReviewer].map(|role| (role.as_str(), role));
        let states = [State::Open, State::Merged, State::Closed].map(|state| (state.as_str(), state));
        let checks = [Checks::Success, Checks::Failure, Checks::Pending, Checks::Unknown];
        let unseen = [
            Unseen::Disabled,
            Unseen::Invalid,
            Unseen::Network,
            Unseen::NotFound,
            Unseen::Timeout,
            Unseen::Unauthenticated,
        ];
        let found = if given.outcome == "observed" {
            Ok(PullRequest {
                address: given.url.unwrap(),
                title: given.title.unwrap(),
                state: one_of(&given.state.unwrap(), &states),
                is_draft: given.draft.unwrap(),
                head: given.head_ref.unwrap(),
                base: given.base_ref.unwrap(),
                is_from_fork: given.cross_repository,
                created_at: given.created_at,
                updated_at: given.updated_at.unwrap(),
                merged_at: given.merged_at,
                closed_at: given.closed_at,
                checks: one_of(
                    &given.checks_rollup.unwrap(),
                    &checks.map(|checks| (checks.as_str(), checks)),
                ),
                review_decision: given.review_decision,
                mergeable: given.mergeable,
                merge_state: given.merge_state_status,
                unresolved_threads: given.unresolved_review_threads,
                history: given.history.map(Into::into),
            })
        } else {
            Err(one_of(&given.outcome, &unseen.map(|unseen| (unseen.as_str(), unseen))))
        };
        Self {
            machine_id: given.machine_id,
            link: PullRequestLink::new(&given.host, &given.repository, given.number).unwrap(),
            role: given.discovery_role.map(|role| one_of(&role, &roles)),
            login: given.account_label,
            looked_at: given.observed_at,
            found,
            message: given.outcome_message,
        }
    }
}

/// All columns of the rows, or only their ids.
fn rows_of(store: &Connection, are_whole: bool) -> Vec<Value> {
    let mut statement = store
        .prepare("SELECT * FROM pull_request_observations ORDER BY id")
        .unwrap();
    let columns = statement.column_count();
    let value = |value: ValueRef<'_>| match value {
        ValueRef::Integer(number) => json!(number),
        ValueRef::Null => Value::Null,
        text @ (ValueRef::Real(_) | ValueRef::Text(_) | ValueRef::Blob(_)) => json!(text.as_str().unwrap()),
    };
    let row = |row: &rusqlite::Row<'_>| {
        if !are_whole {
            return Ok(value(row.get_ref(0)?));
        }
        (0..columns).map(|column| Ok(value(row.get_ref(column)?))).collect()
    };
    let rows = statement.query_map([], row).unwrap();
    rows.collect::<Result<_, _>>().unwrap()
}

/// The columns that are not named are empty, or 0.
fn insert(store: &Connection, table: &str, row: &Map<String, Value>) {
    let query = format!("SELECT name, type, \"notnull\" FROM pragma_table_info('{table}')");
    let mut statement = store.prepare(&query).unwrap();
    let value = |column: &rusqlite::Row<'_>| {
        let (name, kind, is_needed): (String, String, bool) = (column.get(0)?, column.get(1)?, column.get(2)?);
        let nothing = match (is_needed, &*kind) {
            (false, _) => Stored::Null,
            (true, "TEXT") => Stored::Text(String::new()),
            (true, _) => Stored::Integer(0),
        };
        Ok(match row.get(&name) {
            Some(Value::String(text)) => Stored::Text(text.clone()),
            Some(Value::Number(number)) => Stored::Integer(number.as_i64().unwrap()),
            _ => nothing,
        })
    };
    let values: Vec<Stored> = statement.query_map([], value).unwrap().map(Result::unwrap).collect();
    let marks = vec!["?"; values.len()].join(", ");
    let insert = format!("INSERT INTO {table} VALUES ({marks})");
    store.execute(&insert, rusqlite::params_from_iter(values)).unwrap();
}

fn told(links: &[PullRequestLink]) -> Value {
    links
        .iter()
        .map(|link| json!([link.host, link.repository, link.number]))
        .collect()
}

/// `null` for what cannot be read.
fn asked_of(writer: &mut StoreWriter, limit: usize) -> Value {
    let now: Timestamp = NOW.parse().unwrap();
    let with = |linked: &Linked, links: Value| {
        let declared = |one: &Declared| json!([one.pull_request, one.session, one.is_recorded]);
        let declared: Value = linked.declared.iter().map(declared).collect();
        json!({ "declared": declared, "links": links, "truncated": linked.is_truncated })
    };
    let tasks = task_links(writer, MACHINE, limit).ok().map(|linked| {
        let keys = linked.links.iter().map(|link| link.key().to_lowercase()).collect();
        with(&linked, keys)
    });
    let desktop = desktop_links(writer, MACHINE, now).ok();
    let desktop = desktop.and_then(|linked| {
        let links = without_merged(writer, MACHINE, linked.links.clone()).ok()?;
        Some(with(&linked, told(&links)))
    });
    let reported = reported_links(writer, MACHINE, now)
        .ok()
        .map(|linked| with(&linked, told(&linked.links)));
    json!({ "desktop": desktop, "reported": reported, "tasks": tasks })
}

fn compare(stores: &str) {
    let stores: Vec<Store> = serde_json::from_str(stores).unwrap();
    for (index, store) in stores.into_iter().enumerate() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("usage-store.sqlite");
        let mut writer = StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap();
        let database = Connection::open(path).unwrap();
        let generation = || {
            let query = "SELECT value FROM usage_store_metadata WHERE key = 'generation'";
            database.query_row(query, [], |row| row.get::<_, i64>(0)).unwrap()
        };
        let before = generation();
        for (step, Step { observations, rows }) in store.steps.into_iter().enumerate() {
            let looks: Vec<PullRequestLook> = observations.into_iter().map(Into::into).collect();
            import_looks(&mut writer, &looks).unwrap();
            let are_whole = rows.first().is_some_and(Value::is_array);
            assert_eq!(rows_of(&database, are_whole), rows, "store {index}, import {step}");
        }
        // No report is made again for a look.
        assert_eq!(generation(), before);
        for table in [
            "work_threads",
            "work_thread_links",
            "work_thread_combinations",
            "served_report_revisions",
            "served_report_support",
            "served_report_local_context",
            "served_report_current",
            "served_report_rows",
            "claude_desktop_sessions",
        ] {
            for row in &store.named[table] {
                insert(&database, table, row);
            }
        }
        if let Some(spoiler) = &store.spoiler {
            database.execute(spoiler, []).unwrap();
        }
        assert_eq!(
            asked_of(&mut writer, store.limit),
            store.asked,
            "store {index}, {:?}",
            store.spoiler
        );
    }
}

#[test]
fn looks_and_links_are_those_of_the_typescript_store() {
    compare(include_str!("golden/pull-request-stores.json"));
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_looks_and_links_are_those_of_the_typescript_store() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
    let stores = std::env::var("STORES").unwrap_or_else(|_| "20".to_owned());
    eprintln!("SEED={seed}");
    let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-pull-request-stores.js");
    let home = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(generator)
        .args([&seed, &stores])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
    compare(std::str::from_utf8(&made.stdout).unwrap());
}
