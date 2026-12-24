//! The days and hours on the clocks of a zone, for the statements that count Sessions by them.

use jiff::Timestamp;
use jiff::civil::DateTime;
use jiff::tz::TimeZone;
use rusqlite::Connection;
use rusqlite::functions::{Context, FunctionFlags};

use crate::StoreFailure;

/// Gives the statements of a connection `local_day(ms)`, which is `YYYY-MM-DD`, and `local_hour(ms)`, from 0 to 23. Both
/// are null for a moment outside the years that a day is written for.
///
/// The `localtime` of SQLite asks the machine, which a server that is given its zone does not.
pub(crate) fn tell_time_in(connection: &Connection, zone: &TimeZone) -> Result<(), StoreFailure> {
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_DIRECTONLY;
    let of_day = zone.clone();
    connection.create_scalar_function("local_day", 1, flags, move |context| {
        let day = on_the_clock(context, &of_day)?.filter(|at| at.year() >= 0);
        Ok(day.map(|at| format!("{:04}-{:02}-{:02}", at.year(), at.month(), at.day())))
    })?;
    let of_hour = zone.clone();
    connection.create_scalar_function("local_hour", 1, flags, move |context| {
        Ok(on_the_clock(context, &of_hour)?.map(|at| i64::from(at.hour())))
    })?;
    Ok(())
}

fn on_the_clock(context: &Context<'_>, zone: &TimeZone) -> Result<Option<DateTime>, rusqlite::Error> {
    let at: Option<i64> = context.get(0)?;
    let second = at.and_then(|ms| Timestamp::from_second(ms / 1000).ok());
    Ok(second.map(|second| zone.to_datetime(second)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_moment_has_the_day_and_the_hour_of_the_zone() {
        let connection = Connection::open_in_memory().unwrap();
        tell_time_in(&connection, &TimeZone::get("America/New_York").unwrap()).unwrap();
        let told = |ms: Option<i64>| -> (Option<String>, Option<i64>) {
            connection
                .query_row("SELECT local_day(?1), local_hour(?1)", [ms], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })
                .unwrap()
        };
        let at = |day: &str, hour| (Some(day.to_owned()), Some(hour));
        assert_eq!(told(Some(1_766_552_400_000)), at("2025-12-24", 0));
        assert_eq!(told(Some(1_766_552_399_999)), at("2025-12-23", 23));
        // The hour that comes twice, and the one that is left out.
        assert_eq!(told(Some(1_762_061_400_000)), at("2025-11-02", 1));
        assert_eq!(told(Some(1_762_065_000_000)), at("2025-11-02", 1));
        assert_eq!(told(Some(1_741_503_600_000)), at("2025-03-09", 3));
        assert_eq!(told(None), (None, None));
        assert_eq!(told(Some(i64::MAX)), (None, None));
    }
}
