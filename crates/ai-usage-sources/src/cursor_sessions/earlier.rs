//! The rows that a collection before this one made of a part of the exports (ADR 0098).
//!
//! An export that comes later may put requests between two Sessions of nobody, or before one. Their requests are in another
//! row from then on, with another key, and the rows of before would count them twice. So this makes the rows again that
//! the exports of before gave, in the order in which the files came, and the store takes those that it has out of the
//! reports.

use std::collections::{HashMap, HashSet};
use std::fmt::Display;
use std::path::PathBuf;
use std::sync::Arc;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::source_turn::ReproducedRow;
use ai_usage_domain::stored_row::{RowMachine, RowStatus, StoredRow};
use ai_usage_domain::usage_row::UsageRow;
use tokio_util::sync::CancellationToken;

use super::ReconcileRules;
use super::exports::{ExportFile, Turn, merged};
use super::reconcile::{Turns, Windows, clusters};
use crate::input::{HistoryFault, go_on, list, modified_ms};
use crate::warning::CollectionWarning;

/// Of more files than this, nothing is made again: each of them costs a look at all others.
const MOST_FILES: usize = 64;

/// Makes them of the files that this collection read, and of the Sessions of nobody that it made of them all.
pub(super) fn earlier_rows<'a>(
    files: &[ExportFile],
    now_made: impl IntoIterator<Item = &'a Turns>,
    windows: &Windows,
    rules: ReconcileRules,
    now: Instant,
    cancellation: &CancellationToken,
) -> Result<Vec<ReproducedRow>, CollectionWarning> {
    if files.len() < 2 {
        return Ok(Vec::new());
    }
    if files.len() > MOST_FILES {
        return Err(skipped(&format_args!(
            "{} files are more than {MOST_FILES}",
            files.len()
        )));
    }
    let made: Vec<UsageRow> = now_made.into_iter().map(|turns| turns.row(now)).collect();
    let mut known = HashSet::new();
    let stopped = |fault| skipped(&fault);
    for row in &made {
        go_on(cancellation).map_err(stopped)?;
        known.insert(identity(row)?.0);
    }
    // Whether a request belongs to a conversation does not depend on the other requests.
    let is_orphan = |turn: &&Arc<Turn>| windows.is_orphan(turn);
    let orphans: Vec<Vec<Arc<Turn>>> = files
        .iter()
        .map(|file| file.turns.iter().filter(is_orphan).cloned().collect())
        .collect();
    let by_age = by_age(files)?;
    let mut seen = HashSet::new();
    let mut earlier = Vec::new();
    for count in 1..files.len() {
        // A collection reads them in the same order, whenever they came.
        let mut there = by_age.iter().take(count).copied().collect::<Vec<usize>>();
        there.sort_unstable();
        let turns = merged(
            there
                .into_iter()
                .filter_map(|index| orphans.get(index))
                .map(Vec::as_slice),
        );
        for turns in clusters(turns, rules) {
            go_on(cancellation).map_err(stopped)?;
            let row = turns.row(now);
            let identity = identity(&row)?;
            if known.contains(&identity.0) || !seen.insert(identity) {
                continue;
            }
            // More requests make a Session of nobody longer and never part it. So one of those that are made now has all of
            // these, and it is the last one that began by then: none begins before the one in front of it has ended.
            let before = made.partition_point(|made| made.date <= row.date);
            if let Some(holder) = before.checked_sub(1).and_then(|index| made.get(index)) {
                earlier.push(ReproducedRow {
                    row,
                    held_by: holder.clone(),
                });
            }
        }
    }
    Ok(earlier)
}

/// The key and the digest of a row, for whatever machine: they are only compared with each other.
fn identity(row: &UsageRow) -> Result<(String, String), CollectionWarning> {
    let machine = RowMachine {
        id: "cursor".to_owned(),
        label: "cursor".to_owned(),
    };
    let stored = StoredRow::new(row.clone(), &machine, RowStatus::Active).map_err(|error| skipped(&error))?;
    Ok((stored.row_key().to_owned(), stored.content_hash().to_owned()))
}

/// The files in the order in which they came, which is the one of their last change. An import writes its copy once.
fn by_age(files: &[ExportFile]) -> Result<Vec<usize>, CollectionWarning> {
    let mut modified: HashMap<PathBuf, f64> = HashMap::new();
    let directories: HashSet<_> = files.iter().filter_map(|file| file.path.parent()).collect();
    for directory in directories {
        let entries = list(directory).map_err(|fault: HistoryFault| skipped(&fault.at(directory)))?;
        let entries = entries.into_iter();
        modified.extend(entries.map(|(name, metadata)| (directory.join(name), modified_ms(&metadata))));
    }
    let mut ages = Vec::with_capacity(files.len());
    for (index, file) in files.iter().enumerate() {
        let age = modified.get(&file.path);
        ages.push((*age.ok_or_else(|| skipped(&"a file is gone"))?, index));
    }
    ages.sort_by(|(one, _), (other, _)| one.total_cmp(other));
    Ok(ages.into_iter().map(|(_, index)| index).collect())
}

fn skipped(why: &dyn Display) -> CollectionWarning {
    CollectionWarning {
        operation: "cursorCsv.supersessionSkipped",
        detail: format!("the earlier rows of the exports of Cursor: {why}"),
        ..CollectionWarning::default()
    }
}
