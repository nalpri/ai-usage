//! What the looks at pull requests found, in the store. The counterpart of the part of `work-fact-store.ts` in
//! `packages/usage-store` that is about them.
//!
//! The last looks at a pull request stay, and the last one that told something: a look that failed is seen beside what was
//! known before. No report shows any of it, so none of it makes another report.

mod known;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::{Checks, MAX_MILESTONES, PullRequest, PullRequestLook, Role, State};
use ai_usage_store::{StoreError, StoreFailure};
use rusqlite::{Connection, params};

use crate::StoreWriter;
use crate::desktop_sessions::json;
pub(crate) use known::last_head;
pub use known::{Declared, Linked, declared_in_both, desktop_links, reported_links, task_links, without_merged};

const IMPORT: &str = "importPullRequestObservations";
/// Looks that stay of one pull request.
const RETAINED: u32 = 5;

/// Stores looks at pull requests, no two at the same one, in one transaction. One that tells of more than can be stored
/// leaves everything as it is.
pub fn import_looks(writer: &mut StoreWriter, looks: &[PullRequestLook]) -> Result<(), StoreError> {
    let looks: Vec<_> = looks.iter().filter(|look| is_storable(look)).collect();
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

fn is_storable(look: &PullRequestLook) -> bool {
    let history = look.found.as_ref().ok().and_then(|found| found.history.as_ref());
    history.is_none_or(|history| history.items.len() <= MAX_MILESTONES)
}

/// Of two looks from one moment the first one stays.
fn insert(store: &Connection, look: &PullRequestLook) -> Result<(), StoreFailure> {
    let found = look.found.as_ref().ok();
    let of = |date: fn(&PullRequest) -> Option<Instant>| found.and_then(date).map(|at| at.to_string());
    let history = found.and_then(|found| found.history.as_ref()).map(json).transpose()?;
    store
        .prepare_cached(
            "INSERT OR IGNORE INTO pull_request_observations (
               machine_id, host, repository, number, observed_at, outcome, outcome_message, account_label,
               state, draft, review_decision, merged_at, updated_at, title, url, head_ref, base_ref, checks_rollup,
               discovery_role, mergeable, merge_state_status, created_at, closed_at, unresolved_review_threads,
               cross_repository, history
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?
        .execute(params![
            look.machine_id,
            look.link.host,
            look.link.repository,
            look.link.number,
            look.looked_at.to_string(),
            look.outcome(),
            look.message,
            look.login,
            found.map(|found| found.state).map(State::as_str),
            found.map(|found| found.is_draft),
            found.and_then(|found| found.review_decision.as_ref()),
            of(|found| found.merged_at),
            of(|found| Some(found.updated_at)),
            found.map(|found| &found.title),
            found.map(|found| &found.address),
            found.map(|found| &found.head),
            found.map(|found| &found.base),
            found.map(|found| found.checks).map(Checks::as_str),
            look.role.map(Role::as_str),
            found.and_then(|found| found.mergeable.as_ref()),
            found.and_then(|found| found.merge_state.as_ref()),
            of(|found| found.created_at),
            of(|found| found.closed_at),
            found.and_then(|found| found.unresolved_threads),
            found.and_then(|found| found.is_from_fork),
            history,
        ])?;
    Ok(())
}

fn retain(store: &Connection, look: &PullRequestLook) -> Result<(), StoreFailure> {
    store
        .prepare_cached(
            "DELETE FROM pull_request_observations
             WHERE machine_id = ?1 AND host = ?2 AND repository = ?3 AND number = ?4
               AND id NOT IN (
                 SELECT id FROM pull_request_observations
                 WHERE machine_id = ?1 AND host = ?2 AND repository = ?3 AND number = ?4
                 ORDER BY observed_at DESC, id DESC
                 LIMIT ?5
               )
               AND id NOT IN (
                 SELECT id FROM pull_request_observations
                 WHERE machine_id = ?1 AND host = ?2 AND repository = ?3 AND number = ?4 AND outcome = 'observed'
                 ORDER BY observed_at DESC, id DESC
                 LIMIT 1
               )",
        )?
        .execute(params![
            look.machine_id,
            look.link.host,
            look.link.repository,
            look.link.number,
            RETAINED
        ])?;
    Ok(())
}
