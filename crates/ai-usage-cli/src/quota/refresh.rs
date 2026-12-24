//! Asking the providers, through the engine.

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use ai_usage_control::output::Output;
use ai_usage_control::source_control::{Policy, SourceEntry};
use tokio_util::sync::CancellationToken;

use crate::engine::Engine;
use crate::error::CliError;

/// The sources that ask a provider, in the order the engine answers with them.
const SOURCES: [SourceId; 3] = [
    SourceId::CodexUsageLimits,
    SourceId::ClaudeUsageLimits,
    SourceId::OpencodeUsageLimits,
];

#[derive(Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum RefreshError {
    #[error("Usage engine collection result is invalid.")]
    InvalidResult,
    #[error("Usage engine collection result has invalid source scope.")]
    OtherSources,
    #[error("Provider usage-limit collection is paused; re-enable {} first.", SOURCES.map(SourceId::as_str).join(" or "))]
    Paused,
}

/// Has every provider asked, and tells how each source ended. One provider that fails takes nothing away from the
/// others, and the stored readings stay.
pub(crate) async fn refresh(engine: &Engine<'_>, cancelled: &CancellationToken) -> Result<Vec<SourceEntry>, CliError> {
    let output = engine.run(Command::CollectFreshQuota, cancelled).await?;
    Ok(sources_of(output)?)
}

fn sources_of(output: Output) -> Result<Vec<SourceEntry>, RefreshError> {
    let Output::Collection { sources, .. } = output else {
        return Err(RefreshError::InvalidResult);
    };
    if !sources.iter().map(|source| source.id).eq(SOURCES) {
        return Err(RefreshError::OtherSources);
    }
    if sources.iter().all(|source| source.policy == Policy::Disabled) {
        return Err(RefreshError::Paused);
    }
    Ok(sources)
}
