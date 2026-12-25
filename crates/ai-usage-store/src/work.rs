//! The Work view as the store holds it: the tasks of the operator, what each one is linked to, and what the sources say
//! of that. The counterpart of the `work-…-store.ts` and `work-thread-….ts` files of `packages/usage-store`.
//!
//! What the operator wrote is read or the read fails. What a source said is judged entry by entry: one that breaks a rule
//! is left out and counted.

pub mod facts;
mod record;
pub mod requests;
pub mod sessions;
pub mod threads;
pub mod tickets;

use rusqlite::Connection;

use crate::schema::has_table;
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

/// A list shows no more tasks at once.
pub const MAX_PAGE: usize = 100;

const TABLES: [&str; 9] = [
    "work_threads",
    "work_thread_links",
    "work_thread_events",
    "work_thread_commands",
    "work_jira_intake",
    "work_thread_combinations",
    "work_session_branches",
    "work_session_branch_builds",
    "work_branch_reconciliation",
];

/// Reads tasks. The engine adds their tables to a store that has none when it starts, so until then it is too old.
fn read<T>(
    snapshot: &StoreSnapshot,
    operation: &'static str,
    read: impl FnOnce(&Connection) -> Result<T, StoreFailure>,
) -> Result<T, StoreError> {
    snapshot.read(operation, |connection| {
        for table in TABLES {
            if !has_table(connection, table)? {
                return Err(not_upgraded());
            }
        }
        read(connection)
    })
}

fn not_upgraded() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::SchemaTooOld,
        "The engine must migrate the work thread tables before they can be read",
    )
}

/// A list for a statement that takes it as one JSON text.
pub fn json_list<T: serde::Serialize>(values: &[T]) -> Result<String, StoreFailure> {
    serde_json::to_string(values).map_err(|error| StoreFailure::corrupt(format!("A list cannot be written: {error}")))
}
