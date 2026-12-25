//! What the log of events says of the command `quota`: whether there was something to show, and which source did not answer.
//! The words are those of `apps/cli/src/app.ts`.

use ai_usage_control::source_control::{LastOutcome, Policy, ReasonCode, SourceEntry};
use ai_usage_platform::event_log::{Cause, EventLog, Execution, Note, Outcome};

use super::arguments::View;
use super::refresh::RefreshError;
use crate::error::CliError;

/// The most codes of warnings that an event holds.
const MOST_CODES: usize = 8;

/// What a person got to see.
pub(super) enum Shown {
    Trend { points: usize, is_partial: bool },
    Stored { readings: usize },
    Refreshed { readings: usize, sources: Vec<SourceEntry> },
}

pub(super) fn begin(log: &EventLog) -> Execution {
    log.begin("cli.quota")
}

/// Ends the event. An output that takes no more is no failure of what the command does: the exit code tells of it.
pub(super) fn end(mut event: Execution, view: View, shown: Result<&Shown, &CliError>) {
    let (outcome, cause) = match shown {
        Ok(Shown::Trend { points, is_partial }) => {
            let ended = match (is_partial, points) {
                (true, _) => "partial",
                (false, 0) => "empty",
                (false, _) => "success",
            };
            event.note("domainOutcome", ended);
            event.note("outputCount", count(*points));
            if let View::Trend(range) = view {
                event.note("quotaHistoryRange", range.name());
            }
            (Outcome::Success, None)
        }
        Ok(Shown::Stored { readings }) => {
            event.note("domainOutcome", if *readings == 0 { "empty" } else { "success" });
            event.note("outputCount", count(*readings));
            (Outcome::Success, None)
        }
        Ok(Shown::Refreshed { readings, sources }) => (refreshed(&mut event, *readings, sources), None),
        Err(error) => {
            event.note("failureKind", "quota-command-failed");
            let is_stopped = matches!(error, CliError::Interrupted);
            // The only failure that the TypeScript command line names: the person has to change something first.
            let is_paused = matches!(error, CliError::Refresh(RefreshError::Paused));
            (
                if is_stopped {
                    Outcome::Interrupted
                } else {
                    Outcome::Failure
                },
                is_paused.then(|| Cause::new("CliArgumentError")),
            )
        }
    };
    if let View::Current { is_stored: true, .. } = view {
        event.note("quotaRead", "stored");
    }
    event.end(outcome, cause);
}

/// A reading that is still there makes a refresh that went wrong less of a failure.
fn refreshed(event: &mut Execution, readings: usize, sources: &[SourceEntry]) -> Outcome {
    let endings: Vec<&'static str> = sources.iter().map(ending).collect();
    let is_success = endings.iter().all(|ending| *ending == SUCCESS);
    let has_failed = endings.contains(&FAILED);
    let ended = if has_failed {
        FAILED
    } else {
        endings.first().copied().unwrap_or(UNAVAILABLE)
    };
    event.note("domainOutcome", ended);
    event.note("outputCount", count(readings));
    if has_failed {
        event.note("failureKind", "quota-refresh-failed");
    }
    if let Some(source) = sources.iter().find(|source| source.reason.code != ReasonCode::None) {
        event.note("unavailableCode", source.reason.code.as_str());
    }
    let warnings = sources.iter().flat_map(|source| &source.warnings);
    let codes: Vec<&str> = warnings.map(|warning| warning.code.as_str()).take(MOST_CODES).collect();
    if !codes.is_empty() {
        event.note("warningCodes", Note::texts(codes));
    }
    match (is_success, readings) {
        (true, _) => Outcome::Success,
        (false, 0) => Outcome::Failure,
        (false, _) => Outcome::Degraded,
    }
}

const FAILED: &str = LastOutcome::Failed.as_str();
const SUCCESS: &str = LastOutcome::Success.as_str();
const UNAVAILABLE: &str = "unavailable";

fn ending(source: &SourceEntry) -> &'static str {
    match (source.policy, source.last_outcome) {
        (Policy::Disabled, _) => "paused",
        (Policy::Enabled, LastOutcome::NotRun) => UNAVAILABLE,
        (Policy::Enabled, outcome) => outcome.as_str(),
    }
}

fn count(number: usize) -> u64 {
    u64::try_from(number).unwrap_or(u64::MAX)
}
