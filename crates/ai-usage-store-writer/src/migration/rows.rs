//! The steps that read the usage rows. Each runs once in the life of a store: a marker in its metadata says so.
//!
//! A row that breaks a rule is left as it is. A later version may read it.

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_store::StoreFailure;
use ai_usage_store::quota_observation::instant_ms;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::UsageRow;
use jiff::Timestamp;
use rusqlite::types::{Value, ValueRef};
use rusqlite::{Connection, params};

use crate::fleet_order;

const RTK_SOURCE: &str = "rtk.savings";
const RTK_SCHEMA_VERSION: i64 = 1;

/// Gives the rows from before the source control context the digests of today.
pub(super) fn to_vcs(store: &Connection, now: Timestamp) -> Result<bool, StoreFailure> {
    once(store, "migration.merge-row-v3-vcs", || {
        let order = TextOrder::new()?;
        let now = format!("{now:.3}");
        let mut is_active_changed = false;
        let mut select = store.prepare(
            "SELECT row_json, row_key, source_fingerprint, content_hash, status FROM usage_rows WHERE rowid = ?",
        )?;
        let mut update = store.prepare(
            "UPDATE usage_rows SET source_fingerprint = ?, content_hash = ?, row_json = ?, updated_at = ? WHERE rowid = ?",
        )?;
        for id in row_ids(store)? {
            let row = select.query_row([id], |columns| {
                let row = text_of(columns.get_ref(0)?).and_then(|json| UsageRow::parse_before_vcs(json, &order));
                let Some(row) = row else {
                    return Ok(None);
                };
                let found = &row.found;
                let mut is_the_same = true;
                for (column, text) in [
                    (1, found.row_key()),
                    (2, found.source_fingerprint()),
                    (3, found.content_hash()),
                    (4, found.status()),
                ] {
                    is_the_same &= text_of(columns.get_ref(column)?) == Some(text);
                }
                Ok(is_the_same.then_some(row))
            })?;
            if let Some(row) = row {
                let migrated = row.migrated;
                update.execute(params![
                    migrated.source_fingerprint,
                    migrated.content_hash,
                    migrated.json,
                    now,
                    id
                ])?;
                is_active_changed |= row.found.status() == "active";
            }
        }
        if is_active_changed {
            advance_generation(store)?;
        }
        Ok(())
    })
}

/// Copies what RTK saved from the rows to the table that holds it since.
pub(super) fn rtk_savings(store: &Connection, now: Timestamp) -> Result<bool, StoreFailure> {
    once(store, "migration.rtk-contributions-v1", || {
        let order = TextOrder::new()?;
        let now = format!("{now:.3}");
        let mut select = store.prepare("SELECT row_json, row_key FROM usage_rows WHERE rowid = ?")?;
        let mut insert = store.prepare(
            "INSERT OR IGNORE INTO usage_row_enrichments (
               row_key, source_id, schema_version, content_hash, payload_json, first_seen_at, last_seen_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6)",
        )?;
        for id in row_ids(store)? {
            let (savings, key) = select.query_row([id], |columns| {
                let row = text_of(columns.get_ref(0)?).and_then(|json| UsageRow::parse(json, &order));
                Ok((row.and_then(|row| row.rtk_savings()), key_of(columns.get_ref(1)?)))
            })?;
            if let Some(savings) = savings {
                debug_assert_eq!(savings.content_hash, sha256_hex(&savings.json));
                insert.execute(params![
                    key,
                    RTK_SOURCE,
                    RTK_SCHEMA_VERSION,
                    savings.content_hash,
                    savings.json,
                    now
                ])?;
            }
        }
        Ok(())
    })
}

/// Copies the name of its machine out of each row, for the rows whose columns say what the row says.
pub(super) fn fleet_metadata(store: &Connection) -> Result<bool, StoreFailure> {
    once(store, "migration.machine-fleet-metadata-v1", || {
        let order = TextOrder::new()?;
        let mut select = store.prepare(
            "SELECT row_json, origin_machine_id, status, active_date, last_seen_at, row_key FROM usage_rows WHERE rowid = ?",
        )?;
        let mut update =
            store.prepare("UPDATE usage_rows SET machine_label = ?, fleet_metadata_valid = ? WHERE row_key = ?")?;
        for id in row_ids(store)? {
            let (name, key) = select.query_row([id], |columns| {
                let key = key_of(columns.get_ref(5)?);
                let row = text_of(columns.get_ref(0)?).and_then(|json| UsageRow::parse(json, &order));
                let Some(row) = row else {
                    return Ok((None, key));
                };
                let is_the_same = text_of(columns.get_ref(1)?) == Some(row.machine_id())
                    && text_of(columns.get_ref(2)?) == Some(row.status())
                    && columns.get_ref(3)? == row.active_date().map_or(ValueRef::Null, ValueRef::from)
                    && text_of(columns.get_ref(4)?).and_then(instant_ms).is_some();
                Ok((is_the_same.then(|| row.machine_name()), key))
            })?;
            // A row without a key is found by none, and stays as it is.
            update.execute(params![name.as_deref().unwrap_or_default(), name.is_some(), key])?;
        }
        Ok(())
    })
}

pub(super) fn fleet_order(store: &Connection) -> Result<bool, StoreFailure> {
    once(store, "migration.machine-fleet-order-v1", || {
        fleet_order::rebuild(store)
    })
}

/// Tells the readers that the rows changed.
pub(super) fn advance_generation(store: &Connection) -> Result<(), rusqlite::Error> {
    store
        .execute(
            "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'",
            [],
        )
        .map(drop)
}

/// Runs a migration of rows that the store has not had yet, and marks it.
fn once(
    store: &Connection,
    marker: &str,
    migrate: impl FnOnce() -> Result<(), StoreFailure>,
) -> Result<bool, StoreFailure> {
    let is_waiting: bool = store.query_row(
        "SELECT value = 0 FROM usage_store_metadata WHERE key = ?",
        [marker],
        |row| row.get(0),
    )?;
    if is_waiting {
        migrate()?;
        store.execute("UPDATE usage_store_metadata SET value = 1 WHERE key = ?", [marker])?;
    }
    Ok(is_waiting)
}

/// One row is read at a time: a store holds tens of thousands, and some are large.
fn row_ids(store: &Connection) -> Result<Vec<i64>, rusqlite::Error> {
    store
        .prepare("SELECT rowid FROM usage_rows ORDER BY rowid")?
        .query_map([], |row| row.get(0))?
        .collect()
}

fn text_of(value: ValueRef<'_>) -> Option<&str> {
    value.as_str().ok()
}

/// The key of a row, which every version writes as text. SQLite also keeps nothing there, or bytes.
fn key_of(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => Value::Integer(number),
        ValueRef::Real(number) => Value::Real(number),
        ValueRef::Text(text) => Value::Text(String::from_utf8_lossy(text).into_owned()),
        ValueRef::Blob(bytes) => Value::Blob(bytes.to_vec()),
    }
}
