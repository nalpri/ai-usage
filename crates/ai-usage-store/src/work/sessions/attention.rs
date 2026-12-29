//! Registry pages and served campaigns for Work. Scope selects whole campaigns before the page is cut.
mod campaigns;
mod desktop;
pub use campaigns::{Family, Member, Report, Row, report};

use crate::work::{
    json_list,
    record::Record,
    requests::{MAX_SESSIONS, history},
    threads::each_in,
};
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use ai_usage_domain::desktop_session::{Declaration, DesktopSession, MAX_PATH, MAX_SHORT};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use jiff::tz::TimeZone;
use rusqlite::params;
use serde_json::json;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug)]
pub enum Selection<'a> {
    All,
    Project(&'a str),
    Checkouts(&'a [String]),
}

impl Selection<'_> {
    pub(in crate::work) fn valid(self) -> bool {
        match self {
            Self::All => true,
            Self::Project(s) => !trimmed(s).is_empty() && !s.contains(['/', '\0']) && !is_longer(s, MAX_SHORT),
            Self::Checkouts(paths) => {
                (1..=10).contains(&paths.len())
                    && paths
                        .iter()
                        .all(|p| p.starts_with('/') && !p.contains('\0') && !is_longer(p, MAX_PATH))
            }
        }
    }

    // ?2 holds the label or the literal directory names. A percent sign is part of a name.
    fn filter(self, served: bool) -> (String, String) {
        let path = "json_extract(source_row_json,'$.source.sourcePath')";
        match self {
            Self::All => ("?2 IS NOT NULL".into(), String::new()),
            Self::Project(label) => {
                let project = if served { path } else { "coalesce(origin_cwd,cwd)" };
                let fallback = if served {
                    format!(" OR ({project} IS NULL AND project_label=?2)")
                } else {
                    String::new()
                };
                (
                    format!(
                        "(rtrim({project},'/')=?2 OR substr(rtrim({project},'/'),-length(?2)-1)='/'||?2{fallback})"
                    ),
                    label.into(),
                )
            }
            Self::Checkouts(paths) => {
                let checkout = if served { path } else { "coalesce(worktree_path,cwd)" };
                let names: Vec<_> = paths.iter().map(|p| p.trim_end_matches('/')).collect();
                (
                    format!(
                        "(substr({checkout},1,1)='/' AND EXISTS (SELECT 1 FROM json_each(?2)
 WHERE rtrim({checkout},'/')=value OR substr(rtrim({checkout},'/'),1,length(value)+1)=value||'/'))"
                    ),
                    json!(names).to_string(),
                )
            }
        }
    }
}

#[derive(Default)]
pub struct Registry {
    pub sessions: Vec<DesktopSession>,
    pub stored: usize,
    pub skipped: u64,
    pub truncated: bool,
    pub page_cut: bool,
    pub collected_at: Option<Instant>,
    pub files_seen: u64,
    pub files_parsed: u64,
    pub unsupported: u64,
    pub history: HashMap<(String, String), Vec<Declaration>>,
}

fn invalid(message: &str) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::InvalidInput, message)
}

// Keep the leading index column searchable. The numbered parameters stay the same on both paths.
fn on_machine(machine: Option<&str>) -> &'static str {
    if machine.is_some() { "machine_id=?1 AND" } else { "" }
}

fn page_sql(machine: Option<&str>, filter: &str, pending: bool, parents: bool) -> String {
    // The plus keeps SQLite from the index of the order, with which it would read all Sessions of the machine.
    let (scope, activity) = if parents {
        (
            "desktop_session_id IN (SELECT value FROM json_each(?4))",
            "+last_activity_at",
        )
    } else {
        (filter, "last_activity_at")
    };
    let older = if pending {
        "AND last_activity_at < ?3 AND (status_category IN ('blocked','review_ready')
         OR declared_pull_requests_json <> '[]')"
    } else {
        ""
    };
    format!(
        "SELECT * FROM claude_desktop_sessions WHERE {} {scope} {older}
             ORDER BY {activity} DESC,id DESC LIMIT ?5",
        on_machine(machine)
    )
}

fn count_sql(machine: Option<&str>, filter: &str) -> String {
    format!(
        "SELECT count(*) FROM claude_desktop_sessions WHERE {} {filter}",
        on_machine(machine)
    )
}

fn collection_sql(machine: Option<&str>) -> &'static str {
    if machine.is_some() {
        "SELECT * FROM claude_desktop_collection_state WHERE machine_id=?1"
    } else {
        "SELECT * FROM claude_desktop_collection_state ORDER BY machine_id LIMIT 64"
    }
}

pub fn registry(
    snapshot: &StoreSnapshot,
    machine: Option<&str>,
    selection: Selection<'_>,
    zone: &TimeZone,
) -> Result<Registry, StoreError> {
    let mut registry = snapshot.read("queryClaudeDesktopSessions", |db| {
        if machine.is_some_and(|s| trimmed(s).is_empty()) || !selection.valid() {
            return Err(invalid("Claude Desktop session query bounds are invalid"));
        }
        let (filter, scope) = selection.filter(false);
        let mut result = Registry::default();
        let page = |before: Option<Instant>, parents: &[&str]| {
            let sql = page_sql(machine, &filter, before.is_some(), !parents.is_empty());
            let ids = if parents.is_empty() {
                None
            } else {
                Some(json_list(parents)?)
            };
            each_in(
                db,
                &sql,
                params![machine, scope, before.map(|i| i.to_string()), ids, MAX_SESSIONS + 1],
                zone,
                |c, z| Ok(desktop::observation(Record::of(c, z))),
            )
        };
        let recent = page(None, &[])?;
        result.truncated = recent.len() > MAX_SESSIONS;
        result.page_cut = result.truncated;
        let mut held = HashSet::new();
        let mut append = |result: &mut Registry, rows: Vec<Option<DesktopSession>>| {
            for row in rows.into_iter().take(MAX_SESSIONS) {
                if let Some(s) = row {
                    if held.insert((s.machine_id.clone(), s.desktop_session_id.clone())) {
                        result.sessions.push(s);
                    }
                } else {
                    result.skipped += 1;
                }
            }
        };
        append(&mut result, recent);
        if result.truncated
            && let Some(oldest) = result.sessions.last().map(|s| s.last_activity_at)
        {
            append(&mut result, page(Some(oldest), &[])?);
        }
        // Parents need not be recent or in the selected checkout.
        for _ in 0..8 {
            let known: HashSet<_> = result
                .sessions
                .iter()
                .map(|s| (&s.machine_id, &s.desktop_session_id))
                .collect();
            let mut seen = HashSet::new();
            let missing: Vec<_> = result
                .sessions
                .iter()
                .filter_map(|s| {
                    let id = &s.spawned_from.as_ref()?.session_id;
                    (!known.contains(&(&s.machine_id, id)) && seen.insert(id)).then_some(id.as_str())
                })
                .take(MAX_SESSIONS)
                .collect();
            if missing.is_empty() {
                break;
            }
            let n = result.sessions.len();
            let rows = page(None, &missing)?;
            append(&mut result, rows);
            if result.sessions.len() == n {
                break;
            }
        }
        let count = count_sql(machine, &filter);
        result.stored = db.query_row(&count, params![machine, scope], |row| row.get(0))?;
        Ok(result)
    })?;
    snapshot.read("queryClaudeDesktopCollectionState", |db| {
        let sql = collection_sql(machine);
        each_in(db, sql, rusqlite::params_from_iter(machine), zone, |c, z| {
            let r = Record::of(c, z);
            if let (Some(at), Some(seen), Some(parsed), Some(unsupported), Some(_)) = (
                r.instant("collected_at"),
                r.count("files_seen"),
                r.count("files_parsed"),
                r.count("unsupported"),
                r.count("rejected"),
            ) {
                registry.collected_at = registry.collected_at.max(Some(at));
                registry.files_seen += seen;
                registry.files_parsed += parsed;
                registry.unsupported += unsupported;
                registry.truncated |= r.bit("truncated") == Some(true);
            }
            Ok(())
        })?;
        Ok(())
    })?;
    Ok(registry)
}

impl Registry {
    pub fn read_history(
        &mut self,
        snapshot: &StoreSnapshot,
        machine: Option<&str>,
        zone: &TimeZone,
    ) -> Result<(), StoreError> {
        let mut seen = HashSet::new();
        let ids: Vec<_> = self
            .sessions
            .iter()
            .map(|s| s.desktop_session_id.as_str())
            .filter(|id| seen.insert(*id))
            .collect();
        for chunk in ids.chunks(MAX_SESSIONS) {
            let (declarations, skipped) = history(snapshot, machine, chunk, zone, |m, id| (m, id))?;
            self.history.extend(declarations);
            self.skipped += skipped;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{Selection, params};
    use rusqlite::Connection;

    #[test]
    fn checkout_paths_compare_literal_names_at_directory_boundaries() {
        let db = Connection::open_in_memory().unwrap();
        let paths = ["/a_%/".to_owned()];
        let (filter, scope) = Selection::Checkouts(&paths).filter(false);
        let sql = format!("SELECT {filter} FROM (SELECT ?1 AS cwd,NULL AS worktree_path)");
        for (cwd, expected) in [
            ("/a_%", true),
            ("/a_%/child", true),
            ("/a_%x", false),
            ("/abc", false),
            ("a_%", false),
        ] {
            assert_eq!(
                db.query_row(&sql, params![cwd, scope], |r| r.get::<_, bool>(0))
                    .unwrap(),
                expected
            );
        }
    }

    #[test]
    fn project_uses_the_origin_even_in_another_worktree() {
        let db = Connection::open_in_memory().unwrap();
        let (filter, scope) = Selection::Project("repo").filter(false);
        let sql = format!("SELECT {filter} FROM (SELECT ?1 AS origin_cwd,'/checkout/worktree' AS cwd)");
        for (origin, expected) in [("/team/repo/", true), ("repo", true), ("/team/notrepo", false)] {
            assert_eq!(
                db.query_row(&sql, params![origin, scope], |r| r.get::<_, bool>(0))
                    .unwrap(),
                expected
            );
        }
    }
}

#[cfg(test)]
mod plans {
    use super::{Selection, collection_sql, count_sql, page_sql};
    use crate::work::requests::history_sql;
    use rusqlite::{Connection, Params, params};

    fn machine_search(sql: &str, args: impl Params, table: &str) -> String {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../../../ai-usage-store-writer/src/schema/claude_desktop_sessions.sql"
        ))
        .unwrap();
        let mut query = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let steps = query
            .query_map(args, |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join("\n");
        assert!(!steps.contains(&format!("SCAN {table}")), "{steps}");
        assert!(
            steps.contains(&format!("SEARCH {table} USING ")) && steps.contains("machine_id=?"),
            "{steps}"
        );
        steps
    }

    #[test]
    fn machine_search_for_declaration_batches() {
        let machine = Some("desk");
        let plan = machine_search(
            &history_sql(machine),
            params![r#"["session"]"#, machine, 100],
            "claude_desktop_turn_declarations",
        );
        assert!(plan.contains("desktop_session_id=?"), "{plan}");
    }

    #[test]
    fn machine_search_for_registry_pages() {
        let machine = Some("desk");
        let (filter, scope) = Selection::All.filter(false);
        for (before, ids) in [(None, None), (Some("2026-01-01"), None), (None, Some(r#"["parent"]"#))] {
            let plan = machine_search(
                &page_sql(machine, &filter, before.is_some(), ids.is_some()),
                params![machine, scope, before, ids, 501],
                "claude_desktop_sessions",
            );
            let expected = if ids.is_some() {
                "desktop_session_id=?"
            } else {
                "idx_claude_desktop_sessions_activity"
            };
            assert!(plan.contains(expected), "{plan}");
            if before.is_some() {
                assert!(plan.contains("last_activity_at<?"), "{plan}");
            }
        }
    }

    #[test]
    fn machine_search_for_registry_count() {
        let machine = Some("desk");
        let (filter, scope) = Selection::All.filter(false);
        machine_search(
            &count_sql(machine, &filter),
            params![machine, scope],
            "claude_desktop_sessions",
        );
    }

    #[test]
    fn machine_search_for_collection_state() {
        let machine = Some("desk");
        machine_search(collection_sql(machine), [machine], "claude_desktop_collection_state");
    }
}
