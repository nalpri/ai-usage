//! Which Session of the served report worked on which branch of which repository. Readers join the Sessions of a task by
//! it. It is derived, so another report makes it anew.

use std::collections::{BTreeSet, HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{cut, is_longer, trimmed};
use ai_usage_domain::text_order::TextOrder;
use ai_usage_domain::work_link::{BranchKey, is_branch_name};
use ai_usage_domain::work_thread::MAX_TITLE;
use ai_usage_platform::time_zone;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde_json::{Value, json};

use crate::projection::DesktopTitles;

/// The UTF-16 units that the Sessions a Session handed work to can take, and how many of them are read.
const MAX_DELEGATIONS_TEXT: usize = 20_000;
const MAX_DELEGATIONS: usize = 32;
const MAX_ID: usize = 512;

/// What the index says after a look at it.
pub(super) enum Indexed {
    /// It was that of this report, for the same aliases.
    Before,
    Now {
        desktop_titles_skipped: u64,
    },
}

/// Makes the index of a report, unless it is there for the same `aliases`: each name of a host once, in small letters,
/// with the host that it stands for.
pub(super) fn index(
    store: &Connection,
    revision: &str,
    aliases: &[(String, String)],
    now: Instant,
) -> Result<Indexed, StoreFailure> {
    let aliases_json = json_of(aliases)?;
    let built: Option<String> = store
        .query_row(
            "SELECT aliases_json FROM work_session_branch_builds WHERE revision = ?",
            [revision],
            |row| row.get(0),
        )
        .optional()?;
    if built.as_ref() == Some(&aliases_json) {
        return Ok(Indexed::Before);
    }
    store.execute("DELETE FROM work_session_branches", [])?;
    store.execute("DELETE FROM work_session_branch_builds", [])?;
    let titles = DesktopTitles::read(store)?;
    let delegated = delegated_sessions(store, revision)?;
    let zone = time_zone::of_host();
    let host_of: HashMap<&str, &str> = aliases.iter().map(|(name, host)| (&**name, &**host)).collect();
    let mut insert = store.prepare(
        "INSERT OR IGNORE INTO work_session_branches (
           revision, link_key, machine_id, harness, session_id, role, repository_label, started_at, title, source_path
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )?;
    // Where the work was is not known of a Session with several repositories, or with more branches than are stored.
    let mut sessions = store.prepare(
        "SELECT machine_id, json_extract(source_row_json, '$.source.harnessKey') AS harness,
           json_extract(source_row_json, '$.source.sourceSessionId') AS session_id,
           json_extract(source_row_json, '$.source.parentSourceSessionId') AS parent,
           json_extract(source_row_json, '$.origin') AS origin,
           json_extract(source_row_json, '$.source.launchMode') AS launch_mode,
           json_extract(source_row_json, '$.source.vcs.repository.host') AS host,
           json_extract(source_row_json, '$.source.vcs.repository.ownerPath') AS owner_path,
           json_extract(source_row_json, '$.source.vcs.branches') AS branches,
           json_extract(source_row_json, '$.source.sourcePath') AS source_path,
           json_extract(source_row_json, '$.date') AS started_at,
           json_extract(source_row_json, '$.sessionLabel') AS title,
           json_extract(source_row_json, '$.titleSource') AS title_source
         FROM served_report_rows WHERE revision = ?
           AND json_extract(source_row_json, '$.source.vcs.partial') = 0
           AND json_extract(source_row_json, '$.source.vcs.repository.host') IS NOT NULL
           AND json_array_length(json_extract(source_row_json, '$.source.vcs.branches')) > 0",
    )?;
    let mut rows = sessions.query([revision])?;
    while let Some(row) = rows.next()? {
        let Some(session) = Session::read(row, &zone)? else {
            continue;
        };
        let title = session
            .title
            .as_deref()
            .or_else(|| titles.of(&session.machine_id, &session.id))
            .map(|title| cut(title, MAX_TITLE));
        let host = session.host.to_lowercase();
        let host = host_of.get(&*host).copied().unwrap_or(&host);
        let repository = session.owner_path.to_lowercase();
        for branch in &session.branches {
            let key = BranchKey {
                host,
                repository: &repository,
                branch,
            }
            .to_string();
            if BranchKey::parse(&key).is_none() {
                continue;
            }
            insert.execute(params![
                revision,
                key,
                session.machine_id,
                session.harness,
                session.id,
                session.role(&delegated),
                session.owner_path,
                session.started_at.map(|at| at.to_string()),
                title,
                session.source_path
            ])?;
        }
    }
    store.execute(
        "INSERT INTO work_session_branch_builds (revision, built_at, aliases_json) VALUES (?, ?, ?)",
        params![revision, now.to_string(), aliases_json],
    )?;
    Ok(Indexed::Now {
        desktop_titles_skipped: titles.skipped,
    })
}

/// The aliases in the order of a reader, so that the same ones are the same text. Names that a reader takes for one keep
/// the order that they came in.
fn json_of(aliases: &[(String, String)]) -> Result<String, StoreFailure> {
    let order =
        TextOrder::new().map_err(|error| StoreFailure::stated(StoreErrorReason::StorageFailure, error.to_string()))?;
    let mut entries: Vec<_> = aliases.iter().collect();
    entries.sort_by(|(left, _), (right, _)| order.compare(left, right));
    Ok(stringify(&json!(entries)))
}

/// The Sessions of Codex that a Session of another harness started, by their machine and id. Only the Session that
/// started them says so.
fn delegated_sessions(store: &Connection, revision: &str) -> Result<HashSet<(String, String)>, StoreFailure> {
    let mut statement = store.prepare(
        "SELECT machine_id, json_extract(source_row_json, '$.source.delegatedSessions') FROM served_report_rows
         WHERE revision = ? AND json_type(source_row_json, '$.source.delegatedSessions') = 'array'",
    )?;
    let mut delegated = HashSet::new();
    let mut rows = statement.query([revision])?;
    while let Some(row) = rows.next()? {
        let machine_id: String = row.get(0)?;
        let Some(sessions) = text_of(row.get_ref(1)?).filter(|text| !is_longer(text, MAX_DELEGATIONS_TEXT)) else {
            continue;
        };
        let Ok(Value::Array(sessions)) = json_input::from_str(&sessions) else {
            continue;
        };
        for session in sessions.iter().take(MAX_DELEGATIONS) {
            let of = |name: &str| session.get(name).and_then(Value::as_str);
            let id = of("sourceSessionId").filter(|id| !trimmed(id).is_empty() && !is_longer(id, MAX_ID));
            if let (Some("codex"), Some(id)) = (of("harness"), id) {
                delegated.insert((machine_id.clone(), id.to_owned()));
            }
        }
    }
    Ok(delegated)
}

/// A Session that says where it worked.
struct Session {
    machine_id: String,
    harness: String,
    id: String,
    has_parent: bool,
    origin: Option<String>,
    launch_mode: Option<String>,
    host: String,
    owner_path: String,
    /// The names that Git takes, each once.
    branches: BTreeSet<String>,
    source_path: Option<String>,
    started_at: Option<Instant>,
    /// What the harness calls it. `None` when that is no more than its id.
    title: Option<String>,
}

impl Session {
    /// `None` for one whose place cannot be told.
    fn read(row: &Row<'_>, zone: &TimeZone) -> Result<Option<Self>, StoreFailure> {
        let text = |column: &str| Ok::<_, rusqlite::Error>(text_of(row.get_ref(column)?));
        let (Some(harness), Some(id), Some(host), Some(owner_path), Some(branches)) = (
            text("harness")?,
            text("session_id")?,
            text("host")?,
            text("owner_path")?,
            text("branches")?,
        ) else {
            return Ok(None);
        };
        let branches: Value = json_input::from_str(&branches)
            .map_err(|_| StoreFailure::corrupt("The branches of a served Session cannot be read"))?;
        let names = branches.as_array().into_iter().flatten();
        let names = names.filter_map(|branch| branch.get("name")?.as_str());
        let has_own_title = text("title_source")?.as_deref() != Some("id");
        Ok(Some(Self {
            machine_id: row.get("machine_id")?,
            harness,
            id,
            has_parent: text("parent")?.is_some(),
            origin: text("origin")?,
            launch_mode: text("launch_mode")?,
            host,
            owner_path,
            branches: names.filter(|name| is_branch_name(name)).map(str::to_owned).collect(),
            source_path: text("source_path")?,
            started_at: match text("started_at")? {
                Some(date) => instant_ms_in(&date, zone).and_then(Instant::from_ms),
                None => None,
            },
            title: text("title")?.filter(|_| has_own_title),
        }))
    }

    /// Only an interactive one, which the operator began, can start a task.
    fn role(&self, delegated: &HashSet<(String, String)>) -> &'static str {
        let is_codex = self.harness == "codex";
        let is_delegated = || is_codex && delegated.contains(&(self.machine_id.clone(), self.id.clone()));
        let (origin, launch_mode) = (self.origin.as_deref(), self.launch_mode.as_deref());
        if origin == Some("classifier") {
            "review"
        } else if origin == Some("subagent") || self.has_parent || is_delegated() {
            "delegated"
        } else if launch_mode == Some("exec") {
            "exec"
        } else if origin != Some("human") || (is_codex && launch_mode != Some("interactive")) {
            // Codex says how a Session began, and those of older collections do not have it.
            "unknown"
        } else {
            "interactive"
        }
    }
}

fn text_of(stored: ValueRef<'_>) -> Option<String> {
    let ValueRef::Text(text) = stored else {
        return None;
    };
    Some(String::from_utf8_lossy(text).into_owned())
}
