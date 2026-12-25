//! The proof that a confirmation is for what a preview showed. It is a digest over the file, over the state of the store,
//! and over everything that the store holds of the Sessions in the file.
//!
//! Its text is the one of the TypeScript application, so the two give one proof for one file and one store.

use ai_usage_domain::json_output::{TextDigest, sha256_hex, stringify};
use ai_usage_domain::text::utf16_order;
use ai_usage_store::peer_bundle::PeerBundle;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::types::ValueRef;
use rusqlite::{CachedStatement, Connection, OptionalExtension as _, Params, Row};

const GENERATION: &str = "generation";
/// Set to 1 by the migrations that a store of this version went through.
const MARKERS: [&str; 4] = [
    "migration.machine-fleet-metadata-v1",
    "migration.machine-fleet-order-v1",
    "migration.rtk-contributions-v1",
    "migration.merge-row-v3-vcs",
];
const KEYS_AT_ONCE: usize = 400;
const LARGEST_GENERATION: i64 = 9_007_199_254_740_991;

pub(super) fn token(
    store: &Connection,
    bundle: &PeerBundle,
    generation: i64,
    order: &TextOrder,
) -> Result<String, StoreFailure> {
    let file = &bundle.digest;
    let state = digest_of_state(store, bundle, order)?;
    let digest = sha256_hex(&format!(
        r#"{{"bundleDigest":"{file}","generation":{generation},"storeFingerprint":"{state}"}}"#
    ));
    Ok(format!("v1.{digest}"))
}

/// The number of the last change that a report would show.
pub(super) fn generation(store: &Connection) -> Result<i64, StoreFailure> {
    metadata(store, GENERATION)?
        .filter(|generation| (0..=LARGEST_GENERATION).contains(generation))
        .ok_or_else(|| {
            StoreFailure::stated(
                StoreErrorReason::PreviewUnavailable,
                "Usage store generation metadata is missing or invalid.",
            )
        })
}

/// The same, for a store that is about to be changed: one that went through all migrations. Another one is not the store
/// that was previewed.
pub(super) fn generation_of_this_version(store: &Connection) -> Result<i64, StoreFailure> {
    for marker in MARKERS {
        if metadata(store, marker)? != Some(1) {
            return Err(super::stale());
        }
    }
    generation(store).map_err(|_| super::stale())
}

fn metadata(store: &Connection, key: &str) -> Result<Option<i64>, StoreFailure> {
    let value = store
        .prepare_cached("SELECT value FROM usage_store_metadata WHERE key = ?")?
        .query_row([key], |row| Ok(row.get_ref(0)?.as_i64().ok()))
        .optional()?;
    Ok(value.flatten())
}

fn digest_of_state(store: &Connection, bundle: &PeerBundle, order: &TextOrder) -> Result<String, StoreFailure> {
    let mut keys: Vec<&str> = bundle.rows.iter().map(|row| row.columns.row_key.as_str()).collect();
    keys.sort_unstable_by(|left, right| utf16_order(left, right));
    keys.dedup();
    // The TypeScript application asks for so many at once, and SQLite gives those in its own order.
    for asked in keys.chunks_mut(KEYS_AT_ONCE) {
        asked.sort_unstable();
    }
    let mut digest = TextDigest::default();
    let mut list = |name: &str, statement: &str, keys: Option<&[&str]>| -> Result<(), StoreFailure> {
        let mut statement = store.prepare_cached(statement)?;
        let mut list = List::of(&statement, order);
        digest.add(name);
        match keys {
            None => list.add(&mut digest, &mut statement, [])?,
            Some(keys) => {
                for key in keys {
                    list.add(&mut digest, &mut statement, [key])?;
                }
            }
        }
        Ok(())
    };
    list(
        r#"{"enrichments":["#,
        "SELECT * FROM usage_row_enrichments WHERE row_key = ? ORDER BY source_id",
        Some(&keys),
    )?;
    list(
        r#"],"metadata":["#,
        "SELECT key, value FROM usage_store_metadata ORDER BY key",
        None,
    )?;
    list(
        r#"],"schema":["#,
        "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        None,
    )?;
    list(
        r#"],"storedRows":["#,
        "SELECT * FROM usage_rows WHERE row_key = ?",
        Some(&keys),
    )?;
    digest.add("]}");
    Ok(digest.finish())
}

/// Bytes as JavaScript spells an array of them, which no version writes: each with its place, in the order of names.
fn numbered(bytes: &[u8]) -> String {
    let mut members: Vec<(String, u8)> = (0_usize..)
        .zip(bytes)
        .map(|(place, byte)| (place.to_string(), *byte))
        .collect();
    members.sort_unstable();
    let members: Vec<String> = members
        .iter()
        .map(|(place, byte)| format!(r#""{place}":{byte}"#))
        .collect();
    format!("{{{}}}", members.join(","))
}

/// Rows of a table as a JSON list of objects.
struct List {
    /// The columns in the order a reader sorts their names, each with its name as JSON.
    columns: Vec<(usize, String)>,
    is_empty: bool,
}

impl List {
    fn of(statement: &CachedStatement<'_>, order: &TextOrder) -> Self {
        let mut columns: Vec<(usize, &str)> = statement.column_names().enumerate().collect();
        columns.sort_by(|(_, left), (_, right)| order.compare(left, right));
        let columns = columns
            .into_iter()
            .map(|(index, name)| (index, stringify(&name.into())));
        Self {
            columns: columns.collect(),
            is_empty: true,
        }
    }

    fn add(
        &mut self,
        digest: &mut TextDigest,
        statement: &mut CachedStatement<'_>,
        parameters: impl Params,
    ) -> Result<(), StoreFailure> {
        let mut rows = statement.query(parameters)?;
        while let Some(row) = rows.next()? {
            if !self.is_empty {
                digest.add(",");
            }
            self.is_empty = false;
            self.add_row(digest, row)?;
        }
        Ok(())
    }

    fn add_row(&self, digest: &mut TextDigest, row: &Row<'_>) -> Result<(), StoreFailure> {
        for (place, (column, name)) in self.columns.iter().enumerate() {
            digest.add(if place == 0 { "{" } else { "," });
            digest.add(name);
            digest.add(":");
            let value = match row.get_ref(*column)? {
                ValueRef::Null => "null".to_owned(),
                ValueRef::Integer(integer) => stringify(&integer.into()),
                ValueRef::Real(real) => stringify(&real.into()),
                ValueRef::Text(text) => stringify(&String::from_utf8_lossy(text).into()),
                ValueRef::Blob(bytes) => numbered(bytes),
            };
            digest.add(&value);
        }
        digest.add("}");
        Ok(())
    }
}
