//! The record of the source turns that a row counts, such as the lines of a usage export (ADR 0100). A record names the
//! content of its row, and says nothing of the row with another content.

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_domain::source_turn::TurnKey;
use ai_usage_domain::stored_row::StoredRow;
use rusqlite::{Connection, OptionalExtension as _, Row};

use super::text_of;

/// What [`Record::of`] reads, one column after the other, where the table of the records is `t`.
pub(super) const COLUMNS: &str =
    "t.turn_key_version, t.row_content_hash, t.turn_keys, t.turn_count, t.turn_digest, t.coverage_only";

/// What the store knows of the turns of a row.
#[derive(Debug, Eq, PartialEq)]
pub(super) enum Record {
    /// Nothing, for this content and with keys of this version.
    Missing,
    /// It does not hold the keys that its count and its digest stand for.
    Damaged,
    Sound {
        keys: Vec<TurnKey>,
        /// The row was made of these turns. Otherwise they are only counted in it.
        decides: bool,
    },
}

impl Record {
    /// Reads the record of a row with this content from its [`COLUMNS`], of which the first one is `first`.
    pub(super) fn of(
        columns: &Row<'_>,
        first: usize,
        content_hash: &str,
        key_version: u32,
    ) -> Result<Self, rusqlite::Error> {
        let has_version = columns.get_ref(first)?.as_i64().ok() == Some(i64::from(key_version));
        if !has_version || text_of(columns, first + 1)?.as_deref() != Some(content_hash) {
            return Ok(Self::Missing);
        }
        let is_coverage_only = columns.get_ref(first + 5)?.as_i64().ok() == Some(1);
        let keys = keys_in(columns, first + 2)?;
        Ok(keys.map_or(Self::Damaged, |keys| Self::Sound {
            keys,
            decides: !is_coverage_only,
        }))
    }

    pub(super) const fn decides(&self) -> bool {
        matches!(self, Self::Sound { decides: true, .. })
    }
}

/// Notes that a row was made of these turns. A record that says so already stays as it is.
pub(super) fn write(
    store: &Connection,
    row_key: &str,
    harness_key: &str,
    key_version: u32,
    content_hash: &str,
    keys: impl IntoIterator<Item = TurnKey>,
    now: &str,
) -> Result<(), rusqlite::Error> {
    let mut keys: Vec<TurnKey> = keys.into_iter().collect();
    keys.sort_unstable();
    keys.dedup();
    let text = keys.iter().map(TurnKey::to_string).collect::<Vec<_>>().join("\n");
    store
        .prepare_cached(
            "INSERT INTO usage_row_source_turns (
               row_key, harness_key, turn_key_version, row_content_hash, turn_count, turn_digest, turn_keys,
               coverage_only, recorded_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)
             ON CONFLICT (row_key) DO UPDATE SET
               harness_key = excluded.harness_key, turn_key_version = excluded.turn_key_version,
               row_content_hash = excluded.row_content_hash, turn_count = excluded.turn_count,
               turn_digest = excluded.turn_digest, turn_keys = excluded.turn_keys, coverage_only = 0,
               recorded_at = excluded.recorded_at
             WHERE turn_key_version IS NOT excluded.turn_key_version
               OR row_content_hash IS NOT excluded.row_content_hash
               OR turn_digest IS NOT excluded.turn_digest
               OR coverage_only IS NOT 0",
        )?
        .execute((
            row_key,
            harness_key,
            key_version,
            content_hash,
            keys.len(),
            sha256_hex(&text),
            &text,
            now,
        ))
        .map(drop)
}

/// Keeps the turns of a Session counted when its new content was measured without them, in the database of the harness
/// and not in an export. The record follows the row to that content, and decides nothing about the row from then on.
pub(super) fn keep(store: &Connection, row: &StoredRow, replaced_hash: &str, now: &str) -> Result<(), rusqlite::Error> {
    let source = &row.row().source;
    let is_from_an_export = source.artifact().is_some_and(|path| !path.is_empty());
    if source.source_session_id.is_none() || is_from_an_export || row.content_hash() == replaced_hash {
        return Ok(());
    }
    let keys = store
        .prepare_cached(
            "SELECT turn_keys, turn_count, turn_digest FROM usage_row_source_turns
             WHERE row_key = ? AND harness_key = ? AND row_content_hash = ?",
        )?
        .query_row([row.row_key(), &source.harness_key, replaced_hash], |record| {
            keys_in(record, 0)
        })
        .optional()?
        .flatten();
    if keys.is_some() {
        store
            .prepare_cached(
                "UPDATE usage_row_source_turns SET row_content_hash = ?, coverage_only = 1, recorded_at = ?
                 WHERE row_key = ?",
            )?
            .execute([row.content_hash(), now, row.row_key()])?;
    }
    Ok(())
}

/// Lets the record of a row follow it to the digest that the same content has under another name of the machine.
pub(super) fn rename(store: &Connection, row_key: &str, from: &str, to: &str) -> Result<(), rusqlite::Error> {
    store
        .prepare_cached(
            "UPDATE usage_row_source_turns SET row_content_hash = ? WHERE row_key = ? AND row_content_hash = ?",
        )?
        .execute([to, row_key, from])
        .map(drop)
}

/// The keys of a record, whose text, count and digest stand from column `first` on: each on a line, sorted, and none
/// twice. `None` when they are not what the count and the digest stand for.
fn keys_in(record: &Row<'_>, first: usize) -> Result<Option<Vec<TurnKey>>, rusqlite::Error> {
    let (Some(text), Some(digest)) = (text_of(record, first)?, text_of(record, first + 2)?) else {
        return Ok(None);
    };
    // The column of integers also keeps a fraction.
    let count = record.get_ref(first + 1)?.as_i64().ok();
    let keys: Option<Vec<TurnKey>> = text.split('\n').map(TurnKey::parse).collect();
    Ok(keys.filter(|keys| {
        count == i64::try_from(keys.len()).ok()
            && keys.is_sorted_by(|earlier, later| earlier < later)
            && sha256_hex(&text) == digest
    }))
}
