//! The rows of a whole report as they were published: each Session with its counters and its source, and nothing of how a
//! list shows it. The Rust counterpart of the row half of `queryServedReportRevisionSlices` in
//! `packages/usage-store/src/served-report-store.ts`.
//!
//! A report may hold 50,000 Sessions, so whoever reads them keeps what it needs of each row and reads the row again when
//! its turn comes.

use std::borrow::Cow;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use rusqlite::Statement;
use serde_json::{Map, Value};

use crate::served::{ServedRevision, text};
use crate::text_order::TextOrder;
use crate::usage_row::{REQUIRED, has_valid_totals, is_valid_member};
use crate::{StoreErrorReason, StoreFailure};

/// The most Sessions that one machine exports.
const MAX_LOCAL_ROWS: i64 = 50_000;
/// What tells that there are more of them.
const READ_LOCAL: &str = "queryServedReportRevisionLocalSnapshot";
const OF_THIS_MACHINE: &str = "FROM session_rows WHERE source_authority = 'local-observed' AND machine_id = ?2";

/// The members that belong to the store and not to a report.
const OF_THE_STORE: [&str; 4] = ["contentHash", "rowKey", "sourceFingerprint", "status"];

/// A row that keeps every rule of a report.
#[derive(Debug)]
pub struct SourceRow {
    /// Its place in the revision, which [`SourceRows::read`] takes.
    pub ordinal: i64,
    /// Names the row in links and in lists.
    pub row_id: String,
    json: ExactJson,
}

impl SourceRow {
    pub fn parse(ordinal: i64, row_id: String, json: &str, order: &TextOrder) -> Result<Self, StoreFailure> {
        ExactJson::read(json)
            .ok()
            .filter(|json| json.value().as_object().is_some_and(|row| is_source_row(row, order)))
            .map(|json| Self { ordinal, row_id, json })
            .ok_or_else(|| StoreFailure::corrupt("Served report revision contains an invalid serialized row"))
    }

    pub fn member(&self, name: &str) -> Option<&Value> {
        self.json.value().get(name)
    }

    /// A text as SQLite holds it.
    pub fn text(&self, name: &str) -> Option<String> {
        let text = self.member(name)?.as_str()?;
        Some(self.stored(text).into_owned())
    }

    /// `None` as well for a row that says nothing of where it was read.
    pub fn source_text(&self, name: &str) -> Option<String> {
        let text = self.member("source")?.get(name)?.as_str()?;
        Some(self.stored(text).into_owned())
    }

    /// A text of a member as SQLite holds it, which is another one when half of a character is left in it.
    pub fn stored<'a>(&self, text: &'a str) -> Cow<'a, str> {
        self.json.stored(text)
    }

    /// How many bytes the row has as `JSON.stringify` writes it.
    fn written_bytes(&self) -> usize {
        self.json.spelled(&stringify(self.json.value())).len()
    }
}

/// Whether a row keeps every rule of a report. It may say nothing of where it was read.
pub fn is_source_row(row: &Map<String, Value>, order: &TextOrder) -> bool {
    REQUIRED
        .iter()
        // The store needs to know where a row was read, a report does not.
        .filter(|name| !OF_THE_STORE.contains(name) && **name != "source")
        .all(|name| row.contains_key(*name))
        && row.iter().all(|(name, value)| match name.as_str() {
            // The one spelling of `Date.toISOString`.
            "activeDate" | "date" | "endDate" => {
                value.is_null() || value.as_str().is_some_and(|text| Instant::parse(text).is_some())
            }
            name => !OF_THE_STORE.contains(&name) && is_valid_member(name, value, order),
        })
        // An origin that is missing is explained, one that is there is not.
        && !(row.contains_key("origin") && row.contains_key("originProvenance"))
        && has_valid_totals(row)
}

/// Shows every row of the revision, in the order it was published in. A row that breaks a rule fails the whole read: a
/// report without it would say less than what was used.
pub fn visit_source_rows(
    revision: &ServedRevision<'_>,
    order: &TextOrder,
    mut visit: impl FnMut(SourceRow),
) -> Result<(), StoreFailure> {
    let mut statement =
        revision.prepare("SELECT ordinal, row_id, source_row_json FROM session_rows ORDER BY ordinal")?;
    let mut rows = statement.query([&revision.manifest().revision])?;
    // The rows are one list, whose brackets and commas count as well.
    let mut bytes = "[]".len();
    let mut separator = 0;
    while let Some(row) = rows.next()? {
        revision.count_rows(1)?;
        let read = SourceRow::parse(row.get(0)?, text(row, 1)?.into_owned(), &text(row, 2)?, order)?;
        bytes += separator + read.written_bytes();
        separator = ",".len();
        visit(read);
    }
    if i64::try_from(bytes).ok() != Some(revision.manifest().rows_bytes) {
        return Err(StoreFailure::corrupt(
            "Served report revision row bytes do not match metadata",
        ));
    }
    Ok(())
}

/// Shows the rows of the Sessions that this machine read itself, in the order they were published in. The Rust counterpart
/// of the rows of `queryServedReportRevisionLocalSnapshot`.
pub fn visit_local_rows(
    revision: &ServedRevision<'_>,
    machine_id: &str,
    order: &TextOrder,
    mut visit: impl FnMut(&ExactJson) -> Result<(), StoreFailure>,
) -> Result<(), StoreFailure> {
    let parameters = (&revision.manifest().revision, machine_id);
    let mut counting = revision.prepare(&format!("SELECT count(*) {OF_THIS_MACHINE}"))?;
    if counting.query_row(parameters, |row| row.get::<_, i64>(0))? > MAX_LOCAL_ROWS {
        return Err(StoreFailure::Stated {
            reason: StoreErrorReason::InvalidInput,
            message: format!("Served local snapshot exceeds {MAX_LOCAL_ROWS} rows"),
            operation: Some(READ_LOCAL),
        });
    }
    let mut statement = revision.prepare(&format!("SELECT source_row_json {OF_THIS_MACHINE} ORDER BY ordinal"))?;
    let mut rows = statement.query(parameters)?;
    while let Some(row) = rows.next()? {
        revision.count_rows(1)?;
        let json = ExactJson::read(&text(row, 0)?).ok();
        let json = json.filter(|json| json.value().as_object().is_some_and(|row| is_source_row(row, order)));
        let invalid = || StoreFailure::corrupt("Served local snapshot contains an invalid serialized row");
        visit(&json.ok_or_else(invalid)?)?;
    }
    Ok(())
}

/// Reads the rows of one revision again, one at a time and in any order. It gives them as they are stored:
/// [`visit_source_rows`] judged them, and a revision never changes.
#[derive(Debug)]
pub struct SourceRows<'a> {
    revision: &'a str,
    statement: Statement<'a>,
}

impl<'a> SourceRows<'a> {
    pub fn of(revision: &'a ServedRevision<'_>) -> Result<Self, StoreFailure> {
        Ok(Self {
            revision: &revision.manifest().revision,
            statement: revision.prepare("SELECT source_row_json FROM session_rows WHERE ordinal = ?2")?,
        })
    }

    pub fn read(&mut self, ordinal: i64) -> Result<String, StoreFailure> {
        let mut rows = self.statement.query((self.revision, ordinal))?;
        match rows.next()? {
            Some(row) => Ok(text(row, 0)?.into_owned()),
            None => Err(StoreFailure::corrupt("Served report revision rows are incomplete")),
        }
    }
}
