//! The record of the source turns that a row counts, such as the lines of a usage export, when an import changes the row
//! (ADR 0100). A record names the content of its row, and says nothing of the row with another content.

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_domain::stored_row::StoredRow;
use rusqlite::{Connection, OptionalExtension as _, Row};

use super::text_of;

/// How many hexadecimal digits the key of a turn has.
const KEY_LENGTH: usize = 32;

/// Keeps the turns of a Session counted when its new content was measured without them, in the database of the harness
/// and not in an export. The record follows the row to that content, and decides nothing about the row from then on.
pub(super) fn keep(store: &Connection, row: &StoredRow, replaced_hash: &str, now: &str) -> Result<(), rusqlite::Error> {
    let source = &row.row().source;
    let is_from_an_export = source.artifact().is_some_and(|path| !path.is_empty());
    if source.source_session_id.is_none() || is_from_an_export || row.content_hash() == replaced_hash {
        return Ok(());
    }
    let is_sound = store
        .prepare_cached(
            "SELECT turn_keys, turn_count, turn_digest FROM usage_row_source_turns
             WHERE row_key = ? AND harness_key = ? AND row_content_hash = ?",
        )?
        .query_row([row.row_key(), &source.harness_key, replaced_hash], is_sound)
        .optional()?;
    if is_sound == Some(true) {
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

/// Whether a record holds the keys that its count and its digest stand for: each on a line, sorted, and none twice.
fn is_sound(record: &Row<'_>) -> Result<bool, rusqlite::Error> {
    let (Some(text), Some(digest)) = (text_of(record, 0)?, text_of(record, 2)?) else {
        return Ok(false);
    };
    let keys: Vec<&str> = text.split('\n').collect();
    // The column of integers also keeps a fraction.
    let count = record
        .get_ref(1)?
        .as_i64()
        .ok()
        .and_then(|count| usize::try_from(count).ok());
    Ok(count == Some(keys.len())
        && keys.iter().all(|key| is_key(key))
        && keys.is_sorted_by(|earlier, later| earlier < later)
        && sha256_hex(&text) == digest)
}

fn is_key(text: &str) -> bool {
    text.len() == KEY_LENGTH && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}
