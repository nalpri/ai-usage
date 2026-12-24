//! What the RTK tool saved in each Session. RTK keeps the commands whose output it shortened, and does not know of any
//! Session: a command belongs to the one that ran there at that time.

mod windows;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, RtkSavings};
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, Row};
use tokio_util::sync::CancellationToken;

use crate::input::{HistoryFault, go_on, open_database};
use crate::warning::CollectionWarning;
pub use windows::Window;
use windows::Windows;

const COMMANDS: &str =
    "SELECT timestamp, project_path, input_tokens, output_tokens, saved_tokens FROM commands WHERE saved_tokens > 0";
/// What SQLite takes when nobody says anything.
const PAGE_CACHE_KIB: i64 = 2000;

#[derive(Debug, Default)]
pub struct RtkCollection {
    /// By the place of the window that each Session has. The others saved nothing.
    pub savings: BTreeMap<usize, RtkSavings>,
    pub warning: Option<CollectionWarning>,
}

/// Why the history of RTK was not read, or not to its end.
struct Unread {
    operation: &'static str,
    fault: HistoryFault,
}

/// Gives each command to one of the windows, from the first of these databases that is there. One that cannot be read
/// gives nothing at all, and neither does a collection that is cancelled.
pub fn collect(databases: &[PathBuf], windows: &[Option<Window>], cancellation: &CancellationToken) -> RtkCollection {
    let mut windows = Windows::new(windows);
    let database = databases.iter().find(|path| path.exists());
    let Some(path) = database.filter(|_| !windows.is_empty()) else {
        return RtkCollection::default();
    };
    match read(path, &mut windows, cancellation) {
        Ok((savings, rejected)) => RtkCollection {
            savings,
            warning: (rejected > 0).then(|| CollectionWarning {
                operation: "metricValidation",
                detail: format!("{}: {rejected} commands whose counts make no sense", path.display()),
                ..CollectionWarning::default()
            }),
        },
        Err(Unread { operation, fault }) => RtkCollection {
            savings: BTreeMap::new(),
            warning: Some(CollectionWarning {
                operation,
                detail: fault.at(path).to_string(),
                ..CollectionWarning::default()
            }),
        },
    }
}

/// What was saved in each window, and how many commands were left out because their counts make no sense.
fn read(
    path: &Path,
    windows: &mut Windows<'_>,
    cancellation: &CancellationToken,
) -> Result<(BTreeMap<usize, RtkSavings>, u64), Unread> {
    let connection = open(path).map_err(|fault| Unread {
        operation: if matches!(fault, HistoryFault::Database(_)) {
            "openDatabase"
        } else {
            "sqlite.identity"
        },
        fault,
    })?;
    add_up(&connection, windows, cancellation).map_err(|fault| Unread {
        operation: "sqlite.all",
        fault,
    })
}

fn open(path: &Path) -> Result<Connection, HistoryFault> {
    let connection = open_database(path)?;
    // It reads the schema, so a file that is no database is found out here.
    connection.pragma_update(None, "cache_size", -PAGE_CACHE_KIB)?;
    Ok(connection)
}

fn add_up(
    connection: &Connection,
    windows: &mut Windows<'_>,
    cancellation: &CancellationToken,
) -> Result<(BTreeMap<usize, RtkSavings>, u64), HistoryFault> {
    let zone = TimeZone::system();
    let mut savings: BTreeMap<usize, RtkSavings> = BTreeMap::new();
    let mut rejected = 0;
    let mut statement = connection.prepare(COMMANDS)?;
    let mut rows = statement.query(())?;
    while let Some(row) = rows.next()? {
        go_on(cancellation)?;
        let Some(command) = savings_of(row)? else {
            rejected += 1;
            continue;
        };
        let (Ok(time), Ok(directory)) = (row.get_ref(0)?.as_str(), row.get_ref(1)?.as_str()) else {
            continue;
        };
        let Some(place) = instant_ms_in(time, &zone).and_then(|time| windows.narrowest(directory, time)) else {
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
