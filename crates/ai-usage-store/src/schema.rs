//! The version of the schema, and what a reader requires of it before it trusts a store.

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension as _};

use crate::error::{StoreErrorReason, StoreFailure};

pub const USAGE_STORE_SCHEMA_VERSION: i64 = 5;

/// The tables and indexes of the published reports, required word for word.
pub const SERVED_REPORT_SCHEMA: &str = include_str!("schema/served_report.sql");

/// The table that names this machine, required word for word.
const LOCAL_MACHINE_SCHEMA: &str = "
  CREATE TABLE usage_local_machine (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    machine_id TEXT NOT NULL CHECK (length(machine_id) > 0),
    machine_label TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
";

/// Tables every store of this version has. The other families came later under the same version: a read of one of them
/// has to say what their absence means.
const REQUIRED_TABLES: [&str; 14] = [
    "provider_quota_latest_heads",
    "provider_quota_observations",
    "provider_quota_streams",
    "served_report_current",
    "served_report_local_context",
    "served_report_revisions",
    "served_report_rows",
    "served_report_support",
    "served_session_model_filter_keys",
    "served_session_model_segments",
    "usage_machine_fleet_order",
    "usage_row_enrichments",
    "usage_rows",
    "usage_store_metadata",
];

const REQUIRED_QUOTA_COLUMNS: [(&str, &[&str]); 2] = [
    (
        "provider_quota_latest_heads",
        &[
            "provider_key",
            "machine_id",
            "account_scope_key",
            "observation_id",
            "confidence_rank",
            "first_observed_at",
        ],
    ),
    (
        "provider_quota_streams",
        &[
            "provider_key",
            "machine_id",
            "account_scope_key",
            "account_scope",
            "source_key",
        ],
    ),
];

/// The indexes the quota reads name. `None` is an expression, which has no column name.
const REQUIRED_QUOTA_INDEXES: [(&str, &[Option<&str>]); 14] = [
    (
        "idx_provider_quota_anchor_exact",
        &[PROVIDER, MACHINE, ACCOUNT, SOURCE, FIRST_OBSERVED, ID],
    ),
    (
        "idx_provider_quota_anchor_normalized",
        &[PROVIDER, MACHINE, None, SOURCE, FIRST_OBSERVED, ID],
    ),
    (
        "idx_provider_quota_heads_machine",
        &[MACHINE, CONFIDENCE, FIRST_OBSERVED, OBSERVATION],
    ),
    (
        "idx_provider_quota_heads_order",
        &[CONFIDENCE, FIRST_OBSERVED, OBSERVATION],
    ),
    (
        "idx_provider_quota_heads_provider",
        &[PROVIDER, CONFIDENCE, FIRST_OBSERVED, OBSERVATION],
    ),
    (
        "idx_provider_quota_heads_provider_machine",
        &[PROVIDER, MACHINE, CONFIDENCE, FIRST_OBSERVED, OBSERVATION],
    ),
    ("idx_provider_quota_range_account", &[ACCOUNT, FIRST_OBSERVED, ID]),
    ("idx_provider_quota_range_all", &[FIRST_OBSERVED, ID]),
    ("idx_provider_quota_range_machine", &[MACHINE, FIRST_OBSERVED, ID]),
    (
        "idx_provider_quota_range_machine_account",
        &[MACHINE, ACCOUNT, FIRST_OBSERVED, ID],
    ),
    ("idx_provider_quota_range_provider", &[PROVIDER, FIRST_OBSERVED, ID]),
    (
        "idx_provider_quota_range_provider_account",
        &[PROVIDER, ACCOUNT, FIRST_OBSERVED, ID],
    ),
    (
        "idx_provider_quota_range_provider_machine",
        &[PROVIDER, MACHINE, FIRST_OBSERVED, ID],
    ),
    (
        "idx_provider_quota_range_provider_machine_account",
        &[PROVIDER, MACHINE, ACCOUNT, FIRST_OBSERVED, ID],
    ),
];

const ACCOUNT: Option<&str> = Some("account_scope");
const CONFIDENCE: Option<&str> = Some("confidence_rank");
const FIRST_OBSERVED: Option<&str> = Some("first_observed_at");
const ID: Option<&str> = Some("id");
const MACHINE: Option<&str> = Some("machine_id");
const OBSERVATION: Option<&str> = Some("observation_id");
const PROVIDER: Option<&str> = Some("provider_key");
const SOURCE: Option<&str> = Some("source_key");

/// Refuses a store of another version, and one whose machine, published reports or quota projections a reader could
/// misread.
pub(crate) fn require_readable(connection: &Connection) -> Result<(), StoreFailure> {
    let version = version_of(connection)?;
    if version < USAGE_STORE_SCHEMA_VERSION {
        return Err(StoreFailure::stated(
            StoreErrorReason::SchemaTooOld,
            format!("Usage store schema {version} is older than required schema {USAGE_STORE_SCHEMA_VERSION}"),
        ));
    }
    refuse_newer(version)?;
    if !(has_exact_local_machine_schema(connection)? && has_exact_names(connection, "usage_local_machine")?) {
        return Err(StoreFailure::corrupt("The local machine projection schema is invalid."));
    }
    require_projections(connection)
}

pub fn version_of(connection: &Connection) -> Result<i64, rusqlite::Error> {
    connection.query_row("PRAGMA user_version", [], |row| row.get(0))
}

pub fn refuse_newer(version: i64) -> Result<(), StoreFailure> {
    if version <= USAGE_STORE_SCHEMA_VERSION {
        return Ok(());
    }
    Err(StoreFailure::stated(
        StoreErrorReason::SchemaTooNew,
        format!("Usage store schema {version} is newer than supported schema {USAGE_STORE_SCHEMA_VERSION}"),
    ))
}

/// Whether the table that names this machine is the one of this version.
pub fn has_exact_local_machine_schema(connection: &Connection) -> Result<bool, rusqlite::Error> {
    let stored = definition_of(connection, "usage_local_machine")?;
    Ok(stored.is_some_and(|sql| single_spaced(&sql) == single_spaced(LOCAL_MACHINE_SCHEMA)))
}

/// Whether the columns of a table, whose definition was found equal but for its case, have the case of ours too: every
/// name we give is in lower case.
fn has_exact_names(connection: &Connection, table: &str) -> Result<bool, rusqlite::Error> {
    let columns = columns_of(connection, table)?;
    Ok(!columns
        .iter()
        .any(|name| name.contains(|character: char| character.is_ascii_uppercase())))
}

/// Whether the store has a table of that name. A view does not count.
pub fn has_table(connection: &Connection, name: &str) -> Result<bool, rusqlite::Error> {
    connection
        .prepare_cached("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")?
        .exists([name])
}

/// The columns of a table in the order of its declaration, none when it is absent.
pub fn columns_of(connection: &Connection, table: &str) -> Result<Vec<String>, rusqlite::Error> {
    connection
        .prepare_cached("SELECT name FROM pragma_table_info(?) ORDER BY cid")?
        .query_map([table], |row| row.get(0))?
        .collect()
}

fn require_projections(connection: &Connection) -> Result<(), StoreFailure> {
    for table in REQUIRED_TABLES {
        if !has_table(connection, table)? {
            return Err(StoreFailure::corrupt(format!(
                "Usage store schema is missing required table {table}"
            )));
        }
    }
    for statement in SERVED_REPORT_SCHEMA.split_terminator(';') {
        let Some(name) = declared_name(statement) else {
            continue;
        };
        let stored = definition_of(connection, name)?;
        let is_exact = stored.is_some_and(|sql| tightened(&sql) == tightened(statement));
        if !(is_exact && has_exact_names(connection, name)?) {
            return Err(StoreFailure::corrupt(format!(
                "Usage store schema definition for {name} is incompatible"
            )));
        }
    }
    for (table, required) in REQUIRED_QUOTA_COLUMNS {
        let present: HashSet<String> = columns_of(connection, table)?.into_iter().collect();
        if let Some(column) = required.iter().find(|column| !present.contains(**column)) {
            return Err(StoreFailure::corrupt(format!(
                "Usage store schema is missing required column {table}.{column}"
            )));
        }
    }
    let mut indexed = connection.prepare("SELECT name FROM pragma_index_info(?) ORDER BY seqno")?;
    for (index, required) in REQUIRED_QUOTA_INDEXES {
        let present: Vec<Option<String>> = indexed
            .query_map([index], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        if !present.iter().map(Option::as_deref).eq(required.iter().copied()) {
            return Err(StoreFailure::corrupt(format!(
                "Usage store schema is missing required index {index}"
            )));
        }
    }
    Ok(())
}

/// The name in `CREATE TABLE IF NOT EXISTS <name> …` or `CREATE INDEX IF NOT EXISTS <name> …`.
fn declared_name(statement: &str) -> Option<&str> {
    let (_, declared) = statement.split_once(" IF NOT EXISTS ")?;
    declared.split_whitespace().next()
}

fn definition_of(connection: &Connection, name: &str) -> Result<Option<String>, rusqlite::Error> {
    let sql: Option<Option<String>> = connection
        .prepare_cached("SELECT sql FROM sqlite_schema WHERE name = ?")?
        .query_row([name], |row| row.get(0))
        .optional()?;
    Ok(sql.flatten())
}

/// A definition with the spaces and the case that mean nothing to SQLite made alike. To SQLite only ASCII has any: a
/// Kelvin sign is no `k`, and a no-break space is part of a name.
fn single_spaced(sql: &str) -> String {
    let words: Vec<&str> = sql.split_ascii_whitespace().collect();
    words.join(" ").to_ascii_lowercase()
}

/// A definition without `IF NOT EXISTS`, which SQLite does not keep, and without the spaces that change nothing.
fn tightened(sql: &str) -> String {
    let mut text = single_spaced(sql).replace("if not exists ", "");
    for (spaced, tight) in [(" (", "("), (" )", ")"), (" ,", ","), (", ", ","), ("( ", "(")] {
        text = text.replace(spaced, tight);
    }
    text
}
