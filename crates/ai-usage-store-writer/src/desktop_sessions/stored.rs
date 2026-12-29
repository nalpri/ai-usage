//! What the store has of a Session of Claude Desktop.
//!
//! A row is judged whole, as every reader judges it. Nothing of one that breaks a rule is used, so no title and no
//! directory comes from what another page refuses. The rules are those of `parseClaudeDesktopSessionObservation` of
//! `packages/report-core`.

use ai_usage_domain::desktop_session::{
    Format, MAX_DETAIL, MAX_ID, MAX_LIST, MAX_NOTES, MAX_PATH, MAX_REPORT, MAX_SHORT, TitleSource, TurnStatus,
};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::pull_request::PullRequestLink;
use ai_usage_domain::usage_row::exact_count;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row, params};
use serde_json::Value;

use super::rule::{
    MAYBE_DETAIL, MAYBE_ID, MAYBE_INSTANT, MAYBE_PATH, MAYBE_REPORT, MAYBE_SHORT, Rule, keeps, value_of,
};

/// The Sessions that are read.
const MOST_NAMED: u32 = 500;

const COLUMNS: &[(&str, Rule)] = &[
    ("account_directory", Rule::Named(MAX_ID)),
    ("archived", Rule::Bit),
    ("branch", MAYBE_SHORT),
    ("cli_session_id", Rule::Named(MAX_ID)),
    ("completed_turns", Rule::Maybe(&Rule::Count)),
    ("created_at", Rule::Instant),
    ("cwd", Rule::Named(MAX_PATH)),
    ("desktop_session_id", Rule::Named(MAX_ID)),
    ("effort", MAYBE_SHORT),
    ("file_modified_at", Rule::Instant),
    ("file_path", Rule::Named(MAX_PATH)),
    ("format", Rule::Word(&Format::ALL)),
    ("last_activity_at", Rule::Instant),
    ("last_turn_report", MAYBE_REPORT),
    ("latest_user_frame_at", MAYBE_INSTANT),
    ("machine_id", Rule::Named(MAX_ID)),
    ("model", MAYBE_SHORT),
    ("observed_at", Rule::Instant),
    ("organization_directory", Rule::Named(MAX_ID)),
    ("origin_cwd", MAYBE_PATH),
    ("source_branch", MAYBE_SHORT),
    ("title", Rule::Text(MAX_SHORT)),
    ("title_source", Rule::Word(&TitleSource::ALL)),
    ("unsupported_reason", MAYBE_DETAIL),
    ("worktree_path", MAYBE_PATH),
    ("wrap_up_description", MAYBE_REPORT),
];

/// What the last turn said of itself. There is none without a `status_category`.
const LAST_TURN: &[(&str, Rule)] = &[
    ("status_category", Rule::Word(&TurnStatus::ALL)),
    ("status_detail", Rule::Text(MAX_DETAIL)),
    ("needs_action", MAYBE_DETAIL),
    ("summarizes_uuid", MAYBE_ID),
];

/// Where the Session was started from. Nowhere without a `spawned_from_session_id`.
const ORIGIN: &[(&str, Rule)] = &[
    ("spawned_from_session_id", Rule::Named(MAX_ID)),
    ("spawned_from_side_session", Rule::Maybe(&Rule::Bit)),
    ("spawned_from_task_id", MAYBE_ID),
    ("spawned_from_title", MAYBE_SHORT),
];

const PRIOR_SESSIONS: &str = "prior_cli_session_ids_json";
const PULL_REQUESTS: &str = "declared_pull_requests_json";
const WRITTEN_BRANCHES: &str = "written_branches_json";

/// The columns whose text is JSON.
const LISTS: &[(&str, Rule)] = &[
    (
        PULL_REQUESTS,
        Rule::List(
            &Rule::Members(&[
                ("baseRef", MAYBE_SHORT),
                ("branch", MAYBE_SHORT),
                ("host", Rule::Named(MAX_SHORT)),
                ("number", Rule::Positive),
                ("own", Rule::Maybe(&Rule::Flag)),
                ("repository", Rule::Named(MAX_SHORT)),
                ("state", Rule::Named(MAX_SHORT)),
                ("url", MAYBE_PATH),
            ]),
            MAX_LIST,
        ),
    ),
    (
        "open_suggestions_json",
        Rule::List(
            &Rule::Members(&[
                ("createdAt", MAYBE_INSTANT),
                ("expiresAt", MAYBE_INSTANT),
                ("id", Rule::Named(MAX_ID)),
                ("title", Rule::Named(MAX_SHORT)),
                ("tldr", MAYBE_DETAIL),
            ]),
            MAX_LIST,
        ),
    ),
    (PRIOR_SESSIONS, Rule::List(&Rule::Named(MAX_ID), MAX_LIST)),
    ("resolved_suggestions_json", Rule::Resolutions),
    (
        "side_session_notes_json",
        Rule::List(
            &Rule::Members(&[
                ("at", Rule::Instant),
                ("report", Rule::Text(MAX_REPORT)),
                ("sessionId", Rule::Named(MAX_ID)),
                ("title", Rule::Text(MAX_SHORT)),
            ]),
            MAX_NOTES,
        ),
    ),
    (WRITTEN_BRANCHES, Rule::List(&Rule::Named(MAX_SHORT), MAX_LIST)),
];

/// What this engine uses of what Claude Desktop says of a Session.
pub(crate) struct StoredSession {
    pub(crate) machine_id: String,
    pub(crate) title: String,
    /// The Sessions of Claude Code it went on in, the current one first.
    pub(crate) session_ids: Vec<String>,
    /// Where it works, as Desktop writes it: in the directory made for the work, or else in the one it was opened in.
    pub(crate) checkout: String,
    pub(crate) pull_requests: Vec<ListedPullRequest>,
    /// The branches that it wrote, then the one it is on and the one that this came from, then those of the pull requests.
    pub(crate) branches: Vec<String>,
}

/// A pull request that a Session of Claude Desktop lists. It also lists those that it saw in a checkout it shares.
pub(crate) struct ListedPullRequest {
    pub(crate) link: PullRequestLink,
    /// Whether it says that the pull request is its own.
    pub(crate) is_own: bool,
}

impl StoredSession {
    /// `None` for a row that breaks a rule.
    pub(crate) fn read(row: &Row<'_>, zone: &TimeZone) -> Result<Option<Self>, rusqlite::Error> {
        let keep = |rules: &[(&str, Rule)]| keeps(row, rules, zone);
        let has = |column: &str| Ok::<_, rusqlite::Error>(row.get_ref(column)? != ValueRef::Null);
        if !keep(COLUMNS)?
            || (has("status_category")? && !keep(LAST_TURN)?)
            || (has("spawned_from_session_id")? && !keep(ORIGIN)?)
        {
            return Ok(None);
        }
        let mut prior = Vec::new();
        let mut pull_requests = Vec::new();
        let (mut branches, mut of_pull_requests) = (Vec::new(), Vec::new());
        for (column, rule) in LISTS {
            let list = value_of(row.get_ref(*column)?);
            let list = list.as_str().and_then(|text| json_input::from_str::<Value>(text).ok());
            let Some(list) = list.filter(|list| rule.accepts(list, zone)) else {
                return Ok(None);
            };
            let items = list.as_array().into_iter().flatten();
            let branch = |pull_request: &Value| Some(pull_request.get("branch")?.as_str()?.to_owned());
            match *column {
                PRIOR_SESSIONS => prior.extend(items.filter_map(Value::as_str).map(str::to_owned)),
                PULL_REQUESTS => {
                    of_pull_requests.extend(items.clone().filter_map(branch));
                    pull_requests.extend(items.filter_map(listed));
                }
                WRITTEN_BRANCHES => branches.extend(items.filter_map(Value::as_str).map(str::to_owned)),
                _ => {}
            }
        }
        let text = |column: &str| {
            let value = value_of(row.get_ref(column)?);
            Ok::<_, rusqlite::Error>(value.as_str().unwrap_or_default().to_owned())
        };
        for column in ["branch", "source_branch"] {
            branches.push(text(column)?);
        }
        branches.extend(of_pull_requests);
        Ok(Some(Self {
            machine_id: text("machine_id")?,
            title: text("title")?,
            checkout: text(if has("worktree_path")? { "worktree_path" } else { "cwd" })?,
            session_ids: [text("cli_session_id")?].into_iter().chain(prior).collect(),
            pull_requests,
            branches,
        }))
    }
}

fn listed(pull_request: &Value) -> Option<ListedPullRequest> {
    let text = |name: &str| pull_request.get(name).and_then(Value::as_str);
    let number = pull_request
        .get("number")
        .and_then(Value::as_number)
        .and_then(exact_count)?;
    Some(ListedPullRequest {
        link: PullRequestLink::listed(text("host")?, text("repository")?, number),
        is_own: pull_request.get("own").and_then(Value::as_bool).unwrap_or(false),
    })
}

/// The Sessions of a machine that did something since then, the latest one first, and whether these are all of them:
/// there may be more, and one that breaks a rule is left out.
pub(crate) fn sessions_since(
    store: &Connection,
    machine_id: &str,
    since: Instant,
) -> Result<(Vec<StoredSession>, bool), StoreFailure> {
    let zone = time_zone::of_host();
    let mut statement = store.prepare(
        "SELECT * FROM claude_desktop_sessions WHERE machine_id = ? AND last_activity_at >= ?
         ORDER BY last_activity_at DESC, id DESC LIMIT ?",
    )?;
    let mut rows = statement.query(params![machine_id, since.to_string(), MOST_NAMED + 1])?;
    let (mut sessions, mut are_all) = (Vec::new(), true);
    let mut count = 0;
    while let Some(row) = rows.next()? {
        count += 1;
        if count > MOST_NAMED {
            return Ok((sessions, false));
        }
        match StoredSession::read(row, &zone)? {
            Some(session) => sessions.push(session),
            None => are_all = false,
        }
    }
    Ok((sessions, are_all))
}
