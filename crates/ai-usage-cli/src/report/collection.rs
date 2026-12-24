//! The histories that the engine reads for a report, and what it answers.

use ai_usage_control::command::{Command, Harness, fresh_report_sources};
use ai_usage_control::output::Output;
use ai_usage_reports::report;
use serde_json::{Value, json};

use crate::arguments::{ArgumentError, value_of};
use crate::error::CliError;
use crate::program::Program;
use crate::warnings;

/// The histories that a person asks for.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Selection {
    /// `None` for all of them.
    pub(crate) harness: Option<Harness>,
    pub(crate) has_cursor: bool,
}

/// What was published for this report, and what its sources said.
#[derive(Default)]
pub(crate) struct Published {
    /// `None` for the revision that is current.
    pub(crate) revision: Option<String>,
    pub(crate) warnings: Vec<Value>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum CollectionError {
    #[error("Usage engine collection result is invalid.")]
    InvalidResult,
    #[error("Usage engine collection result has invalid source scope.")]
    OtherSources,
}

/// Every history there is.
impl Default for Selection {
    fn default() -> Self {
        Self {
            harness: None,
            has_cursor: true,
        }
    }
}

impl Selection {
    /// The value of an option that names a harness.
    pub(crate) fn harness_of(option: &str, next: Option<&str>) -> Result<Harness, ArgumentError> {
        let written = value_of(option, next)?.to_lowercase();
        Harness::parse(&written)
            .ok_or_else(|| ArgumentError(format!("{option} expects one of: claude|codex|opencode|cursor")))
    }
}

impl From<Selection> for report::Selection {
    fn from(Selection { harness, has_cursor }: Selection) -> Self {
        Self {
            harness: harness.map(Harness::as_str),
            has_cursor,
        }
    }
}

impl Program<'_> {
    /// Has the engine read these histories and publish a report.
    pub(crate) async fn collect(&self, selection: Selection) -> Result<Published, CliError> {
        let command = Command::CollectFreshReport {
            harness: selection.harness,
            include_cursor: selection.has_cursor,
        };
        let output = self.engine().run(command, self.cancelled).await?;
        Ok(published(output, selection)?)
    }
}

/// The revision that was published after it, with what went wrong with each source.
fn published(output: Output, selection: Selection) -> Result<Published, CollectionError> {
    let Output::Collection { publication, sources } = output else {
        return Err(CollectionError::InvalidResult);
    };
    let asked = fresh_report_sources(selection.harness, selection.has_cursor);
    if !sources.iter().map(|source| source.id).eq(asked) {
        return Err(CollectionError::OtherSources);
    }
    let warnings = sources.iter().flat_map(|source| {
        let of_source = warnings::messages_of(source);
        let of_source = of_source
            .into_iter()
            .map(|message| warning(source.id.as_str(), message));
        of_source.collect::<Vec<_>>()
    });
    Ok(Published {
        warnings: warnings.collect(),
        revision: Some(publication.revision.to_string()),
    })
}

fn warning(source: &str, message: &str) -> Value {
    let harness = source.split('.').next().unwrap_or_default();
    json!({ "harness": harness, "message": message, "operation": source })
}
