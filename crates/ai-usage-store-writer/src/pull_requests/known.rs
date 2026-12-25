//! The pull requests that something on this machine names: a task in progress, a Session of Claude Desktop, or one of the
//! report.

use std::collections::HashSet;

use ai_usage_domain::desktop_session::{MAX_ID, MAX_SHORT};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::{MAX_MILESTONES, PullRequestLink, State};
use ai_usage_domain::work_link::{PullRequestKey, SessionKey};
use ai_usage_platform::time_zone;
use ai_usage_store::work::threads::{OpenLinks, open_link_keys};
use ai_usage_store::{StoreError, StoreFailure};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde::Deserialize;
use serde_json::Value;

use crate::StoreWriter;
use crate::checkouts::known::{LATELY, report_in_use};
use crate::desktop_sessions::rule::{
    MAYBE_DETAIL, MAYBE_INSTANT, MAYBE_PATH, MAYBE_SHORT, MAYBE_UTC, Rule, keeps, value_of,
};
use crate::desktop_sessions::stored::{ListedPullRequest, sessions_since};

const READ_TASKS: &str = "queryActiveWorkThreadLinks";
const READ_DESKTOP: &str = "queryClaudeDesktopSessions";
const READ_MERGED: &str = "queryLatestPullRequestObservations";
const READ_REPORTED: &str = "queryServedSessionPullRequestLinks";
/// The pull requests that are taken from the report, and the Sessions that say one is theirs.
const MAX_REPORTED: usize = 200;
const MAX_DECLARED: usize = 500;

/// Pull requests that something names, each one once, the ones named last first.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Linked {
    pub links: Vec<PullRequestLink>,
    /// The Sessions that say which of them are theirs. No task says so.
    pub declared: Vec<Declared>,
    /// Whether there are more, or a Session that cannot be named.
    pub is_truncated: bool,
}

/// A Session that says that a pull request is its own. Both have the names that the links of a task have.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Declared {
    pub pull_request: String,
    pub session: String,
    /// Whether Claude Code recorded it when the pull request was made.
    pub is_recorded: bool,
}

impl Declared {
    /// `None` when the Session has no name that a link can have.
    fn new(link: &PullRequestLink, [machine_id, harness, session_id]: [&str; 3]) -> Option<Self> {
        let session = format!("session:{machine_id}/{harness}/{session_id}");
        let pull_request = link.key();
        let is_named = SessionKey::parse(&session).is_some() && PullRequestKey::parse(&pull_request).is_some();
        is_named.then_some(Self {
            pull_request,
            session,
            is_recorded: false,
        })
    }

    fn is_same(&self, other: &Self) -> bool {
        (&self.pull_request, &self.session) == (&other.pull_request, &other.session)
    }
}

/// Those that the tasks in progress are linked to, and at most this many. One that the last look found merged is left out
/// with everything that happened to it, unless a task still waits for its review.
pub fn task_links(writer: &mut StoreWriter, machine_id: &str, most: usize) -> Result<Linked, StoreError> {
    writer.transaction(READ_TASKS, |store| {
        let (keys, is_truncated) = open_link_keys(store, machine_id, OpenLinks::PullRequestsToRead, most)?;
        Ok(Linked {
            links: keys.iter().filter_map(|key| PullRequestLink::of_key(key)).collect(),
            is_truncated,
            ..Linked::default()
        })
    })
}

/// Those that Claude Desktop lists for the Sessions that did something in the last two weeks. It may list what names no
/// pull request, which counts among these all the same.
pub fn desktop_links(writer: &mut StoreWriter, machine_id: &str, now: Timestamp) -> Result<Linked, StoreError> {
    let since = Instant::from(now.checked_sub(LATELY).unwrap_or(Timestamp::MIN));
    writer.transaction(READ_DESKTOP, |store| {
        let (sessions, are_all) = sessions_since(store, machine_id, since)?;
        let mut linked = Linked {
            is_truncated: !are_all,
            ..Linked::default()
        };
        for session in sessions {
            let session_id = session.session_ids.first().map(String::as_str).unwrap_or_default();
            for ListedPullRequest { link, is_own } in session.pull_requests {
                if is_own {
                    match Declared::new(&link, [&session.machine_id, "claude", session_id]) {
                        Some(declared) if linked.declared.iter().any(|known| known.is_same(&declared)) => {}
                        Some(declared) => linked.declared.push(declared),
                        None => linked.is_truncated = true,
                    }
                }
                if !linked.links.contains(&link) {
                    linked.links.push(link);
                }
            }
        }
        Ok(linked)
    })
}

/// What Claude Desktop and the report say, each one once. The report tells of the same one what was recorded.
pub fn declared_in_both(desktop: Vec<Declared>, reported: Vec<Declared>) -> Vec<Declared> {
    let mut declared = desktop;
    for reported in reported {
        match declared.iter_mut().find(|known| known.is_same(&reported)) {
            Some(known) => *known = reported,
            None => declared.push(reported),
        }
    }
    declared
}

/// Without those that the last look found merged with everything that happened to them: nothing changes there any more.
pub fn without_merged(
    writer: &mut StoreWriter,
    machine_id: &str,
    mut links: Vec<PullRequestLink>,
) -> Result<Vec<PullRequestLink>, StoreError> {
    writer.transaction(READ_MERGED, |store| {
        let zone = time_zone::of_host();
        let mut merged = HashSet::new();
        for link in &links {
            if stored_look(store, machine_id, link, false, &zone)?.is_some_and(|last| last.is_over) {
                merged.insert(link.identity());
            }
        }
        links.retain(|link| !merged.contains(&link.identity()));
        Ok(links)
    })
}

/// Those that Sessions of the report recorded, which were read on this machine and are from the last two weeks. There are
/// none without a report.
pub fn reported_links(writer: &mut StoreWriter, machine_id: &str, now: Timestamp) -> Result<Linked, StoreError> {
    let since = now.checked_sub(LATELY).unwrap_or(Timestamp::MIN);
    writer.transaction(READ_REPORTED, |store| reported(store, machine_id, since))
}

/// What is needed of the row of a Session.
#[derive(Deserialize)]
struct SessionRow {
    source: Option<RowSource>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RowSource {
    harness_key: String,
    source_session_id: Option<String>,
    vcs: Option<RowVcs>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RowVcs {
    #[serde(default)]
    pull_requests: Vec<RowPullRequest>,
}

#[derive(Deserialize)]
struct RowPullRequest {
    provenance: Option<String>,
    url: String,
}

impl Linked {
    /// One without a name is missing. What Claude Code recorded counts more than what was said again.
    fn add_declared(&mut self, declared: Option<Declared>) {
        let Some(declared) = declared else {
            self.is_truncated = true;
            return;
        };
        if let Some(known) = self.declared.iter_mut().find(|known| known.is_same(&declared)) {
            known.is_recorded |= declared.is_recorded;
        } else if self.declared.len() < MAX_DECLARED {
            self.declared.push(declared);
        } else {
            self.is_truncated = true;
        }
    }
}

fn reported(store: &Connection, machine_id: &str, since: Timestamp) -> Result<Linked, StoreFailure> {
    let mut linked = Linked::default();
    let Some(revision) = report_in_use(store)? else {
        return Ok(linked);
    };
    let mut statement = store.prepare(
        "SELECT source_row_json FROM served_report_rows
         WHERE revision = ? AND source_authority = 'local-observed' AND machine_id = ? AND sort_date >= ?
         ORDER BY sort_date DESC, ordinal",
    )?;
    let mut rows = statement.query(params![revision, machine_id, since.as_millisecond()])?;
    while let Some(row) = rows.next()? {
        let row: SessionRow = json_input::from_str(&row.get::<_, String>(0)?)
            .map_err(|_| StoreFailure::corrupt("served_report_rows.source_row_json is invalid"))?;
        let Some(source) = row.source else {
            continue;
        };
        let harness = &source.harness_key;
        for recorded in source.vcs.map(|vcs| vcs.pull_requests).unwrap_or_default() {
            let Some(link) = PullRequestLink::of_address(&recorded.url) else {
                continue;
            };
            let session_id = source.source_session_id.as_deref();
            let declared = session_id.and_then(|id| Declared::new(&link, [machine_id, harness, id]));
            linked.add_declared(declared.map(|declared| Declared {
                is_recorded: harness == "claude" && recorded.provenance.as_deref() == Some("session-pr-link"),
                ..declared
            }));
            if linked.links.contains(&link) {
                continue;
            }
            if linked.links.len() < MAX_REPORTED {
                linked.links.push(link);
            } else {
                linked.is_truncated = true;
            }
        }
    }
    Ok(linked)
}

/// A look as it is stored. A row that breaks a rule tells nothing, as with every reader of it.
const LOOK: &[(&str, Rule)] = &[
    ("account_label", MAYBE_SHORT),
    ("base_ref", MAYBE_SHORT),
    (
        "checks_rollup",
        Rule::Maybe(&Rule::Word(&["success", "failure", "pending", "unknown"])),
    ),
    ("closed_at", MAYBE_UTC),
    ("created_at", MAYBE_UTC),
    (
        "discovery_role",
        Rule::Maybe(&Rule::Word(&["author", "review-requested", "team-review-requested"])),
    ),
    ("draft", Rule::Maybe(&Rule::Bit)),
    ("head_ref", MAYBE_SHORT),
    ("host", Rule::Named(MAX_SHORT)),
    ("machine_id", Rule::Named(MAX_ID)),
    ("merge_state_status", MAYBE_SHORT),
    (
        "mergeable",
        Rule::Maybe(&Rule::Word(&["MERGEABLE", "CONFLICTING", "UNKNOWN"])),
    ),
    ("merged_at", MAYBE_INSTANT),
    ("number", Rule::Positive),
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
    ("repository", Rule::Named(MAX_SHORT)),
    ("review_decision", MAYBE_SHORT),
    ("state", Rule::Maybe(&Rule::Word(&["OPEN", "CLOSED", "MERGED"]))),
    ("title", MAYBE_SHORT),
    ("unresolved_review_threads", Rule::Maybe(&Rule::Count)),
    ("updated_at", MAYBE_INSTANT),
    ("url", MAYBE_PATH),
];
const HISTORY: Rule = Rule::Members(&[
    ("complete", Rule::Flag),
    (
        "items",
        Rule::List(
            &Rule::Members(&[
                ("actor", MAYBE_SHORT),
                ("at", Rule::Utc),
                (
                    "kind",
                    Rule::Word(&[
                        "approved",
                        "changes-requested",
                        "closed",
                        "converted-to-draft",
                        "ready-for-review",
                        "reopened",
                    ]),
                ),
            ]),
            MAX_MILESTONES,
        ),
    ),
]);

/// What the store has of a look.
struct StoredLook {
    looked_at: String,
    /// Whether it told something.
    is_observed: bool,
    /// Whether it was merged, and everything that happened to it is known: nothing changes there any more.
    is_over: bool,
    head: Option<String>,
}

/// The last look at one, or the last one that told something. `None` also for a row that breaks a rule.
fn stored_look(
    store: &Connection,
    machine_id: &str,
    link: &PullRequestLink,
    has_told: bool,
    zone: &TimeZone,
) -> Result<Option<StoredLook>, rusqlite::Error> {
    let look = |row: &Row<'_>| {
        let history = value_of(row.get_ref("history")?);
        let is_history = |text: &str| {
            let history = json_input::from_str::<Value>(text).ok();
            history.is_some_and(|history| HISTORY.accepts(&history, zone))
        };
        if !(history.is_null() || history.as_str().is_some_and(is_history)) || !keeps(row, LOOK, zone)? {
            return Ok(None);
        }
        let state: Option<String> = row.get("state")?;
        let is_observed = row.get::<_, String>("outcome")? == "observed";
        Ok(Some(StoredLook {
            looked_at: row.get("observed_at")?,
            is_observed,
            is_over: is_observed && state.as_deref() == Some(State::Merged.as_str()) && !history.is_null(),
            head: row.get("head_ref")?,
        }))
    };
    store
        .prepare_cached(
            "SELECT * FROM pull_request_observations
             WHERE machine_id = ? AND host = ? AND repository = ? AND number = ? AND (NOT ? OR outcome = 'observed')
             ORDER BY observed_at DESC, id DESC LIMIT 1",
        )?
        .query_row(
            params![machine_id, link.host, link.repository, link.number, has_told],
            look,
        )
        .optional()
        .map(Option::flatten)
}

/// When somebody looked at it last, as the store writes it, and the branch that the last look which told something found it
/// to come from.
pub(crate) fn last_head(
    store: &Connection,
    machine_id: &str,
    link: &PullRequestLink,
    zone: &TimeZone,
) -> Result<Option<(String, Option<String>)>, rusqlite::Error> {
    let Some(last) = stored_look(store, machine_id, link, false, zone)? else {
        return Ok(None);
    };
    let head = if last.is_observed {
        last.head
    } else {
        stored_look(store, machine_id, link, true, zone)?.and_then(|told| told.head)
    };
    Ok(Some((last.looked_at, head)))
}
