//! The Sessions of the report that a started client left. A client names its own session when it starts, and the report
//! has a row for it once that session was collected.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::executor::ExecutorHarness;
use rusqlite::{OptionalExtension as _, params};

use crate::work::json_list;
use crate::{StoreError, StoreSnapshot};

/// A session as its client names it.
#[derive(Clone, Copy, Debug)]
pub struct NativeSession<'a> {
    pub harness: ExecutorHarness,
    pub id: &'a str,
    pub machine: &'a str,
}

/// What the report calls the client.
const fn collected_as(harness: ExecutorHarness) -> &'static str {
    match harness {
        ExecutorHarness::ClaudeCode => "claude",
        ExecutorHarness::Codex => "codex",
    }
}

/// The row of each session in the served report, in the order of the sessions. `None` stays for one that has no row, and
/// for what was not started. The caller gives the sessions of one page.
pub fn row_ids(
    snapshot: &StoreSnapshot,
    sessions: &[Option<NativeSession<'_>>],
) -> Result<Vec<Option<String>>, StoreError> {
    snapshot.read("querySessionRowsBySourceSessionIds", |db| {
        let started: Vec<&NativeSession<'_>> = sessions.iter().flatten().collect();
        let revision: Option<String> = if started.is_empty() {
            None
        } else {
            let served = "SELECT revision FROM served_report_current JOIN served_report_revisions USING (revision)
                          WHERE singleton = 1 AND complete = 1";
            db.query_row(served, [], |row| row.get(0)).optional()?
        };
        let Some(revision) = revision else {
            return Ok(vec![None; sessions.len()]);
        };
        // No index has the ids that clients give, so every row of these machines is looked at, and only once.
        let machines: Vec<&str> = started.iter().map(|session| session.machine).collect();
        let clients: Vec<&str> = started.iter().map(|session| collected_as(session.harness)).collect();
        let ids: Vec<&str> = started.iter().map(|session| session.id).collect();
        let mut select = db.prepare(
            "SELECT row_id, machine_id, json_extract(source_row_json, '$.source.harnessKey'),
               json_extract(source_row_json, '$.source.sourceSessionId')
             FROM served_report_rows
             WHERE revision = ? AND machine_id IN (SELECT value FROM json_each(?))
               AND json_extract(source_row_json, '$.source.harnessKey') IN (SELECT value FROM json_each(?))
               AND json_extract(source_row_json, '$.source.sourceSessionId') IN (SELECT value FROM json_each(?))
             ORDER BY ordinal",
        )?;
        let mut rows = select.query(params![
            revision,
            json_list(&machines)?,
            json_list(&clients)?,
            json_list(&ids)?
        ])?;
        let key_of = |session: &NativeSession<'_>| {
            [session.machine, collected_as(session.harness), session.id].map(str::to_owned)
        };
        let wanted: HashSet<[String; 3]> = started.iter().map(|session| key_of(session)).collect();
        let mut found: HashMap<[String; 3], String> = HashMap::new();
        while let Some(row) = rows.next()? {
            let text = |index| row.get_ref(index).ok()?.as_str().ok().map(str::to_owned);
            if let (Some(id), Some(machine), Some(harness), Some(session)) = (text(0), text(1), text(2), text(3)) {
                let key = [machine, harness, session];
                // Another session may have the id of one and the client of another. Of two rows of one session, the last
                // one stays.
                if wanted.contains(&key) {
                    found.insert(key, id);
                }
            }
        }
        let row_of = |session: &NativeSession<'_>| found.get(&key_of(session)).cloned();
        Ok(sessions
            .iter()
            .map(|session| session.as_ref().and_then(row_of))
            .collect())
    })
}
