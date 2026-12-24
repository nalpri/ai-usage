//! What the store says of a revision, and whether the revision is all there.

use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms;
use ai_usage_store::{StoreErrorReason, StoreFailure};
use rusqlite::{Connection, OptionalExtension as _, Row};
use serde_json::{Map, Value};
use uuid::Uuid;

use super::digest::CaptureDigest;
use super::readable::{require_projected_columns, require_readable};
use super::{MAX_CAPTURE_BYTES, MAX_PROJECTION_BYTES};

/// Tells the projections of two versions of the code apart. A revision of another one is assembled again.
pub(super) const PROJECTION_SCHEMA_VERSION: i64 = 18;

/// How many times each kind of data changed. A report is as old as the generations it was read from.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Generations {
    pub(super) usage_store: i64,
    pub(super) machine_fleet: i64,
}

impl Generations {
    pub(super) fn read(store: &Connection) -> Result<Self, StoreFailure> {
        let mut statement = store.prepare_cached("SELECT value FROM usage_store_metadata WHERE key = ?")?;
        let mut value = |key: &str| -> Result<i64, StoreFailure> {
            statement
                .query_row([key], |row| row.get(0))
                .optional()?
                .filter(|value: &i64| *value >= 0)
                .ok_or_else(|| StoreFailure::corrupt("Usage store generation metadata is missing or invalid"))
        };
        Ok(Self {
            usage_store: value("generation")?,
            machine_fleet: value("machine_fleet_generation")?,
        })
    }
}

/// A revision as its row in `served_report_revisions` tells it.
#[derive(Clone, Debug)]
pub(super) struct Record {
    pub(super) revision: String,
    pub(super) private_capture_fingerprint: String,
    pub(super) config_fingerprint: String,
    pub(super) generations: Generations,
    pub(super) published_at: i64,
    pub(super) expires_at: i64,
    pub(super) row_count: u64,
    pub(super) rows_bytes: u64,
    capture_fingerprint: String,
    generated_at: String,
    projection_schema_version: i64,
    segment_count: u64,
    filter_key_count: u64,
    support_bytes: u64,
    projection_bytes: u64,
}

const COLUMNS: &str = "revisions.revision, revisions.capture_fingerprint, revisions.private_capture_fingerprint,
    revisions.config_fingerprint, revisions.usage_store_generation, revisions.machine_fleet_generation,
    revisions.projection_schema_version, revisions.published_at, revisions.expires_at, revisions.row_count,
    revisions.segment_count, revisions.filter_key_count, revisions.rows_bytes, revisions.support_bytes,
    revisions.projection_bytes, revisions.generated_at";

impl Record {
    fn of(row: &Row<'_>) -> Result<Self, rusqlite::Error> {
        Ok(Self {
            revision: row.get(0)?,
            capture_fingerprint: row.get(1)?,
            private_capture_fingerprint: row.get(2)?,
            config_fingerprint: row.get(3)?,
            generations: Generations {
                usage_store: row.get(4)?,
                machine_fleet: row.get(5)?,
            },
            projection_schema_version: row.get(6)?,
            published_at: row.get(7)?,
            expires_at: row.get(8)?,
            row_count: row.get(9)?,
            segment_count: row.get(10)?,
            filter_key_count: row.get(11)?,
            rows_bytes: row.get(12)?,
            support_bytes: row.get(13)?,
            projection_bytes: row.get(14)?,
            generated_at: row.get(15)?,
        })
    }

    /// The revision readers get, or `None` when there is none that can be read. A report can always be made again, so
    /// nothing that is wrong with one keeps the next one from being published.
    pub(super) fn current(store: &Connection) -> Result<Option<Self>, StoreFailure> {
        let sql = format!(
            "SELECT {COLUMNS} FROM served_report_current AS current
             INNER JOIN served_report_revisions AS revisions USING (revision)
             WHERE current.singleton = 1 AND revisions.complete = 1"
        );
        let read = store.query_row(&sql, [], Self::of).optional();
        read.map_err(StoreFailure::from).or_else(|failure| {
            if failure.reason_of_read() == StoreErrorReason::Corrupt {
                Ok(None)
            } else {
                Err(failure)
            }
        })
    }

    /// A revision that no reader can see yet.
    pub(super) fn staged(store: &Connection, revision: &str) -> Result<Self, StoreFailure> {
        let sql =
            format!("SELECT {COLUMNS} FROM served_report_revisions AS revisions WHERE revision = ? AND complete = 0");
        store
            .query_row(&sql, [revision], Self::of)
            .optional()?
            .ok_or_else(|| StoreFailure::corrupt("Served report publication lost its staging metadata"))
    }

    /// Refuses a revision that readers of this version could not use, or whose content is not what was published.
    pub(super) fn require_reusable(&self, store: &Connection) -> Result<(), StoreFailure> {
        if self.projection_schema_version != PROJECTION_SCHEMA_VERSION {
            return Err(StoreFailure::corrupt(
                "Served report revision is of another version of the projection",
            ));
        }
        let is_told_apart = Uuid::parse_str(&self.revision).is_ok_and(|parsed| parsed.to_string() == self.revision);
        let is_dated = instant_ms(&self.generated_at).is_some();
        if !is_told_apart || !is_dated || self.expires_at < self.published_at {
            return Err(StoreFailure::corrupt("Served report revision metadata is invalid"));
        }
        self.require_whole(store)?;
        self.require_unaltered(store)?;
        require_projected_columns(store, &self.revision)?;
        require_readable(store, &self.revision)
    }

    /// Refuses a revision that lacks a part of what its row promises, or holds more than one may.
    pub(super) fn require_whole(&self, store: &Connection) -> Result<(), StoreFailure> {
        let count = |table: &str| -> Result<u64, StoreFailure> {
            let sql = format!("SELECT COUNT(*) FROM {table} WHERE revision = ?");
            Ok(store.query_row(&sql, [&self.revision], |row| row.get(0))?)
        };
        let bytes = |table: &str, column: &str| -> Result<Option<u64>, StoreFailure> {
            let sql = format!("SELECT {column} FROM {table} WHERE revision = ?");
            Ok(store.query_row(&sql, [&self.revision], |row| row.get(0)).optional()?)
        };
        let context_bytes = bytes("served_report_local_context", "context_bytes")?;
        let is_whole = count("served_report_rows")? == self.row_count
            && count("served_session_model_segments")? == self.segment_count
            && count("served_session_model_filter_keys")? == self.filter_key_count
            && bytes("served_report_support", "support_bytes")? == Some(self.support_bytes)
            && context_bytes.is_some_and(|context| {
                self.rows_bytes
                    .saturating_add(self.support_bytes)
                    .saturating_add(context)
                    <= MAX_CAPTURE_BYTES
            })
            && self.projection_bytes <= MAX_PROJECTION_BYTES;
        if !is_whole {
            return Err(StoreFailure::corrupt(format!(
                "Served report revision {} failed count or byte validation",
                self.revision
            )));
        }
        self.require_no_orphans(store)
    }

    fn require_no_orphans(&self, store: &Connection) -> Result<(), StoreFailure> {
        for table in ["served_session_model_segments", "served_session_model_filter_keys"] {
            let sql = format!(
                "SELECT EXISTS (
                   SELECT 1 FROM {table} AS model
                   WHERE model.revision = ? AND NOT EXISTS (
                     SELECT 1 FROM served_report_rows AS row
                     WHERE row.revision = model.revision AND row.ordinal = model.ordinal
                   )
                 )"
            );
            if store.query_row(&sql, [&self.revision], |row| row.get(0))? {
                return Err(StoreFailure::corrupt(
                    "Served report projection contains orphaned model rows",
                ));
            }
        }
        Ok(())
    }

    /// Refuses a revision whose rows, support or local context are not the ones it was published with.
    fn require_unaltered(&self, store: &Connection) -> Result<(), StoreFailure> {
        let altered = || StoreFailure::corrupt("Served report revision payload does not match its manifest");
        let text = |sql: &str| -> Result<String, StoreFailure> {
            Ok(store.query_row(sql, [&self.revision], |row| row.get(0))?)
        };
        let support = text("SELECT support_json FROM served_report_support WHERE revision = ?")?;
        let context = text("SELECT context_json FROM served_report_local_context WHERE revision = ?")?;
        let mut digest = CaptureDigest::begin(
            &json_input::from_str::<Map<String, Value>>(&support).map_err(|_| altered())?,
            &json_input::from_str(&context).map_err(|_| altered())?,
        )?;
        let mut statement = store.prepare(
            "SELECT source_row_json, source_authority FROM served_report_rows WHERE revision = ? ORDER BY ordinal",
        )?;
        let mut rows = statement.query([&self.revision])?;
        while let Some(row) = rows.next()? {
            let (json, authority): (String, String) = (row.get(0)?, row.get(1)?);
            digest.add(&json, &authority).map_err(|_| altered())?;
        }
        let digested = digest.finish();
        let is_same = digested.rows_bytes == self.rows_bytes
            && u64::try_from(support.len()) == Ok(self.support_bytes)
            && digested.capture_fingerprint == self.capture_fingerprint
            && digested.private_capture_fingerprint == self.private_capture_fingerprint;
        if is_same { Ok(()) } else { Err(altered()) }
    }
}
