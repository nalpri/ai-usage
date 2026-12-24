//! The schema of this version: making it in a new store, and bringing an older store to it.
//!
//! Every step runs in one transaction, in the order of the TypeScript application, and finds out by itself what there is
//! to do. So a store of any earlier version takes the same way, and a migration that stops at any point leaves the store
//! as it was. There is no way back: a newer store is refused.

mod executor_accounts;
mod rows;
mod steps;

use std::collections::HashSet;

use ai_usage_store::StoreFailure;
use ai_usage_store::schema::{
    USAGE_STORE_SCHEMA_VERSION, columns_of, has_exact_local_machine_schema, has_table, refuse_newer, version_of,
};
use jiff::Timestamp;
use rusqlite::{Connection, TransactionBehavior};

pub(crate) use steps::MAX_QUOTA_STREAMS;
use steps::{REQUIRED_CHECKS, RETIRED_INDEX, STEPS, Step};

/// What a store lacked before the first step.
struct Lacking {
    version: i64,
    are_quota_projections_missing: bool,
    is_skill_collection_state_missing: bool,
    is_any: bool,
}

/// Tables whose absence alone says that a store is older. They all came under a version that had been released.
const ADDED_TABLES: [&str; 32] = [
    "usage_store_metadata",
    "provider_quota_streams",
    "provider_quota_latest_heads",
    "skill_observations",
    "skill_observation_collection_state",
    "executor_observations",
    "pull_request_observations",
    "checkout_status_observations",
    "jira_issue_observations",
    "work_fact_run_state",
    "jira_sync_state",
    "claude_desktop_collection_state",
    "claude_desktop_sessions",
    "claude_desktop_turn_declarations",
    "codex_work_observations",
    "codex_work_collection_coverage",
    "session_launch_edge_sessions",
    "session_launch_edges",
    "review_attempts",
    "delegation_jobs",
    "delegation_evaluations",
    "delegation_qualifications",
    "work_threads",
    "work_thread_links",
    "work_thread_events",
    "work_thread_commands",
    "work_jira_intake",
    "work_thread_combinations",
    "work_session_branches",
    "work_session_branch_builds",
    "work_branch_reconciliation",
    "usage_row_source_turns",
];

impl Lacking {
    fn of(connection: &Connection) -> Result<Self, StoreFailure> {
        let version = version_of(connection)?;
        let is_missing = |table: &str| has_table(connection, table).map(|is_there| !is_there);
        let mut is_any = version < USAGE_STORE_SCHEMA_VERSION;
        for table in ADDED_TABLES {
            is_any |= is_missing(table)?;
        }
        Ok(Self {
            version,
            are_quota_projections_missing: is_missing("provider_quota_streams")?
                || is_missing("provider_quota_latest_heads")?,
            is_skill_collection_state_missing: is_missing("skill_observation_collection_state")?,
            is_any,
        })
    }
}

/// Brings the store to the schema of this version. `true` when that changed it.
///
/// A store that already has it is only read, so opening one does not wait for another writer.
///
/// `before_change` runs once, when a store that had tables was changed. It is the last thing before the commit, so another
/// connection still reads the store as it was. It is given the names of the steps that found work. When it fails, nothing
/// is changed.
pub(crate) fn migrate(
    connection: &mut Connection,
    now: Timestamp,
    before_change: impl FnOnce(&[&str]) -> Result<(), StoreFailure>,
) -> Result<bool, StoreFailure> {
    refuse_newer(version_of(connection)?)?;
    if is_current(connection)? {
        return Ok(false);
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    refuse_newer(version_of(&transaction)?)?;
    let had_tables = transaction
        .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table'")?
        .exists([])?;
    let lacking = Lacking::of(&transaction)?;
    let changed_by = run(&transaction, &STEPS, &lacking, now)?;
    transaction.pragma_update(None, "user_version", USAGE_STORE_SCHEMA_VERSION)?;
    let is_changed = lacking.is_any || !changed_by.is_empty();
    if is_changed && had_tables {
        before_change(&changed_by)?;
    }
    transaction.commit()?;
    Ok(is_changed)
}

/// Runs the steps, and gives the names of those that found work.
fn run(
    connection: &Connection,
    steps: &[(&'static str, Step)],
    lacking: &Lacking,
    now: Timestamp,
) -> Result<Vec<&'static str>, StoreFailure> {
    let mut changed_by = Vec::new();
    for (name, step) in steps {
        if step(connection, lacking, now)? {
            changed_by.push(*name);
        }
    }
    Ok(changed_by)
}

/// Whether the store has the version, every object and every column of a new store, and none of its rows waits for a
/// migration. The definitions may differ: an older store got some columns one by one.
fn is_current(connection: &Connection) -> Result<bool, StoreFailure> {
    if version_of(connection)? != USAGE_STORE_SCHEMA_VERSION {
        return Ok(false);
    }
    let new_store = Connection::open_in_memory()?;
    run(&new_store, &STEPS, &Lacking::of(&new_store)?, Timestamp::UNIX_EPOCH)?;
    let present = objects_of(connection)?;
    let expected = objects_of(&new_store)?;
    if !expected.is_subset(&present) || !has_exact_local_machine_schema(connection)? {
        return Ok(false);
    }
    for (_, table) in expected.iter().filter(|(kind, _)| kind == "table") {
        let columns: HashSet<String> = columns_of(connection, table)?.into_iter().collect();
        if columns_of(&new_store, table)?
            .iter()
            .any(|column| !columns.contains(column))
        {
            return Ok(false);
        }
    }
    for (table, check) in REQUIRED_CHECKS {
        if !steps::definition_of(connection, table)?.is_some_and(|definition| definition.contains(check)) {
            return Ok(false);
        }
    }
    let is_retired_index_there = present.contains(&("index".to_owned(), RETIRED_INDEX.to_owned()));
    Ok(!is_retired_index_there && metadata_of(&new_store)?.is_subset(&metadata_of(connection)?))
}

fn objects_of(connection: &Connection) -> Result<HashSet<(String, String)>, rusqlite::Error> {
    connection
        .prepare("SELECT type, name FROM sqlite_schema")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}

/// The keys of the metadata, each with whether its migration still has to run. The counters move with every import, and
/// only their presence matters. A key that is no text is none of ours.
fn metadata_of(connection: &Connection) -> Result<HashSet<(String, bool)>, rusqlite::Error> {
    connection
        .prepare("SELECT key, key LIKE 'migration.%' AND value = 0 FROM usage_store_metadata")?
        .query_map([], |row| {
            let key = row.get_ref(0)?.as_str().unwrap_or_default();
            Ok((key.to_owned(), row.get::<_, Option<bool>>(1)?.unwrap_or_default()))
        })?
        .collect()
}

#[cfg(test)]
mod tests;
