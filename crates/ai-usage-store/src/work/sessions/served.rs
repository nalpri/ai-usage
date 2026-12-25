//! The rows of the Sessions of a whole page, read with as many statements as for one task.

use std::collections::{BTreeMap, HashMap};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::work_link::{BranchKey, SessionKey};
use ai_usage_platform::time_zone;
use rusqlite::{Connection, OptionalExtension as _, ToSql, params, params_from_iter};
use serde_json::{Map, Value, json};

use super::super::json_list;
use super::super::record::{Record, columns};
use super::super::threads::{self, invalid};
use super::evidence::delegated;
use super::{FullScope, MAX_CHILDREN, MAX_ID};
use crate::StoreFailure;

pub(super) type Columns = Map<String, Value>;
type Groups = HashMap<String, Vec<Columns>>;

/// The UTF-16 units of a list of delegated Sessions. A longer one is not read.
pub(super) const MAX_DELEGATED_JSON: usize = 20_000;

/// What the page needs of the served revision and of the registry of Claude Desktop. The Sessions are found by the keys of
/// their links, and what depends on the task by its identity too, joined by [`of_task`].
#[derive(Default)]
pub(super) struct Served {
    pub(super) generated_at: Option<Instant>,
    /// At most two rows of each linked Session, since two are already too many.
    pub(super) roots: Groups,
    /// The Sessions that a linked one started, at most one more than are shown.
    pub(super) children: Groups,
    /// What Desktop says of each Session.
    pub(super) desktops: HashMap<String, Columns>,
    /// The Sessions that Desktop knows, and by one entry of its registry alone.
    pub(super) known_to_desktop: Vec<String>,
    /// The directories of each linked branch, at most one more than are shown.
    pub(super) directories: Groups,
    /// How many Sessions each campaign has for a task.
    pub(super) members: HashMap<String, u64>,
}

/// The name of something that a task has.
pub(super) fn of_task(thread_id: &str, name: &str) -> String {
    format!("{thread_id}\n{name}")
}

/// The revision that is served, and when it was made.
pub(super) fn current(store: &Connection) -> Result<Option<(String, Instant)>, StoreFailure> {
    let sql = "SELECT r.revision, r.generated_at FROM served_report_current c
               JOIN served_report_revisions r USING (revision) WHERE c.singleton = 1 AND r.complete = 1";
    let Some(found) = store.query_row(sql, [], columns).optional()? else {
        return Ok(None);
    };
    let zone = time_zone::of_host();
    let record = Record::of(&found, &zone);
    let revision = record
        .text("revision", MAX_ID)
        .ok_or_else(|| invalid("served revision"))?;
    let generated_at = record
        .instant("generated_at")
        .ok_or_else(|| invalid("served revision date"))?;
    Ok(Some((revision, generated_at)))
}

/// What is told of a served Session, whose row is called `metadata`.
const DETAILS: &str = "
  CASE WHEN json_type(metadata.source_row_json, '$.source.delegatedSessions') IS NULL
      OR json_type(metadata.source_row_json, '$.source.delegatedSessions') = 'null' THEN NULL
    WHEN json_type(metadata.source_row_json, '$.source.delegatedSessions') = 'array'
      THEN substr(json_extract(metadata.source_row_json, '$.source.delegatedSessions'), 1, 20001)
    ELSE 'null' END AS delegated_sessions,
  json_extract(metadata.source_row_json, '$.source.sourcePath') AS checkout_path,
  json_extract(metadata.source_row_json, '$.source.vcs.branches[#-1].name') AS branch,
  json_extract(metadata.source_row_json, '$.date') AS started_at,
  json_extract(metadata.source_row_json, '$.endDate') AS ended_at,
  CASE WHEN json_type(metadata.source_row_json, '$.durationMs') IN ('integer', 'real')
    THEN json_extract(metadata.source_row_json, '$.durationMs') END AS duration_ms,
  json_extract(metadata.source_row_json, '$.sessionLabel') AS title,
  json_extract(metadata.source_row_json, '$.titleSource') AS title_source,
  metadata.cost_approx, metadata.cost_known, metadata.unpriced_fresh_tokens,
  metadata.tok_in, metadata.tok_out, metadata.tok_cr, metadata.tok_cw,
  metadata.usage_unavailable, metadata.sort_partial,
  json_type(metadata.source_row_json, '$.modelSegments') IS NOT NULL AS has_model_segments,
  metadata.campaign_key";

const ID: &str = "json_extract(source_row_json, '$.source.sourceSessionId')";
const PARENT: &str = "json_extract(source_row_json, '$.source.parentSourceSessionId')";
const HARNESS: &str = "json_extract(source_row_json, '$.source.harnessKey')";

/// The served rows that a filter lets through, with what tells them from the others.
fn members(filter: &str) -> String {
    format!(
        "members AS MATERIALIZED (
           SELECT ordinal, machine_id, project_label, campaign_root, origin, active_time,
             {ID} AS source_session_id, {PARENT} AS parent_session_id, {HARNESS} AS harness_key
           FROM served_report_rows WHERE revision = ?2 AND ({filter})
         )"
    )
}

/// What is asked for, a list of lists, as a table with these columns.
fn requested(names: &[&str]) -> String {
    let values = names.iter().enumerate();
    let values = values.map(|(at, name)| format!("json_extract(value, '$[{at}]') AS {name}"));
    format!(
        "requested AS MATERIALIZED (SELECT {} FROM json_each(?1))",
        values.collect::<Vec<_>>().join(", ")
    )
}

/// Whether no task of the combination that asks had the Session detached.
fn is_not_detached(machine: &str, harness: &str, session: &str) -> String {
    threads::is_not_detached(
        "requested",
        &format!("'session:' || {machine} || '/' || {harness} || '/' || {session}"),
    )
}

impl Served {
    pub(super) fn read(store: &Connection, scopes: &[FullScope<'_>], machine_id: &str) -> Result<Self, StoreFailure> {
        // Each Session is asked for once, whatever tasks have it.
        let keys: BTreeMap<&str, SessionKey<'_>> = scopes
            .iter()
            .flat_map(FullScope::sessions)
            .filter_map(|key| Some((key, SessionKey::parse(key)?)))
            .collect();
        let mut served = Self::default();
        let known = served.desktop_alone(store, &keys)?;
        let Some((revision, generated_at)) = current(store)? else {
            served.known_to_desktop = known.keys().cloned().collect();
            served.desktops = known;
            return Ok(served);
        };
        served.generated_at = Some(generated_at);
        served.roots = roots(store, &revision, &keys)?;
        let of_claude: Vec<(&str, SessionKey<'_>)> = keys
            .iter()
            .filter(|(key, session)| session.harness == "claude" && served.roots.get(**key).map(Vec::len) == Some(1))
            .map(|(key, session)| (*key, *session))
            .collect();
        served.desktops = desktops(store, &of_claude)?;
        for (key, desktop) in known {
            if !served.roots.contains_key(&key) {
                served.known_to_desktop.push(key.clone());
                served.desktops.insert(key, desktop);
            }
        }
        served.children = served.children_of(store, &revision, scopes, &keys)?;
        let found = served.desktops_of_children(store)?;
        served.desktops.extend(found);
        served.directories = directories(store, &revision, scopes, machine_id)?;
        served.members = served.members_of(store, &revision, scopes)?;
        Ok(served)
    }

    /// The Sessions that one entry of the registry of Desktop names as its current one. Of two, none is chosen.
    fn desktop_alone(
        &self,
        store: &Connection,
        keys: &BTreeMap<&str, SessionKey<'_>>,
    ) -> Result<HashMap<String, Columns>, StoreFailure> {
        let of_claude = keys.iter().filter(|(_, session)| session.harness == "claude");
        let wanted: Vec<Value> = of_claude
            .map(|(key, session)| json!([key, session.machine, session.session]))
            .collect();
        let sql = format!(
            "WITH {}, ranked AS (
               SELECT requested.request_key, desktop.*,
                 ROW_NUMBER() OVER (PARTITION BY requested.request_key ORDER BY desktop.id) AS rank
               FROM requested JOIN claude_desktop_sessions desktop
                 ON desktop.machine_id = requested.machine AND desktop.cli_session_id = requested.session_id
             ) SELECT * FROM ranked WHERE rank <= 2",
            requested(&["request_key", "machine", "session_id"])
        );
        let found = grouped(store, &sql, &wanted, &[])?;
        Ok(found
            .into_iter()
            .filter_map(|(key, rows)| match <[Columns; 1]>::try_from(rows) {
                Ok([row]) => Some((key, row)),
                Err(_) => None,
            })
            .collect())
    }

    /// The Sessions that a linked one started: those whose records name it as their parent, those that Desktop started
    /// from it, and those of Codex that its own records name.
    fn children_of(
        &self,
        store: &Connection,
        revision: &str,
        scopes: &[FullScope<'_>],
        keys: &BTreeMap<&str, SessionKey<'_>>,
    ) -> Result<Groups, StoreFailure> {
        let mut wanted = Vec::new();
        for scope in scopes {
            for key in scope.sessions() {
                let Some(session) = keys.get(key) else {
                    continue;
                };
                let root = match self.roots.get(key).map(Vec::as_slice) {
                    Some([root]) => Some(root),
                    None if self.known_to_desktop.iter().any(|known| known == key) => None,
                    Some(_) | None => continue,
                };
                let delegated = match root {
                    Some(root) if session.harness == "claude" => delegated(root).0,
                    Some(_) | None => Vec::new(),
                };
                wanted.push(json!([
                    of_task(scope.thread_id, key),
                    session.machine,
                    session.harness,
                    session.session,
                    self.desktops
                        .get(key)
                        .and_then(|desktop| desktop.get("desktop_session_id")),
                    scope.thread_id,
                    json_list(&delegated)?,
                ]));
            }
        }
        let requested = requested(&[
            "request_key",
            "machine",
            "harness",
            "session_id",
            "desktop_id",
            "thread_id",
            "delegated",
        ]);
        let members = members(&format!(
            "{PARENT} IS NOT NULL
               AND (machine_id, {HARNESS}, {PARENT}) IN (SELECT machine, harness, session_id FROM requested)
             OR (machine_id, {HARNESS}, {ID}) IN (
               SELECT requested.machine, requested.harness, desktop.cli_session_id
               FROM requested JOIN claude_desktop_sessions desktop
                 ON desktop.machine_id = requested.machine AND desktop.spawned_from_session_id = requested.desktop_id
             )
             OR (machine_id, {HARNESS}, {ID}) IN (
               SELECT requested.machine, 'codex', delegation.value
               FROM requested JOIN json_each(requested.delegated) delegation
             )"
        ));
        let sql = format!(
            "WITH {requested}, {members}, candidates AS (
               SELECT requested.request_key, requested.thread_id, members.*
               FROM requested JOIN members
                 ON machine_id = machine AND harness_key = harness AND parent_session_id = session_id
               UNION
               SELECT requested.request_key, requested.thread_id, members.*
               FROM requested JOIN claude_desktop_sessions desktop
                 ON desktop.machine_id = machine AND desktop.spawned_from_session_id = desktop_id
               JOIN members ON members.machine_id = machine AND harness_key = harness
                 AND source_session_id = desktop.cli_session_id AND parent_session_id IS NULL
               UNION
               SELECT requested.request_key, requested.thread_id, members.*
               FROM requested JOIN json_each(requested.delegated) delegation
               LEFT JOIN members ON members.machine_id = requested.machine AND members.harness_key = 'codex'
                 AND members.source_session_id = delegation.value
               WHERE {}
             ), ranked AS (
               SELECT requested.*,
                 COUNT(*) OVER (
                   PARTITION BY requested.request_key, machine_id, harness_key, source_session_id
                 ) AS identity_count,
                 ROW_NUMBER() OVER (PARTITION BY requested.request_key ORDER BY active_time DESC, ordinal) AS rank
               FROM candidates requested WHERE {}
             )
             SELECT ranked.*, {DETAILS} FROM ranked
             LEFT JOIN served_report_rows metadata ON metadata.revision = ?2 AND metadata.ordinal = ranked.ordinal
             WHERE rank <= ?3 ORDER BY request_key, rank",
            is_not_detached("requested.machine", "'codex'", "delegation.value"),
            is_not_detached(
                "requested.machine_id",
                "requested.harness_key",
                "requested.source_session_id"
            ),
        );
        grouped(store, &sql, &wanted, &[&revision, &(MAX_CHILDREN + 1)])
    }

    fn desktops_of_children(&self, store: &Connection) -> Result<HashMap<String, Columns>, StoreFailure> {
        let mut wanted = Vec::new();
        for row in self.children.values().flat_map(|rows| rows.iter().take(MAX_CHILDREN)) {
            if row.get("harness_key").and_then(Value::as_str) != Some("claude") {
                continue;
            }
            let zone = time_zone::of_host();
            let text = |name| Record::of(row, &zone).text(name, MAX_ID);
            wanted.push((
                text("machine_id").ok_or_else(|| invalid("child machine"))?,
                text("source_session_id").ok_or_else(|| invalid("child session identity"))?,
            ));
        }
        wanted.sort_unstable();
        wanted.dedup();
        let named: Vec<(String, SessionKey<'_>)> = wanted
            .iter()
            .map(|(machine, session)| {
                let session = SessionKey {
                    machine,
                    harness: "claude",
                    session,
                };
                (session.to_string(), session)
            })
            .collect();
        let asked: Vec<(&str, SessionKey<'_>)> = named
            .iter()
            .filter(|(key, _)| !self.desktops.contains_key(key))
            .map(|(key, session)| (key.as_str(), *session))
            .collect();
        desktops(store, &asked)
    }

    /// How many Sessions each campaign has whose root is on the page, for the task that has it.
    fn members_of(
        &self,
        store: &Connection,
        revision: &str,
        scopes: &[FullScope<'_>],
    ) -> Result<HashMap<String, u64>, StoreFailure> {
        let mut wanted = BTreeMap::new();
        for scope in scopes {
            for key in scope.sessions() {
                let roots = self.roots.get(key).into_iter().flatten();
                let children = self.children.get(&of_task(scope.thread_id, key)).into_iter().flatten();
                for row in roots.chain(children) {
                    let campaign = row.get("campaign_key").and_then(Value::as_str);
                    if let Some(campaign) = campaign.filter(|_| row.get("campaign_root") == Some(&json!(1))) {
                        let key = of_task(scope.thread_id, campaign);
                        wanted.insert(key.clone(), json!([key, scope.thread_id, campaign]));
                    }
                }
            }
        }
        if wanted.is_empty() {
            return Ok(HashMap::new());
        }
        let sql = format!(
            "WITH {}
             SELECT requested.request_key, (
               SELECT COUNT(*) FROM served_report_rows member
               WHERE member.revision = ?2 AND member.campaign_key = requested.campaign_key
                 AND (member.origin IS NULL OR member.origin <> 'classifier') AND {}
             ) FROM requested",
            requested(&["request_key", "thread_id", "campaign_key"]),
            is_not_detached(
                "member.machine_id",
                "json_extract(member.source_row_json, '$.source.harnessKey')",
                "json_extract(member.source_row_json, '$.source.sourceSessionId')"
            ),
        );
        let wanted: Vec<Value> = wanted.into_values().collect();
        let mut statement = store.prepare(&sql)?;
        let members = statement.query_map(params![json_list(&wanted)?, revision], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
        Ok(members.collect::<Result<_, _>>()?)
    }
}

/// The rows of the linked Sessions, at most two of each.
fn roots(store: &Connection, revision: &str, keys: &BTreeMap<&str, SessionKey<'_>>) -> Result<Groups, StoreFailure> {
    let sql = format!(
        "WITH {}, {}, ranked AS (
           SELECT requested.request_key, members.*,
             ROW_NUMBER() OVER (PARTITION BY requested.request_key ORDER BY ordinal) AS rank
           FROM requested JOIN members
             ON machine_id = machine AND harness_key = harness AND source_session_id = session_id
         )
         SELECT ranked.*, {DETAILS} FROM ranked
         JOIN served_report_rows metadata ON metadata.revision = ?2 AND metadata.ordinal = ranked.ordinal
         WHERE rank <= 2 ORDER BY request_key, rank",
        requested(&["request_key", "machine", "harness", "session_id"]),
        members(&format!(
            "(machine_id, {HARNESS}, {ID}) IN (SELECT machine, harness, session_id FROM requested)"
        )),
    );
    let wanted: Vec<Value> = keys
        .iter()
        .map(|(key, session)| json!([key, session.machine, session.harness, session.session]))
        .collect();
    grouped(store, &sql, &wanted, &[&revision])
}

/// What Desktop says of these Sessions of Claude Code, by the one that was active last where several name it, now or before.
fn desktops(store: &Connection, sessions: &[(&str, SessionKey<'_>)]) -> Result<HashMap<String, Columns>, StoreFailure> {
    let sql = format!(
        "WITH {}, ranked AS (
           SELECT requested.request_key, desktop.*,
             ROW_NUMBER() OVER (PARTITION BY requested.request_key ORDER BY last_activity_at DESC, id DESC) AS rank
           FROM requested JOIN claude_desktop_sessions desktop ON desktop.machine_id = machine
             AND (cli_session_id = session_id
               OR EXISTS (SELECT 1 FROM json_each(prior_cli_session_ids_json) WHERE value = session_id))
         ) SELECT * FROM ranked WHERE rank = 1",
        requested(&["request_key", "machine", "session_id"])
    );
    let wanted: Vec<Value> = sessions
        .iter()
        .map(|(key, session)| json!([key, session.machine, session.session]))
        .collect();
    let found = grouped(store, &sql, &wanted, &[])?;
    Ok(found
        .into_iter()
        .filter_map(|(key, rows)| Some((key, rows.into_iter().next()?)))
        .collect())
}

/// The directories in which Sessions worked on the linked branches.
fn directories(
    store: &Connection,
    revision: &str,
    scopes: &[FullScope<'_>],
    machine_id: &str,
) -> Result<Groups, StoreFailure> {
    let mut wanted = Vec::new();
    for scope in scopes {
        for key in &scope.branches {
            if let Some(branch) = BranchKey::parse(key) {
                wanted.push(json!([
                    of_task(scope.thread_id, key),
                    machine_id,
                    branch.host.to_lowercase(),
                    branch.repository.to_lowercase(),
                    branch.branch,
                    scope.thread_id,
                ]));
            }
        }
    }
    let sql = format!(
        "WITH {}, paths AS (
           SELECT DISTINCT requested.request_key, json_extract(source_row_json, '$.source.sourcePath') AS checkout_path
           FROM requested JOIN served_report_rows ON machine_id = machine AND revision = ?2
             AND lower(json_extract(source_row_json, '$.source.vcs.repository.host')) = host
             AND lower(json_extract(source_row_json, '$.source.vcs.repository.ownerPath')) = repository
             AND json_extract(source_row_json, '$.source.vcs.branches[#-1].name') = ref
             AND json_extract(source_row_json, '$.source.sourcePath') IS NOT NULL
             AND {}
         ), ranked AS (
           SELECT *, ROW_NUMBER() OVER (PARTITION BY request_key ORDER BY checkout_path) AS rank FROM paths
         ) SELECT * FROM ranked WHERE rank <= ?3 ORDER BY request_key, rank",
        requested(&["request_key", "machine", "host", "repository", "ref", "thread_id"]),
        is_not_detached("machine_id", HARNESS, ID),
    );
    grouped(store, &sql, &wanted, &[&revision, &(MAX_CHILDREN + 1)])
}

/// The rows that a statement finds for what is wanted, which is its first parameter, by their `request_key`.
fn grouped(store: &Connection, sql: &str, wanted: &[Value], others: &[&dyn ToSql]) -> Result<Groups, StoreFailure> {
    let mut groups = Groups::new();
    if wanted.is_empty() {
        return Ok(groups);
    }
    let wanted = json_list(wanted)?;
    let params = std::iter::once(&wanted as &dyn ToSql).chain(others.iter().copied());
    let mut statement = store.prepare(sql)?;
    let mut rows = statement.query(params_from_iter(params))?;
    while let Some(row) = rows.next()? {
        let key: String = row.get("request_key")?;
        groups.entry(key).or_default().push(columns(row)?);
    }
    Ok(groups)
}
