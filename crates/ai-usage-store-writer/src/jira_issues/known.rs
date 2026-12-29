//! The issues that something on this machine names: a task in progress, the branch of a pull request that a task is about,
//! or a Session of Claude Desktop. And what the last look at each of them came to.

use std::cmp::Reverse;

use ai_usage_domain::desktop_session::MAX_ID;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::{IssueKey, MAX_COMMENTS, MAX_EXCERPT, MAX_PERSON, MAX_SHORT};
use ai_usage_domain::jira_sync::LastLooks;
use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::PullRequestLink;
use ai_usage_domain::work_link::jira_issues_in;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreError;
use ai_usage_store::work::threads::{OpenLinks, open_link_keys};
use jiff::Timestamp;
use rusqlite::OptionalExtension as _;
use serde_json::Value;

use crate::StoreWriter;
use crate::checkouts::known::LATELY;
use crate::desktop_sessions::rule::{MAYBE_DETAIL, MAYBE_INSTANT, MAYBE_SHORT, Rule, keeps, value_of};
use crate::desktop_sessions::stored::sessions_since;
use crate::pull_requests::last_head;

const READ_TASKS: &str = "queryActiveWorkThreadLinks";
const READ_DESKTOP: &str = "queryClaudeDesktopSessions";
const READ_LAST: &str = "queryLatestJiraIssueObservations";

/// Issues that something names, each one once.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Named {
    pub keys: Vec<IssueKey>,
    /// Whether there may be more.
    pub is_truncated: bool,
}

impl Named {
    fn add(&mut self, key: IssueKey) {
        if !self.keys.contains(&key) {
            self.keys.push(key);
        }
    }

    /// Those that a branch names.
    fn add_branch(&mut self, branch: &str) {
        for key in jira_issues_in(branch).into_iter().filter_map(IssueKey::new) {
            self.add(key);
        }
    }
}

/// Those that the tasks in progress are linked to, the latest link first and at most this many. Only the site that `acli`
/// is signed in to can be asked.
pub fn task_issues(writer: &mut StoreWriter, machine_id: &str, most: usize) -> Result<Named, StoreError> {
    writer.transaction(READ_TASKS, |store| {
        let (links, is_truncated) = open_link_keys(store, machine_id, OpenLinks::JiraIssues, most)?;
        Ok(Named {
            keys: links.iter().filter_map(|link| IssueKey::of_link(link)).collect(),
            is_truncated,
        })
    })
}

/// Those that the branches of the pull requests name which the tasks in progress are linked to: of the latest links at most
/// this many, and first those of the pull request that was looked at last. The page of Work shows them with the task. One
/// that is merged counts too, since its issue is often the last step that is open.
pub fn branch_issues(writer: &mut StoreWriter, machine_id: &str, most: usize) -> Result<Named, StoreError> {
    writer.transaction(READ_TASKS, |store| {
        let (links, is_truncated) = open_link_keys(store, machine_id, OpenLinks::PullRequests, most)?;
        let zone = time_zone::of_host();
        let mut heads = Vec::new();
        for link in links.iter().filter_map(|link| PullRequestLink::of_key(link)) {
            if let Some((looked_at, head)) = last_head(store, machine_id, &link, &zone)? {
                heads.push((Reverse(looked_at), link.host, link.repository, link.number, head));
            }
        }
        heads.sort();
        let mut named = Named {
            is_truncated,
            ..Named::default()
        };
        for head in heads.iter().filter_map(|(.., head)| head.as_deref()) {
            named.add_branch(head);
        }
        Ok(named)
    })
}

/// Those that the branches name which Claude Desktop has of the Sessions that did something in the last two weeks.
pub fn desktop_issues(writer: &mut StoreWriter, machine_id: &str, now: Timestamp) -> Result<Named, StoreError> {
    let since = Instant::from(now.checked_sub(LATELY).unwrap_or(Timestamp::MIN));
    writer.transaction(READ_DESKTOP, |store| {
        let (sessions, are_all) = sessions_since(store, machine_id, since)?;
        let mut named = Named {
            is_truncated: !are_all,
            ..Named::default()
        };
        for branch in sessions.iter().flat_map(|session| &session.branches) {
            named.add_branch(branch);
        }
        Ok(named)
    })
}

/// A look as it is stored. A row that breaks a rule tells nothing, as with every reader of it.
const LOOK: &[(&str, Rule)] = &[
    ("assignee_label", Rule::Maybe(&Rule::Person(MAX_PERSON))),
    ("comment_count", Rule::Maybe(&Rule::Count)),
    ("machine_id", Rule::Named(MAX_ID)),
    ("observed_at", Rule::Instant),
    (
        "outcome",
        Rule::Word(&[
            "observed",
            "disabled",
            "invalid",
            "network",
            "not-found",
            "timeout",
            "unauthenticated",
        ]),
    ),
    ("outcome_message", MAYBE_DETAIL),
    ("parent_key", Rule::Maybe(&Rule::IssueKey)),
    ("sprint", MAYBE_SHORT),
    ("status", MAYBE_SHORT),
    (
        "status_category",
        Rule::Maybe(&Rule::Word(&["done", "in-progress", "todo", "unknown"])),
    ),
    ("summary", Rule::Maybe(&Rule::Text(MAX_SHORT))),
    ("updated_at", MAYBE_INSTANT),
];
const COMMENTS: Rule = Rule::List(
    &Rule::Members(&[
        ("authorLabel", Rule::Person(MAX_PERSON)),
        ("createdAt", Rule::Instant),
        ("excerpt", Rule::Text(MAX_EXCERPT)),
        ("id", Rule::Named(MAX_ID)),
    ]),
    MAX_COMMENTS,
);

/// What the last look at each of these came to. One that nobody looked at is not among them.
pub fn last_looks(writer: &mut StoreWriter, machine_id: &str, keys: &[IssueKey]) -> Result<LastLooks, StoreError> {
    writer.transaction(READ_LAST, |store| {
        let zone = time_zone::of_host();
        let mut statement = store.prepare(
            "SELECT * FROM jira_issue_observations WHERE machine_id = ? AND issue_key = ?
             ORDER BY observed_at DESC, id DESC LIMIT 1",
        )?;
        let mut last = LastLooks::default();
        for key in keys {
            let outcome = statement.query_row([machine_id, key.as_str()], |row| {
                let comments = value_of(row.get_ref("comments_json")?);
                let comments = comments
                    .as_str()
                    .and_then(|text| json_input::from_str::<Value>(text).ok());
                let is_sound =
                    comments.is_some_and(|comments| COMMENTS.accepts(&comments, &zone)) && keeps(row, LOOK, &zone)?;
                is_sound.then(|| row.get::<_, String>("outcome")).transpose()
            });
            match outcome.optional()?.flatten().as_deref() {
                Some("observed" | "not-found") => last.told.insert(key.clone()),
                Some(_) => last.failed.insert(key.clone()),
                None => false,
            };
        }
        Ok(last)
    })
}
