//! What a page shows of a whole revision before it asks for any list of it: when its first and last Session were active,
//! the harnesses and machines to choose from, and one Session of each provider. The Rust counterpart of the support read
//! of `packages/usage-store/src/focused-report-query-sqlite.ts`.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::{ExactJson, from_str};
use serde_json::Value;

use crate::StoreFailure;
use crate::served::{ServedRevision, finite_number, text};
use crate::session_row::SessionRow;
use crate::text_order::TextOrder;

/// No list of a [`ReportSupport`] is longer.
pub const MAX_SUPPORT_ITEMS: usize = 100;

#[derive(Debug)]
pub struct ReportSupport {
    /// The first and the last time a Session was active. `None` when no Session has a date.
    pub dates: Option<[Instant; 2]>,
    /// In the order of their names.
    pub harnesses: Beginning<String>,
    pub machines: Beginning<Machine>,
    /// The first row of each provider on each machine.
    pub provider_rows: Beginning<SessionRow>,
    /// What was published beside the rows, as it is stored. Whoever reads it has to judge it.
    pub stored: Value,
}

/// The first items of a list.
#[derive(Clone, Debug, PartialEq)]
pub struct Beginning<T> {
    pub items: Vec<T>,
    /// How many more the revision has.
    pub omitted: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Machine {
    pub id: String,
    /// Its identity when no row names it.
    pub label: String,
}

struct Summary {
    dates: Option<[Instant; 2]>,
    harnesses: u32,
    machines: u32,
    providers: u32,
}

pub fn report_support(revision: &ServedRevision<'_>, order: &TextOrder) -> Result<ReportSupport, StoreFailure> {
    let summary = Summary::read(revision)?;
    let harnesses = revision.query(
        &format!("SELECT DISTINCT harness FROM session_rows ORDER BY harness LIMIT {MAX_SUPPORT_ITEMS}"),
        Vec::new(),
        |row| Ok(text(row, 0)?.into_owned()),
    )?;
    let machines = revision.query(
        &format!(
            "SELECT machine_id, COALESCE(MIN(NULLIF(machine_label, '')), machine_id) AS label
            FROM session_rows WHERE machine_id <> '' GROUP BY machine_id
            ORDER BY label, machine_id LIMIT {MAX_SUPPORT_ITEMS}"
        ),
        Vec::new(),
        |row| {
            Ok(Machine {
                id: text(row, 0)?.into_owned(),
                label: text(row, 1)?.into_owned(),
            })
        },
    )?;
    let provider_rows = revision.query(
        &format!(
            "SELECT row_json FROM session_rows
            WHERE ordinal IN (SELECT MIN(ordinal) FROM session_rows GROUP BY provider_scope_key)
            ORDER BY ordinal LIMIT {MAX_SUPPORT_ITEMS}"
        ),
        Vec::new(),
        |row| SessionRow::parse(&text(row, 0)?, order),
    )?;
    Ok(ReportSupport {
        dates: summary.dates,
        harnesses: Beginning::of(harnesses, summary.harnesses),
        machines: Beginning::of(machines, summary.machines),
        provider_rows: Beginning::of(provider_rows, summary.providers),
        stored: stored_support(revision)?,
    })
}

impl<T> Beginning<T> {
    fn of(items: Vec<T>, count: u32) -> Self {
        let omitted = u64::from(count).saturating_sub(items.len() as u64);
        Self { items, omitted }
    }
}

impl Summary {
    fn read(revision: &ServedRevision<'_>) -> Result<Self, StoreFailure> {
        let summaries = revision.query(
            "SELECT
              MIN(active_time) AS first_time,
              MAX(active_time) AS last_time,
              COUNT(DISTINCT harness) AS harness_count,
              COUNT(DISTINCT NULLIF(machine_id, '')) AS machine_count,
              COUNT(DISTINCT provider_scope_key) AS provider_count
            FROM session_rows",
            Vec::new(),
            |row| {
                let times = [finite_number(row, "first_time")?, finite_number(row, "last_time")?];
                Ok(Self {
                    dates: dates_of(times)?,
                    harnesses: row.get("harness_count")?,
                    machines: row.get("machine_count")?,
                    providers: row.get("provider_count")?,
                })
            },
        )?;
        summaries
            .into_iter()
            .next()
            .ok_or_else(|| StoreFailure::corrupt("Served revision query answered nothing"))
    }
}

/// A number that is no date fails the read. The last time is no number when any is a text, and the first one stands for
/// both then.
fn dates_of([first, last]: [Option<f64>; 2]) -> Result<Option<[Instant; 2]>, StoreFailure> {
    let Some((first, last)) = first.or(last).zip(last.or(first)) else {
        return Ok(None);
    };
    let instant = |time: f64| {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "a date is whole, and none is out of this range"
        )]
        Instant::from_ms(time as i64)
            .ok_or_else(|| StoreFailure::corrupt("Served report revision holds no usable date"))
    };
    Ok(Some([instant(first)?, instant(last)?]))
}

/// The same as JSON that can be written again byte for byte, for a read of the whole report. It also refuses a support that
/// lost some of its bytes.
pub fn whole_support(revision: &ServedRevision<'_>) -> Result<ExactJson, StoreFailure> {
    let supports = revision.query(
        "SELECT support_json, length(CAST(support_json AS BLOB)) FROM served_report_support WHERE revision = ?1",
        Vec::new(),
        |row| {
            let support = ExactJson::read(&text(row, 0)?).map_err(|error| unreadable(&error))?;
            Ok((support, row.get::<_, i64>(1)?))
        },
    )?;
    supports
        .into_iter()
        .next()
        .filter(|(_, bytes)| *bytes == revision.manifest().support_bytes)
        .map(|(support, _)| support)
        .ok_or_else(|| StoreFailure::corrupt("Served report revision support is invalid"))
}

fn unreadable(error: &serde_json::Error) -> StoreFailure {
    StoreFailure::corrupt(format!("Report revision contains an invalid support context: {error}"))
}

/// What was published beside the rows, as it is stored. Whoever reads it has to judge it.
pub fn stored_support(revision: &ServedRevision<'_>) -> Result<Value, StoreFailure> {
    let supports = revision.query(
        "SELECT support_json FROM served_report_support WHERE revision = ?1",
        Vec::new(),
        |row| from_str(&text(row, 0)?).map_err(|error| unreadable(&error)),
    )?;
    supports
        .into_iter()
        .next()
        .ok_or_else(|| StoreFailure::corrupt("Report revision is missing its support context"))
}
