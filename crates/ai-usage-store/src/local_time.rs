//! The days on the clocks of a zone, for the statements that count Sessions by them.

use jiff::Timestamp;
use jiff::civil::DateTime;
use jiff::tz::TimeZone;
use rusqlite::Connection;
use rusqlite::functions::{Context, FunctionFlags};
use rusqlite::types::ValueRef;

use crate::StoreFailure;

/// Gives the statements of a connection `local_day(ms)`, which is `YYYY-MM-DD`, or null for a moment outside the
/// years that a day is written for.
///
/// The `localtime` of SQLite asks the machine, which a server that is given its zone does not.
pub(crate) fn tell_time_in(connection: &Connection, zone: &TimeZone) -> Result<(), StoreFailure> {
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_DIRECTONLY;
    let zone = zone.clone();
    connection.create_scalar_function("local_day", 1, flags, move |context| {
        let day = on_the_clock(context, &zone).filter(|at| at.year() >= 0);
        Ok(day.map(|at| format!("{:04}-{:02}-{:02}", at.year(), at.month(), at.day())))
    })?;
    Ok(())
}

fn on_the_clock(context: &Context<'_>, zone: &TimeZone) -> Option<DateTime> {
    let second = match context.get_raw(0) {
        ValueRef::Integer(ms) => Some(ms / 1000),
        // SQLite rounds a moment to the millisecond.
        #[expect(
            clippy::cast_possible_truncation,
            reason = "a number past the last date is still past it"
        )]
        ValueRef::Real(ms) => Some(((ms + 0.5).floor() as i64).div_euclid(1000)),
        ValueRef::Null | ValueRef::Text(_) | ValueRef::Blob(_) => None,
    };
    let at = second.and_then(|second| Timestamp::from_second(second).ok());
    at.map(|at| zone.to_datetime(at))
}

#[cfg(test)]
mod tests {
    use rusqlite::types::Value;

    use super::*;

    #[test]
    fn a_moment_has_the_day_of_the_zone() {
        let connection = Connection::open_in_memory().unwrap();
        tell_time_in(&connection, &TimeZone::get("America/New_York").unwrap()).unwrap();
        let told = |ms: Value| -> Option<String> {
            connection
                .query_row("SELECT local_day(?1)", [ms], |row| row.get(0))
                .unwrap()
        };
        let day = |day: &str| Some(day.to_owned());
        assert_eq!(told(Value::Integer(1_766_552_400_000)), day("2025-12-24"));
        assert_eq!(told(Value::Integer(1_766_552_399_999)), day("2025-12-23"));
        assert_eq!(told(Value::Real(1_766_552_399_999.4)), day("2025-12-23"));
        assert_eq!(told(Value::Real(1_766_552_399_999.5)), day("2025-12-24"));
        assert_eq!(told(Value::Null), None);
        assert_eq!(told(Value::Integer(i64::MAX)), None);
    }
}
