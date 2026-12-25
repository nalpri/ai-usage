//! The Sessions that worked on the branches a task is linked to.

use ai_usage_domain::work_link::{SessionKey, canonical};
use ai_usage_domain::work_thread::LinkKind;
use rusqlite::{Connection, params};

use super::super::json_list;
use super::super::threads::{BRANCH_SESSION, ROOT_ROLES, invalid, is_not_detached};
use super::{MAX_OF_BRANCHES, Scope};
use crate::StoreFailure;

/// The keys of the newest Sessions of these branches, and whether there are more. Those of `linked`, which have a link of
/// their own, and those that the operator detached from the task are not among them.
pub(super) fn sessions(
    store: &Connection,
    task: &Scope<'_>,
    branches: &[&str],
    linked: &[&str],
) -> Result<(Vec<String>, bool), StoreFailure> {
    if branches.is_empty() {
        return Ok((Vec::new(), false));
    }
    let branches: Vec<_> = branches.iter().map(|key| canonical(LinkKind::Branch, key)).collect();
    let mut statement = store.prepare_cached(&format!(
        "SELECT {BRANCH_SESSION} AS session_key
         FROM work_session_branches sb, (SELECT ? AS thread_id) t
         WHERE sb.link_key IN (SELECT value FROM json_each(?)) AND sb.machine_id = ? AND sb.role IN {ROOT_ROLES}
           AND {}
         GROUP BY sb.machine_id, sb.harness, sb.session_id
         ORDER BY MIN(sb.started_at) DESC, session_key LIMIT ?",
        is_not_detached("t", BRANCH_SESSION)
    ))?;
    let most = MAX_OF_BRANCHES + linked.len() + 1;
    let found = statement.query_map(
        params![task.thread_id, json_list(&branches)?, task.machine_id, most],
        |row| row.get::<_, String>(0),
    )?;
    let mut keys = Vec::new();
    for key in found {
        let key = key?;
        if linked.contains(&key.as_str()) {
            continue;
        }
        if keys.len() == MAX_OF_BRANCHES {
            return Ok((keys, true));
        }
        if SessionKey::parse(&key).is_none() {
            return Err(invalid("branch session"));
        }
        keys.push(key);
    }
    Ok((keys, false))
}
