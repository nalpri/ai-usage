//! The titles that Claude Desktop gives the Sessions of Claude Code.
//!
//! What it says of a Session is judged whole, as every reader judges it. Nothing of one that breaks a rule is used, so a
//! title never comes from what another page refuses. The rules are those of `parseClaudeDesktopSessionObservation` of
//! `packages/report-core`.

use std::collections::HashMap;

use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_platform::time_zone;
use ai_usage_store::StoreFailure;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use serde_json::Value;

const MAX_DETAIL: usize = 512;
const MAX_ID: usize = 512;
const MAX_LIST: usize = 64;
const MAX_NOTES: usize = 20;
const MAX_PATH: usize = 4096;
const MAX_REPORT: usize = 1000;
const MAX_SHORT: usize = 256;

const MAX_COUNT: f64 = 9_007_199_254_740_991.0;
/// The instants that JavaScript knows are no further from 1970, in milliseconds.
const MAX_INSTANT: f64 = 8.64e15;

/// What a value may be. The lengths are in UTF-16 units.
enum Rule {
    Text(usize),
    /// A text that is not blank.
    Named(usize),
    Word(&'static [&'static str]),
    /// 0 or 1.
    Bit,
    Flag,
    Count,
    Positive,
    Instant,
    /// Nothing is fine too.
    Maybe(&'static Rule),
    List(&'static Rule, usize),
    /// Members that are not named here say nothing.
    Members(&'static [(&'static str, Rule)]),
    /// How each suggestion ended, by its id.
    Resolutions,
}

const MAYBE_SHORT: Rule = Rule::Maybe(&Rule::Text(MAX_SHORT));
const MAYBE_DETAIL: Rule = Rule::Maybe(&Rule::Text(MAX_DETAIL));
const MAYBE_ID: Rule = Rule::Maybe(&Rule::Text(MAX_ID));
const MAYBE_PATH: Rule = Rule::Maybe(&Rule::Text(MAX_PATH));
const MAYBE_REPORT: Rule = Rule::Maybe(&Rule::Text(MAX_REPORT));
const MAYBE_INSTANT: Rule = Rule::Maybe(&Rule::Instant);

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
    ("format", Rule::Word(&["claude-desktop-session-v1", "unsupported"])),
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
    ("title_source", Rule::Word(&["auto", "tool", "unknown"])),
    ("unsupported_reason", MAYBE_DETAIL),
    ("worktree_path", MAYBE_PATH),
    ("wrap_up_description", MAYBE_REPORT),
];

/// What the last turn said of itself. There is none without a `status_category`.
const LAST_TURN: &[(&str, Rule)] = &[
    ("status_category", Rule::Word(&["blocked", "completed", "review_ready"])),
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

impl Rule {
    fn accepts(&self, value: &Value, zone: &TimeZone) -> bool {
        let units = |text: &str| text.encode_utf16().count();
        let is_count = |least: f64| {
            let count = value.as_f64();
            count.is_some_and(|count| count.fract() == 0.0 && (least..=MAX_COUNT).contains(&count))
        };
        match self {
            Self::Text(most) => value.as_str().is_some_and(|text| units(text) <= *most),
            Self::Named(most) => value
                .as_str()
                .is_some_and(|text| units(text) <= *most && !trimmed(text).is_empty()),
            Self::Word(words) => value.as_str().is_some_and(|text| words.contains(&text)),
            // Only 1 says yes, and any other number says no.
            Self::Bit => value.is_number(),
            Self::Flag => value.is_boolean(),
            Self::Count => is_count(0.0),
            Self::Positive => is_count(1.0),
            Self::Instant => match value.as_str() {
                Some(text) => instant_ms_in(text, zone).is_some(),
                None => value.as_f64().is_some_and(|ms| ms.abs() <= MAX_INSTANT),
            },
            Self::Maybe(rule) => value.is_null() || rule.accepts(value, zone),
            Self::List(rule, most) => value
                .as_array()
                .is_some_and(|items| items.len() <= *most && items.iter().all(|item| rule.accepts(item, zone))),
            Self::Members(rules) => value.as_object().is_some_and(|members| {
                let of = |name: &str| members.get(name).unwrap_or(&Value::Null);
                rules.iter().all(|(name, rule)| rule.accepts(of(name), zone))
            }),
            Self::Resolutions => value.as_object().is_some_and(|resolved| {
                let is_resolution = |(id, resolution): (&String, &Value)| {
                    !id.is_empty()
                        && units(id) <= MAX_ID
                        && resolution
                            .as_str()
                            .is_some_and(|resolution| ["dismissed", "started_notified"].contains(&resolution))
                };
                resolved.len() <= MAX_LIST && resolved.iter().all(is_resolution)
            }),
        }
    }
}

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
        let keep = |rules: &[(&str, Rule)]| -> Result<bool, rusqlite::Error> {
            for (column, rule) in rules {
                if !rule.accepts(&value_of(row.get_ref(*column)?), zone) {
                    return Ok(false);
                }
            }
            Ok(true)
        };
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

/// A blob is no value of any rule.
fn value_of(stored: ValueRef<'_>) -> Value {
    match stored {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => Value::from(number),
        ValueRef::Real(number) => Value::from(number),
        ValueRef::Text(text) => Value::from(String::from_utf8_lossy(text)),
        ValueRef::Blob(_) => Value::Array(Vec::new()),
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
