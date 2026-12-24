//! The titles that Claude Desktop gives the Sessions of Claude Code.
//!
//! What it says of a Session is judged whole, as every reader judges it. Nothing of one that breaks a rule is used, so a
//! title never comes from what another page refuses. The rules are those of `parseClaudeDesktopSessionObservation` of
//! `packages/report-core`.

use std::collections::HashMap;

use ai_usage_domain::desktop_session::{
    Format, MAX_DETAIL, MAX_ID, MAX_LIST, MAX_NOTES, MAX_PATH, MAX_REPORT, MAX_SHORT, TitleSource, TurnStatus,
};
use ai_usage_domain::json_input;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use serde_json::Value;

use crate::desktop_sessions::rule::{
    MAYBE_DETAIL, MAYBE_ID, MAYBE_INSTANT, MAYBE_PATH, MAYBE_REPORT, MAYBE_SHORT, Rule, keeps, value_of,
};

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

/// The columns whose text is JSON.
const LISTS: &[(&str, Rule)] = &[
    (
        "declared_pull_requests_json",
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
    ("written_branches_json", Rule::List(&Rule::Named(MAX_SHORT), MAX_LIST)),
];

/// What a report uses of what Claude Desktop says of a Session.
struct Named {
    machine_id: String,
    title: String,
    /// The Sessions of Claude Code it went on in, the current one first.
    session_ids: Vec<String>,
}

impl Named {
    /// `None` for a row that breaks a rule.
    fn read(row: &Row<'_>, zone: &TimeZone) -> Result<Option<Self>, rusqlite::Error> {
        let keep = |rules: &[(&str, Rule)]| keeps(row, rules, zone);
        let has = |column: &str| Ok::<_, rusqlite::Error>(row.get_ref(column)? != ValueRef::Null);
        if !keep(COLUMNS)?
            || (has("status_category")? && !keep(LAST_TURN)?)
            || (has("spawned_from_session_id")? && !keep(ORIGIN)?)
        {
            return Ok(None);
        }
        let mut prior = Vec::new();
        for (column, rule) in LISTS {
            let list = value_of(row.get_ref(*column)?);
            let list = list.as_str().and_then(|text| json_input::from_str::<Value>(text).ok());
            let Some(list) = list.filter(|list| rule.accepts(list, zone)) else {
                return Ok(None);
            };
            if *column == PRIOR_SESSIONS {
                let ids = list.as_array().into_iter().flatten();
                prior.extend(ids.filter_map(Value::as_str).map(str::to_owned));
            }
        }
        let text = |column: &str| {
            let value = value_of(row.get_ref(column)?);
            Ok::<_, rusqlite::Error>(value.as_str().unwrap_or_default().to_owned())
        };
        Ok(Some(Self {
            machine_id: text("machine_id")?,
            title: text("title")?,
            session_ids: [text("cli_session_id")?].into_iter().chain(prior).collect(),
        }))
    }
}

/// The title of each Session, by its machine and its id.
#[derive(Default)]
pub(crate) struct DesktopTitles {
    titles: HashMap<(String, String), String>,
    /// Desktop Sessions that cannot be read, and so name nothing.
    pub(crate) skipped: u64,
}

impl DesktopTitles {
    pub(crate) fn read(store: &Connection) -> Result<Self, StoreFailure> {
        let zone = time_zone::of_host();
        let mut found = Self::default();
        // The last active one names a Session that several of them went on with.
        let mut statement =
            store.prepare("SELECT * FROM claude_desktop_sessions ORDER BY last_activity_at DESC, id DESC")?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let Some(named) = Named::read(row, &zone)? else {
                found.skipped += 1;
                continue;
            };
            if trimmed(&named.title).is_empty() {
                continue;
            }
            for session_id in named.session_ids {
                let key = (named.machine_id.clone(), session_id);
                found.titles.entry(key).or_insert_with(|| named.title.clone());
            }
        }
        Ok(found)
    }

    /// Whether each Session has the same title in both, whatever blanks are around it.
    pub(crate) fn name_the_same(&self, others: &Self) -> bool {
        let has_same = |((machine_id, session_id), title): (&(String, String), &String)| {
            others.of(machine_id, session_id) == Some(trimmed(title))
        };
        self.titles.len() == others.titles.len() && self.titles.iter().all(has_same)
    }

    /// The title of a Session, without the blanks around it.
    pub(crate) fn of(&self, machine_id: &str, session_id: &str) -> Option<&str> {
        let title = self.titles.get(&(machine_id.to_owned(), session_id.to_owned()))?;
        Some(trimmed(title))
    }

    /// Names a Session that has no better name than its id.
    pub(super) fn name(&self, row: &mut UsageRow) {
        let machine_id = row.source.machine_id.clone().unwrap_or_default();
        let session_id = row.source.source_session_id.clone().unwrap_or_default();
        if let Some(title) = self.titles.get(&(machine_id, session_id)) {
            row.set_desktop_title(title);
        }
    }
}
