//! What a person has to know of sources that were asked and did not answer well.

use std::borrow::Cow;

use ai_usage_control::source_control::{LastOutcome, Policy, ReasonCode, SourceEntry};
use ai_usage_reports::report::Warning;

use crate::style::{Colours, Style};

/// One line for each thing that went wrong with a source that was just read, in the order of the sources.
pub(crate) fn of_sources(sources: &[SourceEntry]) -> Vec<String> {
    sources
        .iter()
        .flat_map(|source| {
            let harness = source.id.as_str().split('.').next().unwrap_or_default();
            messages_of(source)
                .into_iter()
                .map(move |message| format!("{harness}: {message}"))
        })
        .collect()
}

pub(crate) fn messages_of(source: &SourceEntry) -> Vec<&str> {
    let mut messages: Vec<&str> = source
        .warnings
        .iter()
        .map(|warning| warning.message.as_deref().unwrap_or("The source reported a warning."))
        .collect();
    if source.policy == Policy::Disabled {
        messages.push("The source is paused by user policy.");
        return messages;
    }
    let fallback = match source.last_outcome {
        LastOutcome::Success | LastOutcome::Warning | LastOutcome::Skipped => return messages,
        LastOutcome::TimedOut => "The source run timed out; stored history was preserved.",
        LastOutcome::NotRun | LastOutcome::Failed => "The source run failed; stored history was preserved.",
    };
    if messages.is_empty() {
        let reason = source.reason.message.as_deref();
        messages.push(
            reason
                .filter(|_| source.reason.code != ReasonCode::None)
                .unwrap_or(fallback),
        );
    }
    messages
}

/// One line for each warning of a report, whether it was published or is of a source that was just read.
pub(crate) fn lines_of<'a>(warnings: impl Iterator<Item = &'a Warning>) -> impl Iterator<Item = Cow<'a, str>> {
    warnings.map(|warning| match warning.harness.as_str() {
        "" => Cow::Borrowed(warning.message.as_str()),
        harness => Cow::Owned(format!("{harness}: {}", warning.message)),
    })
}

/// The text for standard error, or nothing.
pub(crate) fn render(warnings: impl IntoIterator<Item: AsRef<str>>, colours: Colours) -> String {
    let mut lines = String::new();
    for warning in warnings {
        lines.push_str(if lines.is_empty() { "  ! " } else { "\n  ! " });
        lines.push_str(warning.as_ref());
    }
    if lines.is_empty() {
        return lines;
    }
    format!(
        "\n{}\n{}\n",
        colours.paint(Style::BoldYellow, "Warnings:"),
        colours.paint(Style::Yellow, &lines)
    )
}
