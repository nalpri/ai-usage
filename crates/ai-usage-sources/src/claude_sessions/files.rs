//! The transcripts of a home.

use std::cmp::Ordering;
use std::path::{Component, Path};

use ai_usage_domain::text_order::TextOrder;
use tokio_util::sync::CancellationToken;

use super::Budget;
use crate::input::{HistoryError, NewestFiles, WalkLimits, newest_files};

const SUFFIX: &str = ".jsonl";

/// In the order in which the reference goes over them, for the rows and the names in the warnings follow it.
pub(super) fn list(
    projects: &Path,
    budget: &Budget,
    order: &TextOrder,
    cancellation: &CancellationToken,
) -> Result<NewestFiles, HistoryError> {
    let limits = WalkLimits {
        depth: budget.depth,
        files: budget.files,
        visited_files: budget.visited_files,
    };
    let mut files = newest_files(projects, limits, cancellation, |name| name.ends_with(SUFFIX))?;
    files.paths.sort_by(|left, right| walked(left, right, order));
    Ok(files)
}

/// The files of a directory come from the last name to the first, and then the directories in it from the first to the
/// last.
fn walked(left: &Path, right: &Path, order: &TextOrder) -> Ordering {
    let name = |component: Component<'_>| component.as_os_str().to_string_lossy().into_owned();
    let (mut left, mut right) = (left.components(), right.components());
    loop {
        match (left.next(), right.next()) {
            (Some(one), Some(other)) if one == other => {}
            (Some(one), Some(other)) => {
                let names = order.compare(&name(one), &name(other)).then_with(|| one.cmp(&other));
                let is_file = |rest: &std::path::Components<'_>| rest.as_path().as_os_str().is_empty();
                return match (is_file(&left), is_file(&right)) {
                    (true, true) => names.reverse(),
                    (true, false) => Ordering::Less,
                    (false, true) => Ordering::Greater,
                    (false, false) => names,
                };
            }
            (one, other) => return one.is_some().cmp(&other.is_some()),
        }
    }
}

/// The Session of a transcript, by the name of its file.
pub(super) fn session_id_of(file_name: &str) -> &str {
    let id = file_name.strip_suffix(SUFFIX);
    id.filter(|id| !id.is_empty()).unwrap_or(file_name)
}
