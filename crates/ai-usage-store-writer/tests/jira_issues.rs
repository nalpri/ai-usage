//! What a run for the issues of Jira does with the store, beside the TypeScript application: which issues are named, which
//! of them it asks about, and what the looks at them do.
//!
//! `golden/jira-issues.jsonl` has a case for each rule, which `typescript/jira-issues.js` writes. The other test is run as
//! the one of `branches.rs` is.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;
#[path = "work_cases/mod.rs"]
mod work_cases;

use std::collections::{HashMap, HashSet};
use std::path::Path;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::{Comment, Issue, IssueKey, IssueLook, Status, StatusCategory};
use ai_usage_domain::jira_sync::{Changes, LastLooks, MAX_ASKED, Question, Scope};
use ai_usage_domain::text::CutText;
use ai_usage_domain::unseen::Unseen;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::jira_issues::{
    Left, branch_issues, checkpoint, desktop_issues, import_looks, last_looks, record_checkpoint, task_issues,
};
use ai_usage_store_writer::work::{end_waits_for_issues, note_assigned, waiting_for_issues};
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use work_cases::{agree, agree_at_random, failure_of};

const MACHINE: &str = "desk";
/// Between two runs of the source.
const CADENCE_MS: i64 = 120_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Facts {
    /// What the login has. Nothing when nobody could tell.
    assigned: Option<Vec<String>>,
    /// Whether that is all.
    complete: bool,
    changed: Vec<String>,
    /// The first question about changes that has no answer.
    fails_from: Option<usize>,
    /// What somebody else writes between the look at the waits and the end of them.
    meanwhile: Option<String>,
    /// The links that are read.
    most: usize,
    now: Timestamp,
    shows: HashMap<String, Shown>,
}

/// What a look shows instead of what it shows elsewhere.
#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Shown {
    comments: Option<Vec<Remark>>,
    handed_off: bool,
    outcome: Option<String>,
    outcome_message: Option<String>,
    parent_key: Option<String>,
    sprint: Option<String>,
    #[serde(deserialize_with = "present")]
    status: Option<Option<String>>,
    #[serde(deserialize_with = "present")]
    updated_at: Option<Option<Instant>>,
    url: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Remark {
    author_label: String,
    created_at: Instant,
    excerpt: String,
    id: String,
}

/// Tells a member that is null from one that is not there.
fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(given: D) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(given).map(Some)
}

fn key(text: &str) -> IssueKey {
    IssueKey::new(text).unwrap()
}

fn texts(keys: &[IssueKey]) -> Value {
    keys.iter().map(IssueKey::as_str).collect()
}

fn look_at(key: &IssueKey, facts: &Facts) -> IssueLook {
    let shown = facts.shows.get(key.as_str()).cloned().unwrap_or_default();
    let unseen = [
        Unseen::Disabled,
        Unseen::Invalid,
        Unseen::Network,
        Unseen::NotFound,
        Unseen::Timeout,
        Unseen::Unauthenticated,
    ];
    let unseen = unseen
        .into_iter()
        .find(|unseen| shown.outcome.as_deref() == Some(unseen.as_str()));
    let ada = Remark {
        author_label: "Ada".to_owned(),
        created_at: "2026-06-19T10:00:00.000Z".parse::<Timestamp>().unwrap().into(),
        excerpt: "Water it".to_owned(),
        id: "1".to_owned(),
    };
    let comment = |remark: Remark| Comment {
        author: CutText::new(&remark.author_label, 64),
        created_at: remark.created_at,
        excerpt: CutText::new(&remark.excerpt, 280),
        id: remark.id,
    };
    let issue = || Issue {
        address: shown.url.clone(),
        assignee: Some("Ada".to_owned()),
        comments: shown
            .comments
            .clone()
            .unwrap_or_else(|| vec![ada])
            .into_iter()
            .map(comment)
            .collect(),
        comment_count: Some(1),
        is_handed_off: shown.handed_off,
        parent: shown.parent_key.as_deref().map(key_of),
        sprint: shown.sprint.clone(),
        status: shown
            .status
            .clone()
            .unwrap_or_else(|| Some("To do".to_owned()))
            .map(|name| Status {
                name,
                category: StatusCategory::Todo,
            }),
        summary: Some("Plant beans".to_owned()),
        updated_at: shown
            .updated_at
            .unwrap_or_else(|| Some("2026-06-20T09:58:00.000Z".parse::<Timestamp>().unwrap().into())),
    };
    IssueLook {
        machine_id: MACHINE.to_owned(),
        key: key.clone(),
        looked_at: facts.now.into(),
        found: unseen.map_or_else(|| Ok(issue()), Err),
        message: shown.outcome_message.clone(),
    }
}

fn key_of(text: &str) -> IssueKey {
    key(text)
}

/// What a run does, one step after another.
fn follow_up(writer: &mut StoreWriter, path: &Path, facts: &Facts) -> Result<Value, StoreError> {
    let tasks = task_issues(writer, MACHINE, facts.most)?;
    let branches = branch_issues(writer, MACHINE, facts.most)?;
    let desktop = desktop_issues(writer, MACHINE, facts.now);
    let of_desktop = desktop.as_ref().map(|named| named.keys.clone()).unwrap_or_default();
    let assigned: Vec<IssueKey> = facts.assigned.iter().flatten().map(|text| key(text)).collect();
    let mut seen = HashSet::new();
    let all = tasks
        .keys
        .iter()
        .chain(&branches.keys)
        .chain(&of_desktop)
        .chain(&assigned);
    let named: Vec<IssueKey> = all.filter(|key| seen.insert(*key)).take(500).cloned().collect();

    let left = checkpoint(writer, MACHINE)?;
    let is_unreadable = left == Left::Unreadable;
    let previous = match left {
        Left::Checkpoint(checkpoint) => Some(checkpoint),
        Left::Nothing | Left::Unreadable => None,
    };
    let are_all = facts.assigned.is_some() && facts.complete && !tasks.is_truncated && !branches.is_truncated;
    let scope = Scope::new(previous, &named, are_all);
    let last = if scope.needs_last_looks() {
        last_looks(writer, MACHINE, &scope.followed)?
    } else {
        LastLooks::default()
    };
    let now = Instant::from(facts.now);
    let question = scope.question(now, CADENCE_MS);
    let mut changes = Changes::default();
    if let Question::ChangedSince(_) = question {
        for (at, asked) in scope.followed.chunks(MAX_ASKED).enumerate() {
            if facts.fails_from.is_some_and(|first| at >= first) {
                changes.are_incomplete = true;
                break;
            }
            let changed = facts.changed.iter().map(|text| key(text));
            changes.changed.extend(changed.filter(|key| asked.contains(key)));
        }
    }
    let is_too_much = scope.has_more;
    let plan = scope.plan(question, &changes, &last, now);
    record_checkpoint(writer, MACHINE, &plan)?;
    let asked = plan.next();
    let (waiting, has_more_waits) = waiting_for_issues(writer, MACHINE, &asked)?;
    if let Some(statement) = &facts.meanwhile {
        Connection::open(path).unwrap().execute_batch(statement).unwrap();
    }

    let looks: Vec<IssueLook> = asked.iter().map(|key| look_at(key, facts)).collect();
    import_looks(writer, &looks)?;
    let unproven = end_waits_for_issues(writer, MACHINE, &waiting, &looks, facts.now)?;
    let told = looks
        .iter()
        .filter(|look| matches!(look.found, Ok(_) | Err(Unseen::NotFound)));
    let told: HashSet<IssueKey> = told.map(|look| look.key.clone()).collect();
    record_checkpoint(writer, MACHINE, &plan.after(&told))?;
    if facts.assigned.is_some() {
        note_assigned(writer, MACHINE, &assigned, facts.complete, facts.now)?;
    }
    Ok(json!({
        "asked": texts(&asked),
        "branches": texts(&branches.keys),
        "desktop": texts(&of_desktop),
        "hasMoreBranches": branches.is_truncated,
        "hasMoreTasks": tasks.is_truncated,
        "hasMoreWaits": has_more_waits,
        "isDesktopUnread": desktop.is_err(),
        "isIncomplete": changes.are_incomplete,
        "isTooMuch": is_too_much,
        "isUnreadable": is_unreadable,
        "tasks": texts(&tasks.keys),
        "unproven": unproven,
    }))
}

fn act(writer: &mut StoreWriter, path: &Path, facts: &Facts) -> Value {
    follow_up(writer, path, facts).unwrap_or_else(|error| failure_of(&error))
}

#[test]
fn each_rule_is_that_of_the_typescript_store() {
    let cases = include_str!("golden/jira-issues.jsonl").lines();
    let met = agree(cases.map(str::to_owned), act);
    assert!(met["isUnreadable"] > 5 && met["unproven"] > 3, "{met:?}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    agree_at_random("jira-issues.js", act);
}
