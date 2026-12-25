//! What the quota sources read, kept as intervals: an observation that says the same as the previous one of its source
//! and account extends it, and one that differs begins another.

use std::collections::HashMap;

use ai_usage_domain::json_input::{self, ExactJson};
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::quota::observation::{QuotaConfidence, QuotaObservation};
use ai_usage_platform::interruption::{InterruptionPoint, interruption_point};
use ai_usage_store::quota_observation::{fingerprint, instant_ms, parse, reset_credits_text};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure};
use jiff::{SignedDuration, Timestamp};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension as _, params, params_from_iter};
use serde_json::Value;

use crate::StoreWriter;
use crate::migration::MAX_QUOTA_STREAMS;

const IMPORT: &str = "importProviderQuotaBatch";
const CLEAR: &str = "clearProviderQuotaCursors";
const READ: &str = "queryProviderQuotaSourceStates";
const RECORD: &str = "recordProviderQuotaSourceAttempt";
const RETAIN: &str = "retainProviderQuotaObservations";

const MAX_ITEMS: usize = 10_000;
const MAX_CURSORS: usize = 1000;
const MAX_WINDOWS: usize = 256;

/// An unchanged reading begins a new interval after this long, so a long calm still shows when it was read.
const INTERVAL_MS: i64 = 30 * 60 * 1000;

/// Older readings are thinned to the first of each hour.
const FULL_RESOLUTION: SignedDuration = SignedDuration::from_hours(30 * 24);
const THINNED_TO_SECONDS: i64 = 60 * 60;
/// Each batch is a transaction of its own, which bounds the write-ahead log.
const RETENTION_BATCH: u32 = 20_000;

/// A deletion leaves its pages in the file. Writing the file again is worth it past both of these.
const VACUUM_MINIMUM_BYTES: i64 = 100 * 1024 * 1024;
const VACUUM_MINIMUM_SHARE: i64 = 5;

/// What one source hands over at once. All of it is stored, with its cursors, or none of it.
#[derive(Debug)]
pub struct QuotaBatch {
    pub items: Vec<QuotaItem>,
    pub cursors: Vec<QuotaCursorUpdate>,
    pub imported_at: Timestamp,
}

#[derive(Debug)]
pub struct QuotaItem {
    /// A [`QuotaObservation`] as JSON. It goes through [`parse`], which is stricter than the type.
    pub observation: ExactJson,
    /// What the source knows this reading by. A reading whose key is known is never counted twice.
    pub source_event_key: Option<String>,
}

/// The owner of cursors and attempts: one source of one provider on one machine.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuotaSourceKey {
    pub provider_key: String,
    pub machine_id: String,
    pub source_key: String,
}

/// How far a source has read one of its inputs.
#[derive(Debug)]
pub struct QuotaCursorUpdate {
    pub source: QuotaSourceKey,
    pub cursor_key: String,
    pub cursor: Value,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct QuotaImport {
    /// Readings that confirmed the previous one.
    pub coalesced: usize,
    pub inserted: usize,
    /// Readings that were known by their key.
    pub unchanged: usize,
}

/// Stores a batch.
pub fn import_batch(writer: &mut StoreWriter, batch: &QuotaBatch) -> Result<QuotaImport, StoreError> {
    import(writer, batch, |_| Ok(()))
}

/// Stores a batch and that its source answered, or nothing at all.
pub fn import_answer(
    writer: &mut StoreWriter,
    batch: &QuotaBatch,
    source: &QuotaSourceKey,
    cursor_key: &str,
) -> Result<QuotaImport, StoreError> {
    import(writer, batch, |connection| {
        store_attempt(connection, source, cursor_key, true, batch.imported_at)
    })
}

fn import(
    writer: &mut StoreWriter,
    batch: &QuotaBatch,
    also: impl FnOnce(&Connection) -> Result<(), rusqlite::Error>,
) -> Result<QuotaImport, StoreError> {
    let over_budget = "Provider quota batch exceeds its item, checkpoint, or window budget";
    if batch.items.len() > MAX_ITEMS || batch.cursors.len() > MAX_CURSORS {
        return Err(refused(writer, IMPORT, over_budget));
    }
    for item in &batch.items {
        match item.observation.value().get("windows") {
            // To a reader this is an observation without windows. A source that hands it over has lost them.
            None | Some(Value::Null) => {
                return Err(refused(
                    writer,
                    IMPORT,
                    "Provider quota observation has no list of windows",
                ));
            }
            Some(windows) if windows.as_array().is_some_and(|windows| windows.len() > MAX_WINDOWS) => {
                return Err(refused(writer, IMPORT, over_budget));
            }
            Some(_) => {}
        }
    }
    writer.transaction(IMPORT, |transaction| {
        let mut result = QuotaImport::default();
        for item in &batch.items {
            let observation = parse(&item.observation.stored_value()).ok_or_else(invalid)?;
            match import_observation(transaction, item, &observation)? {
                Imported::Coalesced => result.coalesced += 1,
                Imported::Inserted => result.inserted += 1,
                Imported::Unchanged => result.unchanged += 1,
            }
        }
        require_stream_budget(transaction)?;
        for update in &batch.cursors {
            store_cursor(transaction, update, batch.imported_at)?;
        }
        also(transaction)?;
        if !batch.cursors.is_empty() {
            interruption_point(InterruptionPoint::QuotaImport, || !transaction.is_autocommit());
        }
        if result.inserted > 0 || result.coalesced > 0 || !batch.cursors.is_empty() {
            transaction.execute(
                "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'",
                [],
            )?;
        }
        Ok(result)
    })
}

/// How far a source had read some of its inputs.
#[derive(Debug, Default)]
pub struct QuotaCursors {
    /// By their keys. One that is not here was never read, or is forgotten.
    pub known: HashMap<String, Value>,
    /// Whether one could not be read. It is cleared then, so nobody is told of it again.
    pub has_forgotten: bool,
}

/// Reads how far a source had read these inputs.
pub fn read_cursors(
    writer: &mut StoreWriter,
    source: &QuotaSourceKey,
    cursor_keys: &[String],
    now: Timestamp,
) -> Result<QuotaCursors, StoreError> {
    let (known, damaged) = writer.transaction(READ, |transaction| {
        let mut statement = transaction.prepare_cached(
            "SELECT cursor_json FROM provider_quota_source_state
             WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND cursor_key = ?",
        )?;
        let (mut known, mut damaged) = (HashMap::new(), Vec::new());
        for key in cursor_keys {
            let mut rows = statement.query([&source.provider_key, &source.machine_id, &source.source_key, key])?;
            let Some(row) = rows.next()? else {
                continue;
            };
            let cursor = match row.get_ref(0)? {
                ValueRef::Null => continue,
                ValueRef::Text(text) => std::str::from_utf8(text).ok().map(json_input::from_str),
                ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
            };
            if let Some(Ok(cursor)) = cursor {
                known.insert(key.clone(), cursor);
            } else {
                damaged.push(key.clone());
            }
        }
        Ok((known, damaged))
    })?;
    clear_cursors(writer, source, &damaged, now)?;
    Ok(QuotaCursors {
        known,
        has_forgotten: !damaged.is_empty(),
    })
}

/// Forgets how far a source had read, so that it reads those inputs again.
pub fn clear_cursors(
    writer: &mut StoreWriter,
    source: &QuotaSourceKey,
    cursor_keys: &[String],
    cleared_at: Timestamp,
) -> Result<(), StoreError> {
    if cursor_keys.len() > MAX_CURSORS || cursor_keys.iter().any(String::is_empty) {
        let message = format!("cursorKeys must hold at most {MAX_CURSORS} non-empty keys");
        return Err(refused(writer, CLEAR, message));
    }
    if cursor_keys.is_empty() {
        return Ok(());
    }
    let keys = vec!["?"; cursor_keys.len()].join(", ");
    let cleared_at = written(cleared_at);
    writer.transaction(CLEAR, |transaction| {
        let owner = [
            &cleared_at,
            &source.provider_key,
            &source.machine_id,
            &source.source_key,
        ];
        transaction.execute(
            &format!(
                "UPDATE provider_quota_source_state SET cursor_json = NULL, updated_at = ?
                 WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND cursor_key IN ({keys})"
            ),
            params_from_iter(owner.into_iter().chain(cursor_keys)),
        )?;
        Ok(())
    })
}

/// Records that a source was asked, and whether it answered. The cursor stays.
pub fn record_attempt(
    writer: &mut StoreWriter,
    source: &QuotaSourceKey,
    cursor_key: &str,
    has_succeeded: bool,
    attempted_at: Timestamp,
) -> Result<(), StoreError> {
    writer.transaction(RECORD, |transaction| {
        Ok(store_attempt(
            transaction,
            source,
            cursor_key,
            has_succeeded,
            attempted_at,
        )?)
    })
}

fn store_attempt(
    connection: &Connection,
    source: &QuotaSourceKey,
    cursor_key: &str,
    has_succeeded: bool,
    attempted_at: Timestamp,
) -> Result<(), rusqlite::Error> {
    connection
        .prepare_cached(
            "INSERT INTO provider_quota_source_state (
                   provider_key, machine_id, source_key, cursor_key, cursor_json,
                   last_attempt_at, last_success_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, NULL, ?5, CASE WHEN ?6 THEN ?5 END, ?5)
                 ON CONFLICT(provider_key, machine_id, source_key, cursor_key) DO UPDATE SET
                   last_attempt_at = excluded.last_attempt_at,
                   last_success_at = COALESCE(excluded.last_success_at, provider_quota_source_state.last_success_at),
                   updated_at = excluded.updated_at",
        )?
        .execute(params![
            source.provider_key,
            source.machine_id,
            source.source_key,
            cursor_key,
            written(attempted_at),
            has_succeeded,
        ])
        .map(drop)
}

/// Thins the readings older than 30 days to the first of each hour, for each account and source, and keeps the latest of
/// each account whatever its age. Returns how many were deleted.
pub fn retain_observations(writer: &mut StoreWriter, now: Timestamp) -> Result<usize, StoreError> {
    retain_in_batches(writer, now, RETENTION_BATCH)
}

fn retain_in_batches(writer: &mut StoreWriter, now: Timestamp, batch: u32) -> Result<usize, StoreError> {
    // A clock before 1970 is wrong, and what it says must not decide what is deleted.
    let cutoff = now
        .checked_sub(FULL_RESOLUTION)
        .ok()
        .filter(|_| now >= Timestamp::UNIX_EPOCH);
    let Some(cutoff) = cutoff.map(written) else {
        return Err(refused(writer, RETAIN, "Provider quota retention options are invalid"));
    };
    let mut deleted = 0;
    loop {
        let changed = writer.transaction(RETAIN, |transaction| {
            // The windows and the events of an observation go with it.
            Ok(transaction.execute(
                "DELETE FROM provider_quota_observations
                 WHERE id IN (
                   SELECT id FROM provider_quota_observations
                   WHERE first_observed_at < ?1
                     AND id NOT IN (SELECT observation_id FROM provider_quota_latest_heads)
                     AND id NOT IN (
                       SELECT MIN(id) FROM provider_quota_observations
                       WHERE first_observed_at < ?1
                       GROUP BY
                         provider_key,
                         machine_id,
                         COALESCE(account_scope, ''),
                         source_key,
                         CAST(strftime('%s', first_observed_at) AS INTEGER) / ?2
                     )
                   LIMIT ?3
                 )",
                params![cutoff, THINNED_TO_SECONDS, batch],
            )?)
        })?;
        deleted += changed;
        if u32::try_from(changed).is_ok_and(|changed| changed < batch) {
            break;
        }
    }
    if deleted > 0 {
        writer.outside_a_transaction(RETAIN, reclaim_free_pages)?;
    }
    Ok(deleted)
}

fn reclaim_free_pages(connection: &Connection) -> Result<(), StoreFailure> {
    let pragma = |name: &str| connection.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, i64>(0));
    let (page_size, pages, free_pages) = (pragma("page_size")?, pragma("page_count")?, pragma("freelist_count")?);
    if is_worth_rewriting(page_size, pages, free_pages) {
        connection.execute_batch("VACUUM")?;
    }
    Ok(())
}

const fn is_worth_rewriting(page_size: i64, pages: i64, free_pages: i64) -> bool {
    free_pages.saturating_mul(page_size) >= VACUUM_MINIMUM_BYTES
        && free_pages.saturating_mul(VACUUM_MINIMUM_SHARE) >= pages
}

enum Imported {
    Coalesced,
    Inserted,
    Unchanged,
}

fn import_observation(
    connection: &Connection,
    item: &QuotaItem,
    observation: &QuotaObservation,
) -> Result<Imported, StoreFailure> {
    // An empty key recognises nothing, and is stored with the observation all the same.
    let event_key = item.source_event_key.as_deref().filter(|key| !key.is_empty());
    if let Some(event_key) = event_key
        && is_event_known(connection, observation, event_key)?
    {
        return Ok(Imported::Unchanged);
    }
    let fingerprint = fingerprint(&item.observation)?.ok_or_else(invalid)?;
    let observed_at = read_instant(&observation.observed_at);
    let latest = latest_of(connection, observation)?.filter(|latest| {
        latest.fingerprint == fingerprint
            && observed_at
                .zip(read_instant(&latest.first_observed_at))
                .is_some_and(|(observed_at, first)| observed_at - first < INTERVAL_MS)
    });
    let (id, imported) = if let Some(latest) = latest {
        // Only forward: the files of a source are read in the order of their paths, not of their dates. What cannot be
        // read as an instant is not known to be earlier, and stays.
        let is_later = observed_at
            .zip(read_instant(&latest.last_observed_at))
            .is_some_and(|(observed_at, last)| observed_at > last);
        if is_later {
            connection
                .prepare_cached("UPDATE provider_quota_observations SET last_observed_at = ? WHERE id = ?")?
                .execute(params![observation.observed_at, latest.id])?;
        }
        (latest.id, Imported::Coalesced)
    } else {
        let id = insert_observation(connection, item, observation, &fingerprint)?;
        project_observation(connection, observation, id)?;
        (id, Imported::Inserted)
    };
    if let Some(event_key) = event_key {
        connection
            .prepare_cached(
                "INSERT INTO provider_quota_source_events (
                   provider_key, machine_id, source_key, source_event_key, observation_id
                 ) VALUES (?, ?, ?, ?, ?)",
            )?
            .execute(params![
                observation.provider_key,
                observation.machine_id,
                observation.source.key,
                event_key,
                id
            ])?;
    }
    Ok(imported)
}

fn invalid() -> StoreFailure {
    StoreFailure::stated(
        StoreErrorReason::StorageFailure,
        "Provider quota observation failed strict validation",
    )
}

fn is_event_known(
    connection: &Connection,
    observation: &QuotaObservation,
    event_key: &str,
) -> Result<bool, rusqlite::Error> {
    connection
        .prepare_cached(
            "SELECT observation_id FROM provider_quota_source_events
             WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND source_event_key = ?",
        )?
        .exists(params![
            observation.provider_key,
            observation.machine_id,
            observation.source.key,
            event_key
        ])
}

struct Latest {
    id: i64,
    fingerprint: String,
    first_observed_at: String,
    last_observed_at: String,
}

fn latest_of(connection: &Connection, observation: &QuotaObservation) -> Result<Option<Latest>, rusqlite::Error> {
    connection
        .prepare_cached(
            "SELECT id, content_hash, first_observed_at, last_observed_at FROM provider_quota_observations
             WHERE provider_key = ? AND machine_id = ? AND account_scope IS ? AND source_key = ?
             ORDER BY first_observed_at DESC, id DESC
             LIMIT 1",
        )?
        .query_row(
            params![
                observation.provider_key,
                observation.machine_id,
                observation.account_scope,
                observation.source.key
            ],
            |row| {
                Ok(Latest {
                    id: row.get(0)?,
                    fingerprint: row.get(1)?,
                    first_observed_at: row.get(2)?,
                    last_observed_at: row.get(3)?,
                })
            },
        )
        .optional()
}

fn insert_observation(
    connection: &Connection,
    item: &QuotaItem,
    observation: &QuotaObservation,
    fingerprint: &str,
) -> Result<i64, rusqlite::Error> {
    let id = connection
        .prepare_cached(
            "INSERT INTO provider_quota_observations (
               provider_key, provider_label, account_scope, machine_id, machine_label,
               source_key, source_mode, source_confidence, source_event_key, state, plan,
               provider_generated_at, first_observed_at, last_observed_at, content_hash, reset_credits_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             RETURNING id",
        )?
        .query_row(
            params![
                observation.provider_key,
                observation.provider_label,
                observation.account_scope,
                observation.machine_id,
                observation.machine_label,
                observation.source.key,
                observation.source.mode.as_str(),
                observation.source.confidence.as_str(),
                item.source_event_key,
                observation.state.as_str(),
                observation.plan,
                observation.provider_generated_at,
                observation.observed_at,
                observation.observed_at,
                fingerprint,
                reset_credits_text(&item.observation),
            ],
            |row| row.get(0),
        )?;
    let mut insert_window = connection.prepare_cached(
        "INSERT INTO provider_quota_windows (
           observation_id, provider_window_id, label, semantic_group, scope, limit_seconds,
           used_percent, remaining_percent, reset_at, blocked
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )?;
    for window in &observation.windows {
        insert_window.execute(params![
            id,
            window.id,
            window.label,
            window.group,
            window.scope.as_str(),
            window.limit_seconds,
            window.used_percent,
            window.remaining_percent,
            window.resets_at,
            window.blocked,
        ])?;
    }
    Ok(id)
}

/// Keeps the list of streams, and for each account the observation a reader is shown: the most reliable source first,
/// then the latest reading.
fn project_observation(
    connection: &Connection,
    observation: &QuotaObservation,
    id: i64,
) -> Result<(), rusqlite::Error> {
    let scope_key = observation
        .account_scope
        .as_ref()
        .map_or_else(|| "n:".to_owned(), |scope| format!("s:{scope}"));
    connection
        .prepare_cached(
            "INSERT OR IGNORE INTO provider_quota_streams (
               provider_key, machine_id, account_scope_key, account_scope, source_key
             ) VALUES (?, ?, ?, ?, ?)",
        )?
        .execute(params![
            observation.provider_key,
            observation.machine_id,
            scope_key,
            observation.account_scope,
            observation.source.key,
        ])?;
    let rank = match observation.source.confidence {
        QuotaConfidence::Authoritative => 0,
        QuotaConfidence::Derived => 1,
        QuotaConfidence::Historical => 2,
    };
    connection
        .prepare_cached(
            "INSERT INTO provider_quota_latest_heads (
               provider_key, machine_id, account_scope_key, observation_id, confidence_rank, first_observed_at
             ) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(provider_key, machine_id, account_scope_key) DO UPDATE SET
               observation_id = excluded.observation_id,
               confidence_rank = excluded.confidence_rank,
               first_observed_at = excluded.first_observed_at
             WHERE
               excluded.confidence_rank < provider_quota_latest_heads.confidence_rank OR (
                 excluded.confidence_rank = provider_quota_latest_heads.confidence_rank AND
                 (excluded.first_observed_at, excluded.observation_id) >
                   (provider_quota_latest_heads.first_observed_at, provider_quota_latest_heads.observation_id)
               )",
        )?
        .execute(params![
            observation.provider_key,
            observation.machine_id,
            observation.account_scope.as_deref().unwrap_or(""),
            id,
            rank,
            observation.observed_at,
        ])?;
    Ok(())
}

fn require_stream_budget(connection: &Connection) -> Result<(), StoreFailure> {
    let streams: u32 = connection.query_row(
        "SELECT COUNT(*) FROM (SELECT 1 FROM provider_quota_streams LIMIT ?)",
        [MAX_QUOTA_STREAMS + 1],
        |row| row.get(0),
    )?;
    if streams > MAX_QUOTA_STREAMS {
        return Err(StoreFailure::stated(
            StoreErrorReason::StorageFailure,
            format!("Provider quota import exceeds its {MAX_QUOTA_STREAMS}-stream read budget"),
        ));
    }
    Ok(())
}

fn store_cursor(
    connection: &Connection,
    update: &QuotaCursorUpdate,
    imported_at: Timestamp,
) -> Result<(), rusqlite::Error> {
    connection
        .prepare_cached(
            "INSERT INTO provider_quota_source_state (
               provider_key, machine_id, source_key, cursor_key, cursor_json,
               last_attempt_at, last_success_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)
             ON CONFLICT(provider_key, machine_id, source_key, cursor_key) DO UPDATE SET
               cursor_json = excluded.cursor_json,
               updated_at = excluded.updated_at",
        )?
        .execute(params![
            update.source.provider_key,
            update.source.machine_id,
            update.source.source_key,
            update.cursor_key,
            stringify(&update.cursor),
            written(imported_at),
        ])?;
    Ok(())
}

/// An instant in any spelling with a zone, in milliseconds. A row may hold one that no version of the store writes.
pub(crate) fn read_instant(text: &str) -> Option<i64> {
    // A timestamp ends a day before the last one that can be written.
    instant_ms(text).or_else(|| text.parse().ok().map(Timestamp::as_millisecond))
}

/// An instant as every row of the store spells it.
fn written(instant: Timestamp) -> String {
    format!("{instant:.3}")
}

fn refused(writer: &StoreWriter, operation: &'static str, message: impl Into<String>) -> StoreError {
    StoreError::writing(
        operation,
        writer.path(),
        StoreFailure::stated(StoreErrorReason::InvalidInput, message),
    )
}

#[cfg(test)]
mod tests {
    use ai_usage_platform::clock::Clock;
    use serde_json::json;
    use tempfile::TempDir;

    use super::*;

    #[test]
    fn thinning_goes_on_until_nothing_is_left_to_delete() {
        let directory = TempDir::new().unwrap();
        let clock = Clock::from_environment().unwrap();
        let mut writer = StoreWriter::open(&directory.path().join("usage-store.sqlite"), &clock).unwrap();
        let items = (10..20)
            .map(|minute| QuotaItem {
                observation: json!({
                    "accountScope": null, "machineId": "machine-one", "machineLabel": null,
                    "observedAt": format!("2026-07-01T10:{minute}:00.000Z"), "plan": format!("plan {minute}"),
                    "providerGeneratedAt": null, "providerKey": "codex", "providerLabel": "Codex", "state": "ok", "windows": [],
                    "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" },
                })
                .into(),
                source_event_key: None,
            })
            .collect();
        let batch = QuotaBatch {
            items,
            cursors: Vec::new(),
            imported_at: Timestamp::UNIX_EPOCH,
        };
        import_batch(&mut writer, &batch).unwrap();
        let now = "2026-09-01T00:00:00Z".parse().unwrap();
        // The first of the hour stays, and so does the latest of the account.
        assert_eq!(retain_in_batches(&mut writer, now, 3).unwrap(), 8);
        assert_eq!(retain_in_batches(&mut writer, now, 3).unwrap(), 0);
    }

    #[test]
    fn the_file_is_written_again_for_much_free_space_only() {
        const PAGES_OF_100_MIB: i64 = 25_600;
        assert!(is_worth_rewriting(4096, 5 * PAGES_OF_100_MIB, PAGES_OF_100_MIB));
        assert!(!is_worth_rewriting(4096, 5 * PAGES_OF_100_MIB + 1, PAGES_OF_100_MIB));
        assert!(!is_worth_rewriting(4096, PAGES_OF_100_MIB, PAGES_OF_100_MIB - 1));
    }
}
