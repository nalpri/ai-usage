//! What the RTK tool saved in each Session. RTK keeps the commands whose output it shortened, and does not know of any
//! Session: a command belongs to the one that ran there at that time.

mod windows;

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::PathBuf;

use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, RtkSavings};
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use tokio_util::sync::CancellationToken;

use crate::foreign_database::{self, Unread};
use crate::warning::CollectionWarning;
pub use windows::Window;
use windows::Windows;

const COMMANDS: &str =
    "SELECT timestamp, project_path, input_tokens, output_tokens, saved_tokens FROM commands WHERE saved_tokens > 0";

#[derive(Debug, Default)]
pub struct RtkCollection {
    /// By the place of the window that each Session has. The others saved nothing.
    pub savings: BTreeMap<usize, RtkSavings>,
    pub warning: Option<CollectionWarning>,
}

/// Gives each command to one of the windows, from the first of these databases that is there. One that cannot be read
/// gives nothing at all, and neither does a collection that is cancelled.
pub fn collect(databases: &[PathBuf], windows: &[Option<Window>], cancellation: &CancellationToken) -> RtkCollection {
    let database = databases.iter().find(|path| path.exists());
    let Some(path) = database.filter(|_| windows.iter().any(Option::is_some)) else {
        return RtkCollection::default();
    };
    match foreign_database::read(path, cancellation, |connection| add_up(connection, windows)) {
        Ok((savings, rejected)) => RtkCollection {
            savings,
            warning: (rejected > 0).then(|| CollectionWarning {
                operation: "metricValidation",
                detail: format!("{}: {rejected} commands whose counts make no sense", path.display()),
                ..CollectionWarning::default()
            }),
        },
        Err(unread) => RtkCollection {
            savings: BTreeMap::new(),
            warning: Some(CollectionWarning {
                operation: unread.operation(),
                detail: format!("{}: {unread}", path.display()),
                ..CollectionWarning::default()
            }),
        },
    }
}

/// What was saved in each window, and how many commands were left out because their counts make no sense.
fn add_up(connection: &Connection, windows: &[Option<Window>]) -> Result<(BTreeMap<usize, RtkSavings>, u64), Unread> {
    let mut windows = Windows::new(windows);
    let zone = TimeZone::system();
    let mut savings: BTreeMap<usize, RtkSavings> = BTreeMap::new();
    let mut rejected = 0;
    let mut statement = connection.prepare(COMMANDS)?;
    let mut rows = statement.query(())?;
    while let Some(row) = rows.next()? {
        let Some(command) = savings_of(row)? else {
            rejected += 1;
            continue;
        };
        let (Some(time), Some(directory)) = (text(row.get_ref(0)?), text(row.get_ref(1)?)) else {
            continue;
        };
        let Some(place) = time_of(&time, &zone).and_then(|time| windows.narrowest(&directory, time)) else {
            continue;
        };
        let sum = match savings.get(&place) {
            Some(before) => sum(before, &command),
            None => Some(command),
        };
        match sum {
            Some(sum) => drop(savings.insert(place, sum)),
            None => rejected += 1,
        }
    }
    Ok((savings, rejected))
}

/// A text as JavaScript reads it: bytes that are no UTF-8 stand for a character that says so.
fn text(value: ValueRef<'_>) -> Option<Cow<'_, str>> {
    match value {
        ValueRef::Text(bytes) => Some(String::from_utf8_lossy(bytes)),
        ValueRef::Null | ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
    }
}

/// When a command ran. RTK writes ISO 8601. A date that a program in Rust prints is read as well, which has a blank
/// before its offset: `2026-07-15 10:00:00.123456789 +00:00`, or `UTC` there, or the hours of the offset alone.
fn time_of(text: &str, zone: &TimeZone) -> Option<i64> {
    instant_ms_in(text, zone).or_else(|| {
        let (day, rest) = text.split_once(' ')?;
        let (time, offset) = rest.split_at(rest.find(['+', '-', 'U', 'Z'])?);
        let offset = match offset {
            "UTC" if time.ends_with(' ') => Cow::Borrowed("Z"),
            _ if offset.len() == "+00".len() => format!("{offset}:00").into(),
            _ => offset.into(),
        };
        instant_ms_in(&format!("{day} {}{offset}", time.trim_end_matches(' ')), zone)
    })
}

/// `None` when one of its counts is none.
fn savings_of(row: &Row<'_>) -> Result<Option<RtkSavings>, rusqlite::Error> {
    let (input, output, saved) = (row.get_ref(2)?, row.get_ref(3)?, row.get_ref(4)?);
    let savings = || {
        Some(RtkSavings {
            command_count: 1,
            input_tokens: count(input)?,
            output_tokens: count(output)?,
            saved_tokens: count(saved)?,
        })
    };
    Ok(savings())
}

/// A whole number that is not negative, and that JavaScript holds exactly.
fn count(value: ValueRef<'_>) -> Option<u64> {
    let count = match value {
        ValueRef::Integer(count) => u64::try_from(count).ok()?,
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a whole number that is not negative, and too large ones stay so"
        )]
        ValueRef::Real(number) if number.fract() == 0.0 && number >= 0.0 => number as u64,
        ValueRef::Real(_) | ValueRef::Null | ValueRef::Text(_) | ValueRef::Blob(_) => return None,
    };
    is_exact(count).then_some(count)
}

fn is_exact(count: u64) -> bool {
    count <= MAX_EXACT_INTEGER
}

/// `None` when JavaScript does not count so far.
fn sum(left: &RtkSavings, right: &RtkSavings) -> Option<RtkSavings> {
    let add = |left: u64, right: u64| left.checked_add(right).filter(|sum| is_exact(*sum));
    Some(RtkSavings {
        command_count: add(left.command_count, right.command_count)?,
        input_tokens: add(left.input_tokens, right.input_tokens)?,
        output_tokens: add(left.output_tokens, right.output_tokens)?,
        saved_tokens: add(left.saved_tokens, right.saved_tokens)?,
    })
}

#[cfg(test)]
mod tests {
    use jiff::tz::{TimeZone, offset};

    use super::time_of;

    #[test]
    fn a_date_without_a_zone_is_one_of_this_machine() {
        let zone = TimeZone::fixed(offset(2));
        let eight = time_of("2026-07-15T08:00:00Z", &zone);
        assert!(eight.is_some());
        for date in [
            "2026-07-15 10:00:00",
            "2026-07-15T10:00:00.000123",
            "2026-07-15 08:00:00 UTC",
            "2026-07-15 03:00:00.000123456 -05",
        ] {
            assert_eq!(time_of(date, &zone), eight, "{date}");
        }
        for date in [
            "",
            "yesterday",
            "2026-07-15 10:00:00 +2",
            "2026-07-15 10:00:00 +24:00",
            "2026-07-15 10:00:00UTC",
            "2026-13-15 10:00:00 UTC",
        ] {
            assert_eq!(time_of(date, &zone), None, "{date}");
        }
    }
}
