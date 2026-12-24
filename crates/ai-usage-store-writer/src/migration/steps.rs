//! The steps of the migration. The names are those of the TypeScript application: they are part of the digest that
//! counts how often the same migration was tried.

use std::collections::HashSet;

use ai_usage_store::schema::{SERVED_REPORT_SCHEMA, columns_of, has_exact_local_machine_schema, has_table};
use ai_usage_store::{StoreErrorReason, StoreFailure};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension as _};

use super::{Lacking, executor_accounts, rows};

/// Changes what it finds to change, and says whether it found something that [`Lacking`] does not tell.
pub(super) type Step = fn(&Connection, &Lacking, Timestamp) -> Result<bool, StoreFailure>;

/// More quota streams than this cannot be read back, so a store may not hold them.
pub(crate) const MAX_QUOTA_STREAMS: u32 = 10_000;

/// The order matters: some steps need the columns that an earlier one adds.
pub(super) const STEPS: [(&str, Step); 23] = [
    ("createBaseSchema", |store, _, _| {
        create(store, include_str!("../schema/base.sql"))
    }),
    ("migrateWorkFactFamily", |store, _, _| work_facts(store)),
    ("createWorkThreadTables", |store, _, _| {
        create(store, include_str!("../schema/work_threads.sql"))
    }),
    ("migrateExecutorObservations", |store, _, _| {
        executor_observations(store)
    }),
    ("migrateReviewAttempts", |store, _, _| review_attempts(store)),
    ("migrateDelegation", |store, _, _| delegation(store)),
    ("createClaudeDesktopSessionTables", |store, _, _| {
        create(store, include_str!("../schema/claude_desktop_sessions.sql"))
    }),
    ("createCodexWorkTables", |store, _, _| {
        create(store, include_str!("../schema/codex_work.sql"))
    }),
    ("createSessionLaunchEdgeTables", |store, _, _| {
        create(store, include_str!("../schema/session_launch_edges.sql"))
    }),
    ("migrateSourceTurnRecords", |store, _, _| source_turns(store)),
    ("addClaudeDesktopMessageTime", |store, _, _| {
        add_columns(store, "claude_desktop_sessions", &[("latest_user_frame_at", "TEXT")])
    }),
    ("dropReplicationOutbox", drop_replication_outbox),
    ("createServedReportTables", |store, _, _| {
        create(store, SERVED_REPORT_SCHEMA)
    }),
    ("assertLocalMachineProjection", |store, _, _| {
        require_local_machine(store)
    }),
    ("addProviderQuotaResetCredits", |store, _, _| {
        add_columns(store, "provider_quota_observations", &[("reset_credits_json", "TEXT")])
    }),
    ("backfillProviderQuotaReadProjections", quota_projections),
    ("addUsageRowColumns", |store, _, _| {
        add_columns(
            store,
            "usage_rows",
            &[
                (
                    "source_authority",
                    "TEXT NOT NULL DEFAULT 'portable-opaque' CHECK (source_authority IN ('local-observed', \
                     'portable-opaque'))",
                ),
                ("machine_label", "TEXT NOT NULL DEFAULT ''"),
                (
                    "fleet_metadata_valid",
                    "INTEGER NOT NULL DEFAULT 0 CHECK (fleet_metadata_valid IN (0, 1))",
                ),
            ],
        )
    }),
    ("backfillSkillObservationCollectionState", skill_collection_state),
    ("createMachineFleetInvalidation", |store, _, _| {
        create(store, include_str!("../schema/machine_fleet_invalidation.sql"))
    }),
    ("migrateMergeRowsToVcs", |store, _, now| rows::to_vcs(store, now)),
    ("migrateRtkContributions", |store, _, now| rows::rtk_savings(store, now)),
    ("migrateMachineFleetMetadata", |store, _, _| rows::fleet_metadata(store)),
    ("migrateMachineFleetOrder", |store, _, _| rows::fleet_order(store)),
];

const WORK_FACT_RUN_STATE: &str = include_str!("../schema/work_fact_run_state.sql");
const REVIEW_ATTEMPTS: &str = include_str!("../schema/review_attempts.sql");
const REVIEW_ATTEMPTS_TARGET: &str = include_str!("../schema/review_attempts_target.sql");

/// Checks that came to a table after its first version. SQLite cannot add one, so the table is made again.
pub(super) const REQUIRED_CHECKS: [(&str, &str); 2] = [RUN_STATE_CHECK, RELEASE_EVIDENCE_CHECK];
const RUN_STATE_CHECK: (&str, &str) = (
    "work_fact_run_state",
    "CHECK (outcome_code IS NULL OR outcome_code = 'unauthenticated')",
);
const RELEASE_EVIDENCE_CHECK: (&str, &str) = (
    "review_attempts",
    "('process-absent', 'outcome-recorded-late', 'recorded-before-reservations', 'operator-declared-ended')",
);

/// The index that [`review_attempts_reserved.sql`](../schema/review_attempts_reserved.sql) took the place of.
pub(super) const RETIRED_INDEX: &str = "idx_review_attempts_live_identity";
const RESERVED_INDEX: &str = "idx_review_attempts_reserved_identity";

/// Makes what is missing. [`Lacking`] tells whether there was any.
fn create(store: &Connection, statements: &str) -> Result<bool, StoreFailure> {
    store.execute_batch(statements)?;
    Ok(false)
}

fn work_facts(store: &Connection) -> Result<bool, StoreFailure> {
    create(store, include_str!("../schema/work_facts.sql"))?;
    create(store, WORK_FACT_RUN_STATE)?;
    let mut is_changed = false;
    for (table, columns) in [
        (
            "pull_request_observations",
            &[
                ("discovery_role", "TEXT"),
                ("mergeable", "TEXT"),
                ("merge_state_status", "TEXT"),
                ("created_at", "TEXT"),
                ("closed_at", "TEXT"),
                ("unresolved_review_threads", "INTEGER"),
                ("cross_repository", "INTEGER"),
                ("history", "TEXT"),
            ][..],
        ),
        ("checkout_status_observations", &[("counts_changed_at", "TEXT")]),
        ("jira_issue_observations", &[("url", "TEXT"), ("handed_off", "INTEGER")]),
        ("work_fact_run_state", &[("outcome_code", "TEXT")]),
    ] {
        is_changed |= add_columns(store, table, columns)?;
    }
    // A row with a code that no version writes is lost: kept without its code, it would pass for a good one.
    let is_kept = "WHERE (outcome_code IS NULL OR outcome_code = 'unauthenticated')";
    is_changed |= make_again_for(store, RUN_STATE_CHECK, WORK_FACT_RUN_STATE, is_kept)?;
    Ok(is_changed)
}

fn executor_observations(store: &Connection) -> Result<bool, StoreFailure> {
    let columns = [("auth_method", "TEXT"), ("account_fingerprint", "TEXT")];
    let are_columns_added = add_columns(store, "executor_observations", &columns)?;
    // It reads the columns.
    let is_table_added = executor_accounts::create(store)?;
    Ok(are_columns_added || is_table_added)
}

fn review_attempts(store: &Connection) -> Result<bool, StoreFailure> {
    create(store, REVIEW_ATTEMPTS)?;
    create(store, REVIEW_ATTEMPTS_TARGET)?;
    let had_reservations = columns_of(store, "review_attempts")?
        .iter()
        .any(|name| name == "released_at");
    let release_evidence = format!(
        "TEXT CHECK (release_evidence IS NULL OR release_evidence IN {})",
        RELEASE_EVIDENCE_CHECK.1
    );
    let mut is_changed = add_columns(
        store,
        "review_attempts",
        &[
            ("launch_session_id", "TEXT"),
            ("released_at", "TEXT"),
            ("release_evidence", &release_evidence),
            ("scope_json", "TEXT"),
            ("guarantee_json", "TEXT"),
            ("base_sha", "TEXT"),
            ("head_sha", "TEXT"),
            ("native_turn_id", "TEXT"),
            ("stop_requested_at", "TEXT"),
            ("stop_confirmed_at", "TEXT"),
        ],
    )?;
    if !had_reservations {
        // A lost attempt held nothing in the first version, so it does not begin to now.
        store.execute(
            "UPDATE review_attempts
             SET released_at = COALESCE(ended_at, updated_at), release_evidence = 'recorded-before-reservations'
             WHERE state = 'lost' AND released_at IS NULL",
            [],
        )?;
    }
    if make_again_for(store, RELEASE_EVIDENCE_CHECK, REVIEW_ATTEMPTS, "")? {
        create(store, REVIEW_ATTEMPTS_TARGET)?;
        is_changed = true;
    }
    if has_index(store, RETIRED_INDEX)? {
        store.execute_batch(&format!("DROP INDEX {RETIRED_INDEX}"))?;
        is_changed = true;
    }
    if !has_index(store, RESERVED_INDEX)? {
        store.execute_batch(include_str!("../schema/review_attempts_reserved.sql"))?;
        is_changed = true;
    }
    Ok(is_changed)
}

fn delegation(store: &Connection) -> Result<bool, StoreFailure> {
    let mut is_missing = false;
    for table in ["delegation_jobs", "delegation_evaluations", "delegation_qualifications"] {
        is_missing |= !has_table(store, table)?;
    }
    create(store, include_str!("../schema/delegation.sql"))?;
    Ok(is_missing)
}

fn source_turns(store: &Connection) -> Result<bool, StoreFailure> {
    if has_table(store, "usage_row_source_turns")? {
        return Ok(false);
    }
    create(store, include_str!("../schema/source_turns.sql"))?;
    Ok(true)
}

/// Version 4 queued rows for another machine. Nothing sends them any more.
fn drop_replication_outbox(store: &Connection, lacking: &Lacking, _: Timestamp) -> Result<bool, StoreFailure> {
    if lacking.version < 5 {
        store.execute_batch(
            "DROP INDEX IF EXISTS idx_replication_outbox_ready;
             DROP INDEX IF EXISTS idx_replication_outbox_fact_history;
             DROP TABLE IF EXISTS replication_outbox_events;
             DROP TABLE IF EXISTS replication_outbox_state;",
        )?;
    }
    Ok(false)
}

fn require_local_machine(store: &Connection) -> Result<bool, StoreFailure> {
    if has_exact_local_machine_schema(store)? {
        return Ok(false);
    }
    Err(refused("The local machine projection schema is incompatible."))
}

fn quota_projections(store: &Connection, lacking: &Lacking, _: Timestamp) -> Result<bool, StoreFailure> {
    if !lacking.are_quota_projections_missing {
        return Ok(false);
    }
    store.execute_batch(include_str!("../schema/backfill_quota_projections.sql"))?;
    let streams: u32 = store.query_row(
        "SELECT COUNT(*) FROM (SELECT 1 FROM provider_quota_streams LIMIT ?)",
        [MAX_QUOTA_STREAMS + 1],
        |row| row.get(0),
    )?;
    if streams > MAX_QUOTA_STREAMS {
        return Err(refused(format!(
            "Provider quota history exceeds its {MAX_QUOTA_STREAMS}-stream read budget"
        )));
    }
    Ok(false)
}

/// Observations from before their completeness was recorded are marked incomplete, until the next collection says better.
fn skill_collection_state(store: &Connection, lacking: &Lacking, now: Timestamp) -> Result<bool, StoreFailure> {
    if !lacking.is_skill_collection_state_missing {
        return Ok(false);
    }
    let marked = store.execute(
        "INSERT INTO skill_observation_collection_state (
           machine_id, harness_key, invocation_truncated, invocation_rejected, exposure_truncated, exposure_rejected,
           collected_at
         )
         SELECT machine_id, harness_key, 1, 0, 0, 0, ?
         FROM (
           SELECT origin_machine_id AS machine_id, harness_key
           FROM usage_rows
           WHERE source_authority = 'local-observed' AND harness_key IN ('claude', 'codex', 'opencode')
           GROUP BY origin_machine_id, harness_key
           UNION
           SELECT machine_id, harness_key
           FROM skill_observations
           WHERE harness_key IN ('claude', 'codex', 'opencode')
           GROUP BY machine_id, harness_key
         )",
        [format!("{now:.3}")],
    )?;
    if marked > 0 {
        rows::advance_generation(store)?;
    }
    Ok(false)
}

/// Adds the columns that the table does not have, in this order.
fn add_columns(store: &Connection, table: &str, columns: &[(&str, &str)]) -> Result<bool, StoreFailure> {
    let present: HashSet<String> = columns_of(store, table)?.into_iter().collect();
    let mut is_changed = false;
    for (name, definition) in columns {
        if !present.contains(*name) {
            store.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {name} {definition}"))?;
            is_changed = true;
        }
    }
    Ok(is_changed)
}

/// Makes a table again when its definition lacks a check, and copies the rows that `is_kept` selects. Its indexes go with
/// the old one.
fn make_again_for(
    store: &Connection,
    (table, check): (&str, &str),
    definition: &str,
    is_kept: &str,
) -> Result<bool, StoreFailure> {
    if definition_of(store, table)?.is_none_or(|stored| stored.contains(check)) {
        return Ok(false);
    }
    let rebuilt = format!("{table}_rebuilt");
    let definition = definition.replacen(
        &format!("CREATE TABLE IF NOT EXISTS {table} "),
        &format!("CREATE TABLE {rebuilt} "),
        1,
    );
    store.execute_batch(&format!("DROP TABLE IF EXISTS {rebuilt}; {definition}"))?;
    let names = columns_of(store, &rebuilt)?.join(", ");
    store.execute_batch(&format!(
        "INSERT INTO {rebuilt} ({names}) SELECT {names} FROM {table} {is_kept};
         DROP TABLE {table};
         ALTER TABLE {rebuilt} RENAME TO {table};"
    ))?;
    Ok(true)
}

/// The statement that made a table, as SQLite keeps it.
pub(super) fn definition_of(store: &Connection, table: &str) -> Result<Option<String>, rusqlite::Error> {
    store
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?",
            [table],
            |row| row.get(0),
        )
        .optional()
}

fn has_index(store: &Connection, name: &str) -> Result<bool, rusqlite::Error> {
    store
        .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = ?")?
        .exists([name])
}

fn refused(message: impl Into<String>) -> StoreFailure {
    StoreFailure::stated(StoreErrorReason::MigrationFailure, message)
}
