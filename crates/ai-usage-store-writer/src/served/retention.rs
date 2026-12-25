//! Which revisions are kept for the readers that still use them.

use ai_usage_store::StoreError;
use jiff::{SignedDuration, Timestamp};
use rusqlite::params;

use super::{MAX_CAPTURE_BYTES, MAX_PROJECTION_BYTES, MAX_SESSIONS};
use crate::StoreWriter;

const RETAIN: &str = "retainServedReportRevisions";

const MAX_REVISIONS: u64 = 3;
const MAX_ROWS: u64 = MAX_SESSIONS * MAX_REVISIONS;
const MAX_BYTES: u64 = (MAX_CAPTURE_BYTES + MAX_PROJECTION_BYTES) * MAX_REVISIONS;
/// A revision that was never completed is left of a process that ended while it published.
const ABANDONED_AFTER: SignedDuration = SignedDuration::from_mins(5);

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RetainedRevisions {
    /// Those that were still in use, and were more than the store keeps.
    pub expired: u64,
    pub deleted: u64,
    pub deleted_rows: u64,
    pub deleted_bytes: u64,
}

/// Deletes the revisions that expired and those that were never completed. The current one stays, however old it is.
///
/// The store keeps the current revision and the latest before it, up to a number of revisions, rows and bytes. What is
/// more than that expires at once. After a clock that was set back, one of a time to come is still among the latest. When
/// it has to give way itself, it would expire before it was published. The store takes no such date, so this fails and
/// deletes nothing.
pub fn retain(writer: &mut StoreWriter, now: Timestamp) -> Result<RetainedRevisions, StoreError> {
    let (abandoned_before, now) = (now - ABANDONED_AFTER, now.as_millisecond());
    writer.transaction(RETAIN, |transaction| {
        let expired: Vec<String> = transaction
            .prepare(
                "WITH ranked AS (
                   SELECT
                     revisions.revision,
                     current.revision IS NOT NULL AS is_current,
                     ROW_NUMBER() OVER latest AS retained_position,
                     SUM(revisions.row_count) OVER latest AS retained_rows,
                     SUM(revisions.projection_bytes + revisions.support_bytes) OVER latest AS retained_bytes
                   FROM served_report_revisions AS revisions
                   LEFT JOIN served_report_current AS current ON current.revision = revisions.revision
                   WHERE revisions.complete = 1
                   WINDOW latest AS (
                     ORDER BY (current.revision IS NOT NULL) DESC, revisions.published_at DESC, revisions.revision DESC
                   )
                 )
                 SELECT revision FROM ranked
                 WHERE is_current = 0 AND (retained_position > ? OR retained_rows > ? OR retained_bytes > ?)",
            )?
            .query_map(params![MAX_REVISIONS, MAX_ROWS, MAX_BYTES], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for revision in &expired {
            transaction.execute(
                "UPDATE served_report_revisions SET expires_at = MIN(expires_at, ?)
                 WHERE revision = ? AND complete = 1",
                params![now, revision],
            )?;
        }
        let candidates: Vec<(String, u64, u64)> = transaction
            .prepare(
                "SELECT revision, row_count, projection_bytes + support_bytes FROM served_report_revisions
                 WHERE (complete = 0 AND published_at <= ?)
                   OR (
                     complete = 1 AND expires_at <= ?
                     AND revision NOT IN (SELECT revision FROM served_report_current)
                   )",
            )?
            .query_map(params![abandoned_before.as_millisecond(), now], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?
            .collect::<Result<_, _>>()?;
        let mut result = RetainedRevisions {
            expired: u64::try_from(expired.len()).unwrap_or(u64::MAX),
            ..RetainedRevisions::default()
        };
        for (revision, rows, bytes) in &candidates {
            transaction.execute("DELETE FROM served_report_revisions WHERE revision = ?", [revision])?;
            result.deleted += 1;
            result.deleted_rows += rows;
            result.deleted_bytes += bytes;
        }
        Ok(result)
    })
}
