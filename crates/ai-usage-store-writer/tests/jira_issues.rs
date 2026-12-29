//! What a run for the issues of Jira does with the store, beside the TypeScript application: which issues are named, which
//! of them it asks about, and what the looks at them do.
//!
//! `golden/jira-issues.jsonl` has a case for each rule, which `typescript/jira-issues.js` writes: what the source of that
//! application did and said. Here the steps of a run follow each other as those of this application's engine do, whose own
//! source is held against the same file. The other test is run as the one of `branches.rs` is.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

#[path = "older_stores/mod.rs"]
mod older_stores;
#[path = "work_cases/mod.rs"]
mod work_cases;

use std::collections::HashSet;
use std::path::Path;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::{Comment, Issue, IssueKey, IssueLook, Status, StatusCategory};
use ai_usage_domain::jira_sync::{Changes, LastLooks, MAX_ASKED, MAX_FOLLOWED, Question, Scope};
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
use work_cases::{agree, agree_at_random_on, failure_of};

const MACHINE: &str = "desk";
/// Between two runs of the source.
const CADENCE_MS: i64 = 120_000;
/// The links of tasks that a run reads, of each kind.
const MAX_LINKS: usize = 200;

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
    now: Timestamp,
    /// What there is to see of the issues that a run looks at, in their order.
    shows: Vec<Shown>,
}

/// An issue, and what a look at it shows instead of what it shows elsewhere.
#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Shown {
    key: String,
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

fn look_at(shown: &Shown, now: Timestamp) -> IssueLook {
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
        parent: shown.parent_key.clone(),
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
        key: key(&shown.key),
        looked_at: now.into(),
        found: unseen.map_or_else(|| Ok(issue()), Err),
        message: shown.outcome_message.clone(),
    }
}

/// What a run does, one step after another.
fn follow_up(writer: &mut StoreWriter, path: &Path, facts: &Facts) -> Result<Value, StoreError> {
    let desktop = desktop_issues(writer, MACHINE, facts.now);
    let of_desktop = desktop.as_ref().map(|named| named.keys.clone()).unwrap_or_default();
    let tasks = task_issues(writer, MACHINE, MAX_LINKS)?;
    let branches = branch_issues(writer, MACHINE, MAX_LINKS)?;
    let assigned: Vec<IssueKey> = facts.assigned.iter().flatten().map(|text| key(text)).collect();
    let named = [&tasks.keys, &branches.keys, &of_desktop, &assigned];
    let mut seen = HashSet::new();
    let named = named.into_iter().flatten().filter(|key| seen.insert(*key));
    let mut named: Vec<IssueKey> = named.cloned().collect();
    let is_found = facts.assigned.is_some();
    let has_more =
        (is_found && !facts.complete) || tasks.is_truncated || branches.is_truncated || named.len() > MAX_FOLLOWED;
    named.truncate(MAX_FOLLOWED);

    let left = checkpoint(writer, MACHINE)?;
    let is_unreadable = left == Left::Unreadable;
    let previous = match left {
        Left::Checkpoint(checkpoint) => Some(checkpoint),
        Left::Nothing | Left::Unreadable => None,
    };
    let scope = Scope::new(previous, &named, is_found && !has_more);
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
    let shown: Vec<IssueKey> = facts.shows.iter().map(|shown| key(&shown.key)).collect();
    assert_eq!(asked, shown);
    if let Some(statement) = &facts.meanwhile {
        Connection::open(path).unwrap().execute_batch(statement).unwrap();
    }

    let looks: Vec<IssueLook> = facts.shows.iter().map(|shown| look_at(shown, facts.now)).collect();
    import_looks(writer, &looks)?;
    let unproven = end_waits_for_issues(writer, MACHINE, &waiting, &looks, facts.now)?;
    let told = looks
        .iter()
        .filter(|look| matches!(look.found, Ok(_) | Err(Unseen::NotFound)));
    let told: HashSet<IssueKey> = told.map(|look| look.key.clone()).collect();
    record_checkpoint(writer, MACHINE, &plan.after(&told))?;
    if is_found {
        note_assigned(writer, MACHINE, &assigned, facts.complete, facts.now)?;
    }
    Ok(json!({
        "hasMore": has_more,
        "hasMoreWaits": has_more_waits,
        "isDesktopUnread": desktop.is_err(),
        "isIncomplete": changes.are_incomplete,
        "isTooMuch": is_too_much,
        "isUnreadable": is_unreadable,
        "unproven": unproven,
    }))
}

fn act(writer: &mut StoreWriter, path: &Path, facts: &Facts) -> Value {
    follow_up(writer, path, facts).unwrap_or_else(|error| failure_of(&error))
}

/// The same case with what the store has to do with the answers of the source.
fn of_the_store(case: &str) -> String {
    let mut case: Value = serde_json::from_str(case).unwrap();
    for step in case["steps"].as_array_mut().unwrap() {
        let answer = &step["answer"];
        let warning = |code: &str| {
            let mut warnings = answer["warnings"].as_array()?.iter();
            warnings.find(|warning| warning["code"] == code)
        };
        let is_told = |code| warning(code).is_some();
        let unproven = warning("jira-wait-unproven").map_or(0, |warning| {
            let words = warning["message"].as_str().unwrap().split(' ');
            words.filter_map(|word| word.parse::<u64>().ok()).sum()
        });
        step["answer"] = if answer["failure"].is_null() {
            json!({
                "hasMore": is_told("jira-issues-truncated"),
                "hasMoreWaits": is_told("work-thread-waits-truncated"),
                "isDesktopUnread": is_told("desktop-sessions-unread"),
                "isIncomplete": is_told("jira-changes-network"),
                "isTooMuch": is_told("jira-scope-truncated"),
                "isUnreadable": is_told("jira-checkpoint-reset"),
                "unproven": unproven,
            })
        } else {
            json!({ "failure": answer["failure"], "operation": answer["operation"] })
        };
    }
    case.to_string()
}

#[test]
fn each_rule_is_that_of_the_typescript_store() {
    let cases = include_str!("golden/jira-issues.jsonl").lines();
    let met = agree(cases.map(of_the_store), act);
    assert!(met["isUnreadable"] > 5 && met["unproven"] > 3, "{met:?}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn stores_hold_what_the_typescript_store_would_hold() {
    agree_at_random_on("jira-issues.js", |case| Some(of_the_store(&case)), act);
}
