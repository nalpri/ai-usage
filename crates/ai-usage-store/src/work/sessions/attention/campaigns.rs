//! A Desktop join keeps the first served row. A Codex family keeps its root and the five latest children.
use super::super::{MAX_ID, MAX_TEXT};
use super::{Registry, Selection, invalid};
use crate::work::{json_list, record::Record, requests::MAX_SESSIONS, threads::each_in};
use crate::{StoreError, StoreSnapshot};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::{is_longer, trimmed};
use jiff::tz::TimeZone;
use rusqlite::{OptionalExtension as _, params};
use std::collections::{HashMap, HashSet};

pub struct Row {
    pub campaign: Option<String>,
    pub id: String,
    pub project: String,
}
pub struct Member {
    pub id: String,
    pub machine: String,
    pub session: String,
    pub project: String,
    pub title: String,
    pub branch: Option<String>,
    pub checkout: Option<String>,
    pub parent: Option<String>,
    pub started: Option<Instant>,
    pub active: Option<Instant>,
}
pub struct Family {
    pub key: String,
    pub root: Member,
    pub children: Vec<Member>,
    pub count: usize,
}
impl Family {
    pub fn members(&self) -> impl Iterator<Item = &Member> {
        std::iter::once(&self.root).chain(&self.children)
    }
}

#[derive(Default)]
pub struct Report {
    pub revision: Option<String>,
    pub generated_at: Option<Instant>,
    pub joined: HashMap<(String, String), Row>,
    pub families: Vec<Family>,
    pub total: usize,
}

fn member(r: Record<'_>) -> Option<Member> {
    r.maybe_text("origin", 64)?;
    r.maybe_text("started", 64)?;
    let active = r.maybe("active_time", |r, n| {
        r.get(n)
            .as_i64()
            .filter(|v| v.unsigned_abs() <= crate::work::record::LARGEST_INTEGER)
    })?;
    Some(Member {
        id: r.named("row_id", MAX_ID)?,
        machine: r.named("machine_id", MAX_ID)?,
        session: r.named("session", MAX_ID)?,
        project: r.text("project_label", MAX_TEXT)?,
        title: r.text("title", MAX_TEXT)?,
        branch: r.maybe_text("branch", MAX_TEXT)?,
        checkout: r.maybe_text("checkout", MAX_TEXT)?,
        parent: r.maybe_named("parent", MAX_ID)?,
        started: r.instant("started"),
        active: active.and_then(Instant::from_ms),
    })
}

const MEMBERS: &str = "SELECT campaign_root,campaign_total_count,row_id,project_label,machine_id,origin,active_time,
 json_extract(source_row_json,'$.source.sourceSessionId') AS session,
 json_extract(source_row_json,'$.source.parentSourceSessionId') AS parent,
 json_extract(source_row_json,'$.source.sourcePath') AS checkout,
 json_extract(source_row_json,'$.source.vcs.branches[#-1].name') AS branch,
 json_extract(source_row_json,'$.sessionLabel') AS title,json_extract(source_row_json,'$.date') AS started
 FROM served_report_rows WHERE revision=?1 AND ordinal IN (
 SELECT ordinal FROM (SELECT ordinal FROM served_report_rows
                       WHERE revision=?1 AND campaign_key=?2 AND campaign_root=1 ORDER BY ordinal LIMIT 1)
 UNION ALL SELECT ordinal FROM (SELECT ordinal FROM served_report_rows
                       WHERE revision=?1 AND campaign_key=?2 AND campaign_root=0
                       ORDER BY active_time DESC,ordinal LIMIT 5))
 ORDER BY campaign_root DESC,active_time DESC,ordinal";

pub fn report(
    snapshot: &StoreSnapshot,
    registry: &Registry,
    machine: Option<&str>,
    selection: Selection<'_>,
    since: Instant,
    limit: usize,
    zone: &TimeZone,
) -> Result<Report, StoreError> {
    let mut ids = HashMap::<_, HashSet<_>>::new();
    for s in &registry.sessions {
        ids.entry(&s.machine_id).or_default().insert(&s.cli_session_id);
    }
    if ids.len() > 16 {
        return Err(StoreError::reading(
            "queryWorkAttention",
            snapshot.path(),
            invalid("too many machines in one Work read; pass machineId"),
        ));
    }
    let mut result = Report::default();
    let operation = if ids.is_empty() {
        "queryRecentServedHarnessSessions"
    } else {
        "querySessionRowsBySourceSessionIds"
    };
    snapshot.read(operation, |db| {
        let current = "SELECT revision, generated_at FROM served_report_current
                     JOIN served_report_revisions USING(revision) WHERE singleton=1 AND complete=1";
        let Some((revision, generated)) = db
            .query_row(current, [], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .optional()?
        else {
            return Ok(());
        };
        result.generated_at =
            ai_usage_domain::quota::instant::instant_ms_in(&generated, zone).and_then(Instant::from_ms);
        // Group by identity so duplicates cannot crowd another requested Session out.
        let join = "WITH matches AS (
                     SELECT row_id, campaign_key, project_label, ordinal,
                        json_extract(source_row_json,'$.source.sourceSessionId') AS session
                     FROM served_report_rows WHERE revision=? AND machine_id=?
                       AND json_extract(source_row_json,'$.source.harnessKey')='claude'
                       AND json_extract(source_row_json,'$.source.sourceSessionId') IN (SELECT value FROM json_each(?))
                       AND typeof(row_id)='text'
                  )
                  SELECT row_id,campaign_key,project_label,session,min(ordinal) FROM matches GROUP BY session";
        for (m, ids) in ids {
            for chunk in ids.into_iter().collect::<Vec<_>>().chunks(MAX_SESSIONS) {
                each_in(db, join, params![revision, m, json_list(chunk)?], zone, |c, z| {
                    let r = Record::of(c, z);
                    if let (Some(s), Some(id)) = (r.get("session").as_str(), r.get("row_id").as_str()) {
                        result.joined.insert(
                            (m.clone(), s.into()),
                            Row {
                                id: id.into(),
                                campaign: r.get("campaign_key").as_str().map(str::to_owned),
                                project: r.text("project_label", usize::MAX).unwrap_or_default(),
                            },
                        );
                    }
                    Ok(())
                })?;
            }
        }
        result.revision = Some(revision);
        Ok(())
    })?;
    snapshot.read("queryRecentServedHarnessSessions", |db| {
        if !(1..=200).contains(&limit)
            || !selection.valid()
            || machine.is_some_and(|s| trimmed(s).is_empty() || is_longer(s, MAX_ID))
        {
            return Err(invalid("Harness session family query is invalid or exceeds its budget"));
        }
        let Some(revision) = &result.revision else {
            return Ok(result);
        };
        let (filter, scope) = selection.filter(true);
        let scoped = if matches!(selection, Selection::All) {
            String::new()
        } else {
            format!(
                " AND campaign_key IN (SELECT campaign_key FROM served_report_rows
                                           WHERE revision=?1 AND {filter})"
            )
        };
        let on_machine = if machine.is_some() { "AND machine_id=?4" } else { "" };
        let sql = format!(
            "SELECT campaign_key,MAX(active_time) AS latest,COUNT(*) OVER() AS total
                         FROM served_report_rows WHERE revision=?1 AND active_time>=?3
                         {on_machine} AND campaign_key IS NOT NULL
                         AND json_extract(source_row_json,'$.source.harnessKey')='codex'{scoped}
                         GROUP BY campaign_key ORDER BY latest DESC,campaign_key LIMIT ?5"
        );
        let keys = each_in(
            db,
            &sql,
            params![revision, scope, since.ms(), machine, limit],
            zone,
            |c, _| {
                result.total = c["total"]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .unwrap_or_default();
                Ok(c["campaign_key"].as_str().map(str::to_owned))
            },
        )?;
        for key in keys.into_iter().flatten() {
            let rows = each_in(db, MEMBERS, params![revision, key], zone, |c, z| {
                let r = Record::of(c, z);
                Ok((r.bit("campaign_root"), r.count("campaign_total_count"), member(r)))
            })?;
            let mut rows = rows.into_iter();
            if let Some((Some(true), count, Some(root))) = rows.next() {
                let children = rows.filter_map(|(_, _, m)| m).collect();
                result.families.push(Family {
                    key,
                    root,
                    children,
                    count: count.and_then(|n| usize::try_from(n).ok()).unwrap_or_default(),
                });
            }
        }

        Ok(result)
    })
}
