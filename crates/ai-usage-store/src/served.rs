//! A published revision of the report: which one a request reads, whether it may still be read, and the reads of its rows.
//!
//! The engine publishes a revision whole and never changes it. The newest one is current. An earlier one can be read until
//! it expires, so that a list that a page has begun stays the same to its end. The Rust counterpart of the reading half
//! of `packages/usage-store/src/served-report-store.ts`.

use std::borrow::Cow;
use std::cell::Cell;
use std::fmt::Display;
use std::ops::ControlFlow;

use ai_usage_domain::quota::instant::instant_ms;
use jiff::tz::TimeZone;
use rusqlite::types::{Value as Binding, ValueRef};
use rusqlite::{Connection, ErrorCode, OptionalExtension as _, Row, RowIndex, Statement, params_from_iter};

use crate::local_time::tell_time_in;
use crate::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};

const READ: &str = "readServedReportRevision";

/// The version of the tables that a revision fills. Another one is of another version of the application.
pub const PROJECTION_VERSION: i64 = 18;

const MAX_REVISION_LENGTH: usize = 160;
const MAX_PUBLISHED_BYTES: i64 = 128 * 1024 * 1024;
const MAX_PROJECTION_BYTES: i64 = 512 * 1024 * 1024;
/// What a report holds at most, and a little more for what is read beside its rows.
const MAX_ROWS_READ: usize = 50_000 + 1024;
const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

/// The tables a read names. It sees nothing of the other revisions through them. The revision is the first parameter.
const TABLES: &str = "session_rows AS (
  SELECT * FROM served_report_rows WHERE revision = ?1
),
session_model_segments AS (
  SELECT * FROM served_session_model_segments WHERE revision = ?1
),
session_model_filter_keys AS (
  SELECT * FROM served_session_model_filter_keys WHERE revision = ?1
)";

const COLUMNS: &str = "revisions.revision, revisions.capture_fingerprint, revisions.private_capture_fingerprint, \
    revisions.config_fingerprint, revisions.usage_store_generation, revisions.machine_fleet_generation, \
    revisions.projection_schema_version, revisions.generated_at, revisions.published_at, revisions.expires_at, \
    revisions.row_count, revisions.segment_count, revisions.filter_key_count, revisions.rows_bytes, \
    revisions.support_bytes, revisions.projection_bytes";

/// What was published, and when.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ServedManifest {
    pub revision: String,
    /// The digest of everything that the revision was made from and that a page may see.
    pub capture_fingerprint: String,
    /// Milliseconds since 1970. The current revision is read after it too.
    pub expires_at: i64,
    pub generated_at: String,
    pub published_at: i64,
    pub rows_bytes: i64,
    pub support_bytes: i64,
}

/// One revision, open for the reads of one request.
#[derive(Debug)]
pub struct ServedRevision<'a> {
    connection: &'a Connection,
    manifest: ServedManifest,
    rows_left: Cell<usize>,
}

impl ServedRevision<'_> {
    /// Reads the revision that is named, or the current one. A failure says whether the revision is unknown
    /// ([`RevisionUnavailable`](StoreErrorReason::RevisionUnavailable)) or no longer there
    /// ([`RevisionExpired`](StoreErrorReason::RevisionExpired)). `now` is in milliseconds since 1970.
    pub fn read<T>(
        snapshot: &StoreSnapshot,
        wanted: Option<&str>,
        now: i64,
        read: impl FnOnce(&ServedRevision<'_>) -> Result<T, StoreFailure>,
    ) -> Result<T, StoreError> {
        Self::read_when(snapshot, wanted, || now, read)
    }

    /// The same for whoever may have waited long for the store. The clock is only read once the revision was found, so that
    /// one that expired meanwhile is not taken for one that is there.
    pub fn read_when<T>(
        snapshot: &StoreSnapshot,
        wanted: Option<&str>,
        now: impl FnOnce() -> i64,
        read: impl FnOnce(&ServedRevision<'_>) -> Result<T, StoreFailure>,
    ) -> Result<T, StoreError> {
        snapshot.read(READ, |connection| {
            ServedRevision::open(connection, wanted, now)
                .and_then(|revision| read(&revision))
                .map_err(of_served_read)
        })
    }

    pub const fn manifest(&self) -> &ServedManifest {
        &self.manifest
    }

    /// Lets the statements that follow call `local_day(ms)` and `local_hour(ms)` for the clocks of this zone.
    pub fn tell_time_in(&self, zone: &TimeZone) -> Result<(), StoreFailure> {
        tell_time_in(self.connection, zone)
    }

    /// Runs one statement on the rows of this revision, which it calls `session_rows`, `session_model_segments` and
    /// `session_model_filter_keys`. It is a `SELECT`, or a `WITH` whose own tables follow these.
    pub(crate) fn query<T>(
        &self,
        sql: &str,
        bindings: Vec<Binding>,
        mut read: impl FnMut(&Row<'_>) -> Result<T, StoreFailure>,
    ) -> Result<Vec<T>, StoreFailure> {
        let mut found = Vec::new();
        self.query_until(sql, bindings, |row| {
            found.push(read(row)?);
            Ok(ControlFlow::Continue(()))
        })?;
        Ok(found)
    }

    /// The same, for a reader that may have enough before the last row. The rows after that one are not made, and do not
    /// count for the budget of the request. Those that the reader leaves out do.
    pub(crate) fn query_until(
        &self,
        sql: &str,
        bindings: Vec<Binding>,
        mut read: impl FnMut(&Row<'_>) -> Result<ControlFlow<()>, StoreFailure>,
    ) -> Result<(), StoreFailure> {
        let mut statement = self.prepare(sql)?;
        let revision = Binding::Text(self.manifest.revision.clone());
        let mut rows = statement.query(params_from_iter(std::iter::once(revision).chain(bindings)))?;
        while let Some(row) = rows.next()? {
            self.count_rows(1)?;
            if read(row)?.is_break() {
                break;
            }
        }
        Ok(())
    }

    /// The statement that [`query`](Self::query) runs, for a read of the whole report. It answers with as many rows as were
    /// published, so whoever runs it counts them and keeps little of each. The revision is its first parameter.
    pub(crate) fn prepare(&self, sql: &str) -> Result<Statement<'_>, StoreFailure> {
        let sql = with_tables(sql);
        #[cfg(test)]
        plans::note(self.connection, &sql)?;
        Ok(self.connection.prepare(&sql)?)
    }

    /// Counts rows for the budget, also those that only the TypeScript application reads for the same answer. So a request
    /// needs too many in both or in none.
    pub fn count_rows(&self, rows: usize) -> Result<(), StoreFailure> {
        let left = self.rows_left.get().checked_sub(rows).ok_or_else(|| {
            StoreFailure::stated(
                StoreErrorReason::InvalidInput,
                "Served revision query exceeded its row budget",
            )
        })?;
        self.rows_left.set(left);
        Ok(())
    }
}

impl<'a> ServedRevision<'a> {
    fn open(connection: &'a Connection, wanted: Option<&str>, now: impl FnOnce() -> i64) -> Result<Self, StoreFailure> {
        let unavailable = || {
            StoreFailure::stated(
                StoreErrorReason::RevisionUnavailable,
                wanted.map_or_else(
                    || "No current served report revision is available".to_owned(),
                    |revision| format!("Revision {revision} is unavailable"),
                ),
            )
        };
        if wanted.is_some_and(|revision| !is_revision(revision)) {
            return Err(unavailable());
        }
        let record = Record::find(connection, wanted)?.ok_or_else(unavailable)?;
        if !record.is_current && record.expires_at <= now() {
            return Err(StoreFailure::stated(
                StoreErrorReason::RevisionExpired,
                format!("Revision {} expired at {}", record.revision, record.expires_at),
            ));
        }
        record.require_whole(connection)?;
        let revision = Self {
            connection,
            manifest: record.into_manifest()?,
            rows_left: Cell::new(MAX_ROWS_READ),
        };
        if wanted.is_some() {
            // The version of its projection. Only the hours of a period are counted without it there, and never come close.
            revision.count_rows(1)?;
        }
        Ok(revision)
    }
}

/// Whether a text can be the name of a revision.
pub fn is_revision(text: &str) -> bool {
    text.len() <= MAX_REVISION_LENGTH
        && text.starts_with(|first: char| first.is_ascii_alphanumeric())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

struct Record {
    revision: String,
    is_current: bool,
    capture_fingerprint: String,
    private_capture_fingerprint: String,
    config_fingerprint: String,
    usage_store_generation: i64,
    machine_fleet_generation: i64,
    projection_version: i64,
    generated_at: String,
    published_at: i64,
    expires_at: i64,
    row_count: i64,
    segment_count: i64,
    filter_key_count: i64,
    rows_bytes: i64,
    support_bytes: i64,
    projection_bytes: i64,
}

impl Record {
    fn find(connection: &Connection, wanted: Option<&str>) -> Result<Option<Self>, StoreFailure> {
        let Some(revision) = wanted else {
            let sql = format!(
                "SELECT {COLUMNS}, 1 AS is_current
                FROM served_report_current AS current
                INNER JOIN served_report_revisions AS revisions USING (revision)
                WHERE current.singleton = 1 AND revisions.complete = 1"
            );
            return Ok(connection.query_row(&sql, [], Self::of_row).optional()?);
        };
        let sql = format!(
            "SELECT {COLUMNS}, CASE WHEN current.revision IS NULL THEN 0 ELSE 1 END AS is_current
            FROM served_report_revisions AS revisions
            LEFT JOIN served_report_current AS current
              ON current.singleton = 1 AND current.revision = revisions.revision
            WHERE revisions.revision = ? AND revisions.complete = 1"
        );
        Ok(connection.query_row(&sql, [revision], Self::of_row).optional()?)
    }

    fn of_row(row: &Row<'_>) -> Result<Self, rusqlite::Error> {
        Ok(Self {
            revision: row.get("revision")?,
            is_current: row.get("is_current")?,
            capture_fingerprint: row.get("capture_fingerprint")?,
            private_capture_fingerprint: row.get("private_capture_fingerprint")?,
            config_fingerprint: row.get("config_fingerprint")?,
            usage_store_generation: row.get("usage_store_generation")?,
            machine_fleet_generation: row.get("machine_fleet_generation")?,
            projection_version: row.get("projection_schema_version")?,
            generated_at: row.get("generated_at")?,
            published_at: row.get("published_at")?,
            expires_at: row.get("expires_at")?,
            row_count: row.get("row_count")?,
            segment_count: row.get("segment_count")?,
            filter_key_count: row.get("filter_key_count")?,
            rows_bytes: row.get("rows_bytes")?,
            support_bytes: row.get("support_bytes")?,
            projection_bytes: row.get("projection_bytes")?,
        })
    }

    /// Refuses a revision that lost some of its rows, or that is larger than any that is published.
    fn require_whole(&self, connection: &Connection) -> Result<(), StoreFailure> {
        let is_whole: Option<bool> = connection
            .query_row(
                "SELECT
                  (SELECT COUNT(*) FROM served_report_rows WHERE revision = ?1) = ?2
                  AND (SELECT COUNT(*) FROM served_session_model_segments WHERE revision = ?1) = ?3
                  AND (SELECT COUNT(*) FROM served_session_model_filter_keys WHERE revision = ?1) = ?4
                  AND (SELECT support_bytes FROM served_report_support WHERE revision = ?1) = ?5
                  AND (SELECT context_bytes FROM served_report_local_context WHERE revision = ?1) + ?5 + ?6 <= ?7",
                (
                    &self.revision,
                    self.row_count,
                    self.segment_count,
                    self.filter_key_count,
                    self.support_bytes,
                    self.rows_bytes,
                    MAX_PUBLISHED_BYTES,
                ),
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        if is_whole == Some(true) && self.projection_bytes <= MAX_PROJECTION_BYTES {
            return Ok(());
        }
        Err(StoreFailure::corrupt(format!(
            "Served report revision {} failed count or byte validation",
            self.revision
        )))
    }

    fn into_manifest(self) -> Result<ServedManifest, StoreFailure> {
        if self.projection_version != PROJECTION_VERSION {
            return Err(StoreFailure::corrupt(format!(
                "Served report revision projection schema {} is not the supported projection schema {PROJECTION_VERSION}",
                self.projection_version
            )));
        }
        let digests = [
            &self.capture_fingerprint,
            &self.config_fingerprint,
            &self.private_capture_fingerprint,
        ];
        let counts = [
            self.expires_at,
            self.machine_fleet_generation,
            self.projection_bytes,
            self.published_at,
            self.row_count,
            self.rows_bytes,
            self.support_bytes,
            self.usage_store_generation,
        ];
        let is_valid = is_revision(&self.revision)
            && digests.into_iter().all(|digest| is_digest(digest))
            && instant_ms(&self.generated_at).is_some()
            && counts.iter().all(|count| (0..=MAX_SAFE_INTEGER).contains(count))
            && self.expires_at >= self.published_at;
        if !is_valid {
            return Err(StoreFailure::corrupt("Served report revision metadata is invalid"));
        }
        Ok(ServedManifest {
            revision: self.revision,
            capture_fingerprint: self.capture_fingerprint,
            expires_at: self.expires_at,
            generated_at: self.generated_at,
            published_at: self.published_at,
            rows_bytes: self.rows_bytes,
            support_bytes: self.support_bytes,
        })
    }
}

fn is_digest(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn with_tables(sql: &str) -> String {
    match sql.trim_start().strip_prefix("WITH ") {
        Some(rest) => format!("WITH {TABLES},\n{rest}"),
        None => format!("WITH {TABLES}\n{sql}"),
    }
}

/// A revision is written whole, so whatever SQLite cannot make of it is damage. A read that was given up says nothing of
/// the store.
fn of_served_read(failure: StoreFailure) -> StoreFailure {
    let is_given_up = matches!(
        &failure,
        StoreFailure::Sqlite(error) if error.sqlite_error_code() == Some(ErrorCode::OperationInterrupted)
    );
    if is_given_up || failure.reason_of_read() != StoreErrorReason::StorageFailure {
        return failure;
    }
    StoreFailure::corrupt(failure.to_string())
}

/// A text column. Bytes that are no character read as U+FFFD, as in the TypeScript application.
pub(crate) fn text<'a>(row: &'a Row<'_>, column: impl RowIndex + Display) -> Result<Cow<'a, str>, StoreFailure> {
    optional_text(row, column)?.ok_or_else(|| no_value(column))
}

pub(crate) fn optional_text<'a>(
    row: &'a Row<'_>,
    column: impl RowIndex + Display,
) -> Result<Option<Cow<'a, str>>, StoreFailure> {
    match row.get_ref(column)? {
        ValueRef::Null => Ok(None),
        ValueRef::Text(text) => Ok(Some(String::from_utf8_lossy(text))),
        ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => Err(no_value(column)),
    }
}

/// A number column, whole or not.
pub(crate) fn number(row: &Row<'_>, column: impl RowIndex + Display) -> Result<f64, StoreFailure> {
    optional_number(row, column)?.ok_or_else(|| no_value(column))
}

pub(crate) fn optional_number(row: &Row<'_>, column: impl RowIndex + Display) -> Result<Option<f64>, StoreFailure> {
    let value = row.get_ref(column)?;
    if value == ValueRef::Null {
        return Ok(None);
    }
    number_of(value).map(Some).ok_or_else(|| no_value(column))
}

/// A number column of rows that are read although one of them is damaged. `None` for all that is no finite number.
pub(crate) fn finite_number(row: &Row<'_>, column: impl RowIndex) -> Result<Option<f64>, StoreFailure> {
    Ok(number_of(row.get_ref(column)?).filter(|number| number.is_finite()))
}

#[expect(clippy::cast_precision_loss, reason = "JavaScript reads the integers of SQLite so")]
fn number_of(value: ValueRef<'_>) -> Option<f64> {
    match value {
        ValueRef::Integer(number) => Some(number as f64),
        ValueRef::Real(number) => Some(number),
        ValueRef::Null | ValueRef::Text(_) | ValueRef::Blob(_) => None,
    }
}

fn no_value(column: impl Display) -> StoreFailure {
    StoreFailure::corrupt(format!("Served report revision holds no usable {column}"))
}

#[cfg(test)]
mod plans {
    use std::cell::RefCell;

    use ai_usage_domain::instant::Instant;
    use ai_usage_domain::served_row::SortField;
    use ai_usage_domain::usage_row::SessionOrigin;
    use ai_usage_platform::clock::Clock;
    use ai_usage_store_writer::StoreWriter;

    use super::*;
    use crate::session_anchor::SessionAnchor;
    use crate::session_filter::{LocalTimeCell, SessionFilter, SessionSort};
    use crate::session_read::{self, SessionSource};
    use crate::text_order::TextOrder;
    use crate::{report_activity, report_breakdown};

    thread_local! {
        /// How SQLite finds the rows of each statement that this thread prepared.
        static PLANS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    pub(super) fn note(connection: &Connection, sql: &str) -> Result<(), StoreFailure> {
        let mut statement = connection.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
        let steps = statement.raw_query().mapped(|row| row.get::<_, String>(3));
        let steps = steps.collect::<Result<Vec<_>, _>>()?;
        PLANS.with_borrow_mut(|plans| plans.push(steps.join("\n")));
        Ok(())
    }

    /// A store holds many reports, and a page waits for these.
    #[test]
    fn no_read_goes_through_the_rows_of_other_reports() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("store.sqlite");
        drop(StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap());
        let connection = Connection::open(&path).unwrap();
        tell_time_in(&connection, &TimeZone::UTC).unwrap();
        let revision = ServedRevision {
            connection: &connection,
            manifest: ServedManifest {
                revision: "one".to_owned(),
                capture_fingerprint: String::new(),
                expires_at: 0,
                generated_at: String::new(),
                published_at: 0,
                rows_bytes: 0,
                support_bytes: 0,
            },
            rows_left: Cell::new(MAX_ROWS_READ),
        };
        let some = || vec!["some".to_owned()];
        let all = SessionFilter {
            campaign_keys: some(),
            harnesses: some(),
            local_time: Some(LocalTimeCell { hour: 1, weekday: 1 }),
            machine_ids: some(),
            model_keys: some(),
            origins: vec![SessionOrigin::Human],
            project_keys: some(),
            providers: some(),
            text: "some".to_owned(),
            from: Instant::from_ms(0),
            to: Instant::from_ms(1),
        };
        let sort = [SessionSort {
            field: SortField::Cost,
            is_descending: true,
        }];
        let source = SessionSource {
            harness: "some",
            machine_id: "some",
            source_session_id: "some",
        };
        let order = TextOrder::new().unwrap();
        for filter in [&SessionFilter::default(), &all] {
            session_read::session_totals(&revision, filter).unwrap();
            session_read::campaign_items(&revision, filter, &sort).unwrap();
            session_read::campaign_children(&revision, "some", filter, &sort, (10, 0), &order).unwrap();
            session_read::session_neighbors(&revision, "some", filter, &sort, &order).unwrap();
            report_breakdown::group_lists(&revision, filter).unwrap();
            report_breakdown::project_figures(&revision, filter).unwrap();
            report_breakdown::flow_parts(&revision, filter).unwrap();
            report_activity::active_hours(&revision, filter).unwrap();
        }
        session_read::session_by_id(&revision, "some", &order).unwrap();
        session_read::session_of_source(&revision, source, &order).unwrap();
        SessionAnchor::read(&revision, "some").unwrap();
        let plans = PLANS.take();
        for plan in &plans {
            assert!(plan.contains(" served_") && !plan.contains("SCAN served_"), "{plan}");
        }
    }
}
