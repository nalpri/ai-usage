//! The values that a filter can choose, and how many Sessions each has. The Rust counterpart of
//! `packages/usage-store/src/selection-groups.ts`.

use std::ops::ControlFlow;

use rusqlite::types::Value as Binding;

use crate::StoreFailure;
use crate::report_overview::sums::TimelineDimension;
use crate::served::{ServedRevision, optional_text};
use crate::session_filter::{Condition, SessionFilter, placeholders, text};
use crate::session_read::whole;

/// How many values of a dimension are shown. One more is read, which tells that there are others.
const MAX_SHOWN_VALUES: usize = 200;
const MAX_VALUES: usize = MAX_SHOWN_VALUES + 1;

/// What the Sessions without a value are called.
const NO_VALUE: &str = "Not recorded";

/// The Sessions that have one value of a dimension.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SelectionGroup {
    pub dimension: TimelineDimension,
    /// `None` for the Sessions without a value.
    pub key: Option<String>,
    pub label: String,
    /// The value of the first level that this one of the second is under.
    pub parent: Option<Option<String>>,
    pub sessions: u64,
}

/// The values of the first level, then those of the second one under each of the first. Without a level, those of every
/// dimension. The values with the most Sessions come first.
///
/// `wanted` is looked for in the names, in any case. One that is a part of the name of a dimension leaves out no value of
/// it.
pub fn selection_groups(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
    levels: &[TimelineDimension],
    wanted: &str,
) -> Result<Vec<SelectionGroup>, StoreFailure> {
    let dimensions = if levels.is_empty() {
        &TimelineDimension::ALL
    } else {
        levels
    };
    let mut groups = Vec::new();
    for dimension in dimensions {
        let level = Level {
            filter,
            dimension: *dimension,
            parent: levels.first().copied().filter(|parent| parent != dimension),
            search: Search::of(wanted, *dimension),
        };
        groups.append(&mut level.read(revision)?);
    }
    Ok(groups)
}

/// How the names of a dimension are searched. The text is in lower case.
enum Search {
    None,
    /// A text that SQLite can look for, whose `lower` changes the letters of ASCII only.
    InSqlite(String),
    /// Any other one.
    InEachRow(String),
}

impl Search {
    fn of(wanted: &str, dimension: TimelineDimension) -> Self {
        let text = wanted.to_lowercase();
        if wanted.is_empty() || dimension == TimelineDimension::Origin || dimension.name().contains(&text) {
            Self::None
        } else if wanted.bytes().all(|byte| matches!(byte, b' '..=b'~')) {
            Self::InSqlite(text)
        } else {
            Self::InEachRow(text)
        }
    }

    /// Whether a value that SQLite gave is wanted.
    fn finds(&self, key: Option<&str>, label: &str) -> bool {
        match self {
            Self::None | Self::InSqlite(_) => true,
            Self::InEachRow(wanted) => {
                label.to_lowercase().contains(wanted) || key.is_some_and(|key| key.to_lowercase().contains(wanted))
            }
        }
    }
}

struct Columns {
    key: &'static str,
    label: &'static str,
}

const fn columns_of(dimension: TimelineDimension) -> Columns {
    let (key, label) = match dimension {
        TimelineDimension::Campaign => ("session_rows.campaign_key", "session_rows.campaign_label"),
        TimelineDimension::Harness => ("session_rows.harness", "session_rows.harness"),
        TimelineDimension::Machine => (
            "session_rows.machine_id",
            "CASE WHEN session_rows.machine_label = '' THEN 'Unknown machine' ELSE session_rows.machine_label END",
        ),
        TimelineDimension::Model => ("model_keys.model_key", "model_keys.model_key"),
        TimelineDimension::Origin => ("session_rows.origin", "session_rows.origin"),
        TimelineDimension::Project => ("session_rows.project_key", "session_rows.project_label"),
        TimelineDimension::Provider => ("session_rows.provider_display", "session_rows.provider_display"),
    };
    Columns { key, label }
}

/// The values of one level, from the ones with the most Sessions.
struct Level<'a> {
    filter: &'a SessionFilter,
    dimension: TimelineDimension,
    parent: Option<TimelineDimension>,
    search: Search,
}

impl Level<'_> {
    fn read(&self, revision: &ServedRevision<'_>) -> Result<Vec<SelectionGroup>, StoreFailure> {
        let (sql, bindings) = self.statement();
        let mut groups = Vec::new();
        revision.query_until(&sql, bindings, |row| {
            let id = optional_text(row, "id")?;
            let caption = optional_text(row, "caption")?;
            let label = caption.or_else(|| id.clone()).unwrap_or(NO_VALUE.into());
            if self.search.finds(id.as_deref(), &label) {
                groups.push(SelectionGroup {
                    dimension: self.dimension,
                    label: label.into_owned(),
                    key: id.map(String::from),
                    parent: match self.parent {
                        Some(_) => Some(optional_text(row, "ancestor")?.map(String::from)),
                        None => None,
                    },
                    sessions: whole(row, "sessions")?,
                });
            }
            Ok(if groups.len() == MAX_VALUES {
                ControlFlow::Break(())
            } else {
                ControlFlow::Continue(())
            })
        })?;
        Ok(groups)
    }

    fn statement(&self) -> (String, Vec<Binding>) {
        let Condition {
            sql: mut condition,
            mut bindings,
        } = self.filter.condition();
        let is_by_model = [Some(self.dimension), self.parent].contains(&Some(TimelineDimension::Model));
        let models = if is_by_model {
            "LEFT JOIN session_model_filter_keys AS model_keys ON model_keys.ordinal = session_rows.ordinal"
        } else {
            ""
        };
        // A Session with several models passes by one of them. The others were not asked for.
        if is_by_model && !self.filter.model_keys.is_empty() {
            let keys = placeholders(self.filter.model_keys.len());
            condition = format!("{condition} AND model_keys.model_key IN ({keys})");
            bindings.extend(self.filter.model_keys.iter().map(|key| text(key)));
        }
        let (found, limit) = match &self.search {
            Search::None => ("", format!("LIMIT {MAX_VALUES}")),
            Search::InSqlite(wanted) => {
                bindings.extend([text(wanted), text(wanted)]);
                (
                    "HAVING instr(lower(id), ?) > 0 OR instr(lower(caption), ?) > 0",
                    format!("LIMIT {MAX_VALUES}"),
                )
            }
            Search::InEachRow(_) => ("", String::new()),
        };
        let Columns { key, label } = columns_of(self.dimension);
        let ancestor = self.parent.map_or_else(
            || "NULL".to_owned(),
            |parent| format!("NULLIF({}, '')", columns_of(parent).key),
        );
        let sql = format!(
            "SELECT
              NULLIF({key}, '') AS id,
              MIN(NULLIF({label}, '')) AS caption,
              {ancestor} AS ancestor,
              COUNT(DISTINCT session_rows.ordinal) AS sessions
            FROM session_rows {models}
            WHERE {condition}
            GROUP BY 1, 3 {found}
            ORDER BY sessions DESC, caption, id, ancestor {limit}"
        );
        (sql, bindings)
    }
}
