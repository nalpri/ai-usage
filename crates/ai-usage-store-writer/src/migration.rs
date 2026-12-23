//! The schema of this version: making it in a new store, and recognising a store that has it.

use std::collections::HashSet;

use ai_usage_store::schema::{
    SERVED_REPORT_SCHEMA, USAGE_STORE_SCHEMA_VERSION, columns_of, has_exact_local_machine_schema, refuse_newer,
    version_of,
};
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::{Connection, TransactionBehavior};

/// More quota streams than this cannot be read back, so a store may not hold them.
pub(crate) const MAX_QUOTA_STREAMS: u32 = 10_000;

/// What makes a new store, in the order of the TypeScript store, so that both hold the same objects in the same order.
const SCHEMA: [&str; 13] = [
    include_str!("schema/base.sql"),
    include_str!("schema/work_facts.sql"),
    include_str!("schema/work_threads.sql"),
    include_str!("schema/executor_account_changes.sql"),
    include_str!("schema/review_attempts.sql"),
    include_str!("schema/review_attempts_reserved.sql"),
    include_str!("schema/delegation.sql"),
    include_str!("schema/claude_desktop_sessions.sql"),
    include_str!("schema/codex_work.sql"),
    include_str!("schema/session_launch_edges.sql"),
    include_str!("schema/source_turns.sql"),
    SERVED_REPORT_SCHEMA,
    include_str!("schema/machine_fleet_invalidation.sql"),
];

/// Checks that came to a table after its first version, under the same names.
const REQUIRED_CHECKS: [(&str, &str); 2] = [
    (
        "work_fact_run_state",
        "CHECK (outcome_code IS NULL OR outcome_code = 'unauthenticated')",
    ),
    (
        "review_attempts",
        "('process-absent', 'outcome-recorded-late', 'recorded-before-reservations', 'operator-declared-ended')",
    ),
];

/// The index [`review_attempts_reserved.sql`](schema/review_attempts_reserved.sql) took the place of.
const RETIRED_INDEX: &str = "idx_review_attempts_live_identity";

/// Brings the store to the schema of this version. `true` when it made it.
///
/// A store that already has it is only read, so opening one does not wait for another writer.
pub(crate) fn migrate(connection: &mut Connection) -> Result<bool, StoreFailure> {
    refuse_newer(version_of(connection)?)?;
    if is_current(connection)? {
        return Ok(false);
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if is_current(&transaction)? {
        // Another process made it in the meantime.
        return Ok(false);
    }
    if transaction
        .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table'")?
        .exists([])?
    {
        return Err(StoreFailure::stated(
            StoreErrorReason::MigrationFailure,
            "The usage store needs a migration that this program cannot make yet. Open it once with the TypeScript \
             application.",
        ));
    }
    create(&transaction)?;
    transaction.commit()?;
    Ok(true)
}

fn create(connection: &Connection) -> Result<(), rusqlite::Error> {
    for statements in SCHEMA {
        connection.execute_batch(statements)?;
    }
    // A new store has no row that an older version wrote.
    connection.execute(
        "UPDATE usage_store_metadata SET value = 1 WHERE key LIKE 'migration.%'",
        [],
    )?;
    connection.pragma_update(None, "user_version", USAGE_STORE_SCHEMA_VERSION)
}

/// Whether the store has the version, every object and every column of a new store, and none of its rows waits for a
/// migration. The definitions may differ: an older store got some columns one by one.
fn is_current(connection: &Connection) -> Result<bool, rusqlite::Error> {
    if version_of(connection)? != USAGE_STORE_SCHEMA_VERSION {
        return Ok(false);
    }
    let new_store = Connection::open_in_memory()?;
    create(&new_store)?;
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
        let definition: String =
            connection.query_row("SELECT sql FROM sqlite_schema WHERE name = ?", [table], |row| {
                row.get(0)
            })?;
        if !definition.contains(check) {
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
/// only their presence matters.
fn metadata_of(connection: &Connection) -> Result<HashSet<(String, bool)>, rusqlite::Error> {
    connection
        .prepare("SELECT key, key LIKE 'migration.%' AND value = 0 FROM usage_store_metadata")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}
