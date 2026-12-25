//! What the looks at issues of Jira found, and what a run leaves for the next one, in the store. The counterpart of the
//! parts of `work-fact-store.ts` in `packages/usage-store` that are about them.
//!
//! The last looks at an issue stay, and the last one that told something: a look that failed is seen beside what was known
//! before. No report shows any of it, so none of it makes another report.

mod checkpoint;
mod known;

use ai_usage_domain::jira_issue::{Comment, IssueKey, IssueLook, comments_json};
use ai_usage_store::{StoreError, StoreFailure};
use rusqlite::{Connection, params};

use crate::StoreWriter;
pub use checkpoint::{Left, checkpoint, record_checkpoint};
pub use known::{Named, branch_issues, desktop_issues, last_looks, task_issues};

const IMPORT: &str = "importJiraIssueObservations";
/// Looks that stay of one issue.
const RETAINED: u32 = 5;

/// Stores looks at issues, no two at the same one, in one transaction. One with a comment whose name has no room, or that
/// has none, leaves everything as it is.
pub fn import_looks(writer: &mut StoreWriter, looks: &[IssueLook]) -> Result<(), StoreError> {
    let is_storable = |look: &&IssueLook| {
        let found = look.found.as_ref().ok();
        found.is_none_or(|found| found.comments.iter().all(Comment::is_storable))
    };
    let looks: Vec<_> = looks.iter().filter(is_storable).collect();
    writer.transaction(IMPORT, |store| {
        for look in &looks {
            insert(store, look)?;
        }
        // Only now, so that no row takes the number of one that was deleted meanwhile.
        for look in &looks {
            retain(store, look)?;
        }
        Ok(())
    })
}

/// Of two looks from one moment the first one stays.
fn insert(store: &Connection, look: &IssueLook) -> Result<(), StoreFailure> {
    let found = look.found.as_ref().ok();
    let status = found.and_then(|found| found.status.as_ref());
    let comments = found.map_or(&[][..], |found| &found.comments);
    let comments =
        comments_json(comments).map_err(|_| StoreFailure::corrupt("the comments of an issue cannot be written"))?;
    store
        .prepare_cached(
            "INSERT OR IGNORE INTO jira_issue_observations (
               machine_id, issue_key, observed_at, outcome, outcome_message, status, status_category, summary, updated_at,
               assignee_label, sprint, parent_key, comment_count, comments_json, url, handed_off
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![
            look.machine_id,
            look.key.as_str(),
            look.looked_at.to_string(),
            look.outcome(),
            look.message,
            status.map(|status| &status.name),
            status.map(|status| status.category.as_str()),
            found.and_then(|found| found.summary.as_ref()),
            found.and_then(|found| found.updated_at).map(|at| at.to_string()),
            found.and_then(|found| found.assignee.as_ref()),
            found.and_then(|found| found.sprint.as_ref()),
            found.and_then(|found| found.parent.as_ref()).map(IssueKey::as_str),
            found.and_then(|found| found.comment_count),
            comments,
            found.and_then(|found| found.address.as_ref()),
            found.and_then(|found| found.is_handed_off.then_some(1)),
        ])?;
    Ok(())
}

fn retain(store: &Connection, look: &IssueLook) -> Result<(), StoreFailure> {
    store
        .prepare_cached(
            "DELETE FROM jira_issue_observations
             WHERE machine_id = ?1 AND issue_key = ?2
               AND id NOT IN (
                 SELECT id FROM jira_issue_observations WHERE machine_id = ?1 AND issue_key = ?2
                 ORDER BY observed_at DESC, id DESC
                 LIMIT ?3
               )
               AND id NOT IN (
                 SELECT id FROM jira_issue_observations
                 WHERE machine_id = ?1 AND issue_key = ?2 AND outcome = 'observed'
                 ORDER BY observed_at DESC, id DESC
                 LIMIT 1
               )",
        )?
        .execute(params![look.machine_id, look.key.as_str(), RETAINED])?;
    Ok(())
}
