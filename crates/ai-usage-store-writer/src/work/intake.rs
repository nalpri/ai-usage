//! Which issues of Jira the login has. That makes no task of them: the operator chooses on the page of Work what to
//! follow. The counterpart of `recordJiraIntake` in `packages/usage-store/src/work-thread-jira-intake.ts`.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::jira_issue::IssueKey;
use ai_usage_store::StoreError;
use jiff::Timestamp;
use rusqlite::params;

use crate::StoreWriter;

const NOTE: &str = "recordJiraIntake";

/// Notes that the login has these. Only when they are all of them, the others are not its own any more.
pub fn note_assigned(
    writer: &mut StoreWriter,
    machine_id: &str,
    keys: &[IssueKey],
    are_all: bool,
    now: Timestamp,
) -> Result<(), StoreError> {
    let now = Instant::from(now).to_string();
    let links: Vec<String> = keys.iter().map(IssueKey::link).collect();
    writer.transaction(NOTE, |store| {
        let mut assign = store.prepare_cached(
            "INSERT INTO work_jira_intake (machine_id, link_key, first_seen_at, assigned, assigned_at)
             VALUES (?1, ?2, ?3, 1, ?3)
             ON CONFLICT (machine_id, link_key) DO UPDATE SET assigned = 1, assigned_at = excluded.assigned_at",
        )?;
        for link in &links {
            assign.execute([machine_id, link, &now])?;
        }
        if are_all {
            store.execute(
                "UPDATE work_jira_intake SET assigned = 0 WHERE machine_id = ? AND assigned = 1
                   AND link_key NOT IN (SELECT value FROM json_each(?))",
                params![machine_id, serde_json::Value::from(links.clone()).to_string()],
            )?;
        }
        Ok(())
    })
}
