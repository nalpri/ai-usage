//! How many Sessions were active in each hour. The Rust counterpart of `readSessionsByLocalHour` in
//! `packages/usage-store/src/focused-report-query-sqlite.ts`.

use crate::StoreFailure;
use crate::served::{ServedRevision, number, optional_text};
use crate::session_filter::{Condition, SessionFilter};

/// The Sessions that were last active in one hour, on the clocks that [`ServedRevision::tell_time_in`] set.
#[derive(Clone, Debug, PartialEq)]
pub struct ActiveHour {
    /// As `YYYY-MM-DD`, and the hour of it. `None` for a moment that no day is written for.
    pub at: Option<(String, u8)>,
    pub sessions: u32,
    /// The last moment of them, in milliseconds since 1970.
    pub latest: f64,
}

/// In the order of the hours.
pub fn active_hours(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<Vec<ActiveHour>, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "SELECT
          local_day(active_time) AS day_key,
          local_hour(active_time) AS hour,
          COUNT(*) AS sessions,
          MAX(active_time) AS latest
        FROM session_rows
        WHERE {sql} AND active_time IS NOT NULL
        GROUP BY day_key, hour
        ORDER BY day_key, hour"
    );
    revision.query(&sql, bindings, |row| {
        let day = optional_text(row, "day_key")?;
        Ok(ActiveHour {
            at: match day {
                Some(day) => Some((day.into_owned(), row.get("hour")?)),
                None => None,
            },
            sessions: row.get("sessions")?,
            latest: number(row, "latest")?,
        })
    })
}
