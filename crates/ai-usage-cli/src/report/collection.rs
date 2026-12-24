//! What the engine answers when it was asked to read the histories for a report.

use ai_usage_control::command::{Harness, fresh_report_sources};
use ai_usage_control::output::Output;
use serde_json::{Value, json};

use super::Published;
use crate::warnings;

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum CollectionError {
    #[error("Usage engine collection result is invalid.")]
    InvalidResult,
    #[error("Usage engine collection result has invalid source scope.")]
    OtherSources,
}

/// The revision that was published after it, with what went wrong with each source.
pub(super) fn published(
    output: Output,
    harness: Option<Harness>,
    has_cursor: bool,
) -> Result<Published, CollectionError> {
    let Output::Collection { publication, sources } = output else {
        return Err(CollectionError::InvalidResult);
    };
    let asked = fresh_report_sources(harness, has_cursor);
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
