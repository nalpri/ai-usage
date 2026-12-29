//! What the engine says of itself in the log of events: one event for the store it opens, for what it deletes, for each
//! run of a source, each publication, each look at the branches of Work and each command. The names and the words are
//! those of the TypeScript engine, so that whoever reads the log needs not know which engine wrote it.

use ai_usage_config::error::ConfigError;
use ai_usage_control::command::CommandName;
use ai_usage_control::identity::Instant;
use ai_usage_control::source_control::{LastOutcome, WARNINGS_OF_A_SOURCE, Warning};
use ai_usage_platform::event_log::{Cause, Execution, Note, Outcome};
use ai_usage_sources::input::HistoryError;
use ai_usage_store::{StoreError, StoreErrorReason};
use ai_usage_store_writer::served::{Publication, PublicationOutcome, RetainedRevisions};
use ai_usage_store_writer::work::WorkBranches;

use crate::commands::CommandFailure;
use crate::schedule::Uncollected;
use crate::sources::{RunFailure, RunReport, RunResult};
use crate::store::WriteError;

pub(crate) const COMMAND: &str = "engine.command";
/// RTK is asked what it saved. Its run tells the steps here.
pub(crate) const ENRICHMENT: &str = "enrichment";
pub(crate) const HANDOFF_CLEANUP: &str = "handoff.cleanup";
pub(crate) const MIGRATION: &str = "migration";
pub(crate) const PUBLICATION: &str = "publication";
pub(crate) const RETENTION: &str = "retention";
pub(crate) const SOURCE_RUN: &str = "source.run";
pub(crate) const WORK_BRANCHES: &str = "work.branches";

/// The parts of a run and of a publication.
pub(crate) const EXECUTE: &str = "source.execute";
pub(crate) const PUBLISH: &str = "publication.publish";
pub(crate) const REFRESH_QUOTA: &str = "quota.refresh";

/// What did it, when it is not named by a command.
pub(crate) const PHASE: &str = "phase";
pub(crate) const STARTUP: &str = "startup";

/// The tag of an error that has no kind of its own.
const ERROR: &str = "Error";

/// Why a source runs.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Trigger {
    Cadence,
    /// Another source changed what this one adds to, or found something for it.
    Dependency,
    Detection,
    /// Somebody asked for it.
    Manual,
}

impl Trigger {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Cadence => "cadence",
            Self::Dependency => "dependency",
            Self::Detection => "detection",
            Self::Manual => "manual",
        }
    }
}

pub(crate) const fn panicked() -> Cause {
    Cause::new(ERROR).with_code("panicked")
}

pub(crate) fn of_write(error: &WriteError) -> Cause {
    match error {
        WriteError::Store(error) => of_store(error),
        WriteError::Closed => Cause::new("UsageStoreError").with_code(error.reason()),
    }
}

fn of_store(error: &StoreError) -> Cause {
    Cause::new("UsageStoreError")
        .with_code(error.reason().as_str())
        .with_operation(error.operation())
}

/// The configuration that a report or a source needs cannot be used.
pub(crate) fn of_configuration(error: &ConfigError) -> Cause {
    let cause = Cause::new("LocalHistoryError").with_operation(error.operation().as_str());
    if error.is_forbidden() {
        return cause.with_code("EACCES");
    }
    cause
}

/// The copies of exports that the application keeps are not as it made them.
pub(crate) const fn exports_refused() -> Cause {
    Cause::new("SourceRunError")
}

/// Whether a source is collected cannot be kept.
pub(crate) const fn policy_refused() -> Cause {
    Cause::new("SourceControlCommandError").with_code("policy-write-failed")
}

/// The name of this machine cannot be kept.
pub(crate) const fn name_refused() -> Cause {
    Cause::new("LocalHistoryError").with_operation("writeMachineConfig")
}

/// What a client answered, or a history says, cannot be stored.
pub(crate) const fn observation_refused() -> Cause {
    Cause::new(ERROR)
}

/// It cannot be found out whether a directory is there.
pub(crate) const fn directory_refused() -> Cause {
    Cause::new(ERROR)
}

/// The store names a revision that is none.
pub(crate) fn revision_unsound() -> Cause {
    Cause::new("UsageStoreError").with_code(StoreErrorReason::Corrupt.as_str())
}

/// The histories of a harness cannot be listed.
pub(crate) fn of_history(error: &HistoryError) -> Cause {
    Cause::new("LocalHistoryError").with_operation(error.listing_step())
}

/// Ends an execution that did all it was to do, or failed.
pub(crate) fn end(event: Execution, failure: Option<Cause>) {
    let outcome = if failure.is_some() {
        Outcome::Failure
    } else {
        Outcome::Success
    };
    event.end(outcome, failure);
}

/// What was too old when the engine started.
#[derive(Clone, Copy)]
pub(crate) struct DeletedObservations {
    /// Of quotas.
    pub(crate) readings: usize,
    /// That a Skill was offered in a Session.
    pub(crate) skills: usize,
}

/// Both have to succeed to be counted, although what only takes
/// room stops no start.
pub(crate) fn end_startup_retention(
    mut event: Execution,
    served: Result<RetainedRevisions, &StoreError>,
    observations: Result<DeletedObservations, &StoreError>,
) {
    let failure = match (served, observations) {
        (Err(error), _) | (Ok(_), Err(error)) => Some(of_store(error)),
        (Ok(served), Ok(deleted)) => {
            let count = |deleted| u64::try_from(deleted).unwrap_or(u64::MAX);
            event.note("quotaObservationsDeleted", count(deleted.readings));
            event.note("servedBytesDeleted", served.deleted_bytes);
            event.note("servedRevisionsDeleted", served.deleted);
            event.note("servedRowsDeleted", served.deleted_rows);
            event.note("skillObservationsDeleted", count(deleted.skills));
            None
        }
    };
    end(event, failure);
}

pub(crate) fn end_retention(mut event: Execution, served: Result<RetainedRevisions, StoreError>) {
    if let Ok(served) = served {
        event.note("deletedBytes", served.deleted_bytes);
        event.note("deletedRevisions", served.deleted);
        event.note("deletedRows", served.deleted_rows);
        event.note("expiredRevisions", served.expired);
    }
    end(event, served.err().as_ref().map(of_store));
}

pub(crate) fn end_work_branches(mut event: Execution, done: Result<WorkBranches, StoreError>) {
    if let Ok(done) = done
        && done.desktop_titles_skipped > 0
    {
        event.note("claudeDesktopTitlesSkipped", done.desktop_titles_skipped);
    }
    end(event, done.err().as_ref().map(of_store));
}

/// Only those that follow the start say when they published: that one is as old as the engine.
pub(crate) fn note_publication(event: &mut Execution, publication: &Publication, is_first: bool) {
    let Publication {
        revision,
        published_at,
        row_count,
        rows_bytes,
        outcome,
        previous,
        desktop_titles_skipped,
    } = publication;
    event.note("changed", *outcome == PublicationOutcome::New);
    if !is_first {
        event.note("publishedAt", Note::text(Instant::from(*published_at).as_str()));
    }
    event.note("revision", Note::text(revision));
    if *desktop_titles_skipped > 0 {
        event.note("claudeDesktopTitlesSkipped", *desktop_titles_skipped);
    }
    event.note("renewed", *outcome == PublicationOutcome::Renewed);
    event.note("rowCount", *row_count);
    event.note("rowsBytes", *rows_bytes);
    if let Some((previous_count, previous_bytes)) = previous {
        event.note("rowCountDelta", change(*previous_count, *row_count));
        event.note("rowsBytesDelta", change(*previous_bytes, *rows_bytes));
    }
}

fn change(from: u64, to: u64) -> i64 {
    let size = i64::try_from(from.abs_diff(to)).unwrap_or(i64::MAX);
    if to < from { -size } else { size }
}

/// `data_generation` is the number of the change that the run made for the report, if it made one.
pub(crate) fn end_run(mut event: Execution, result: &RunResult, data_generation: Option<u64>) {
    let mut note_end = |has_stored: bool, outcome: LastOutcome| {
        event.note("changed", has_stored);
        event.note("domainOutcome", outcome.as_str());
        event.note("servedProjectionChanged", data_generation.is_some());
    };
    let (outcome, cause) = match result {
        Ok(report) => {
            note_end(report.has_stored, report.outcome());
            if let Some((code, _)) = report.unavailable {
                event.note("unavailableCode", code.as_str());
            }
            note_counts(&mut event, report.input_count, report.output_count, &report.warnings);
            (outcome_of(report), None)
        }
        Err(RunFailure::Unavailable(code, _)) => {
            note_end(false, LastOutcome::Skipped);
            event.note("unavailableCode", code.as_str());
            note_counts(&mut event, 0, 0, &[]);
            (Outcome::Degraded, None)
        }
        Err(RunFailure::Failed(cause)) => {
            note_end(false, LastOutcome::Failed);
            event.note("failureKind", "source-run-error");
            (Outcome::Failure, Some(*cause))
        }
        Err(RunFailure::Misconfigured(cause)) => {
            note_end(false, LastOutcome::Failed);
            event.note("failureKind", "config-invalid");
            (Outcome::Failure, Some(*cause))
        }
        Err(RunFailure::TimedOut) => {
            note_end(false, LastOutcome::TimedOut);
            event.note("failureKind", "source-timeout");
            (Outcome::TimedOut, None)
        }
        // It has nothing to say of what it did not end.
        Err(RunFailure::Stopped) => (Outcome::Interrupted, None),
    };
    if let Some(generation) = data_generation {
        event.note("publicationDataGeneration", generation);
    }
    event.end(outcome, cause);
}

/// The same run in the event of its own that RTK has. What it counted is in the other one.
pub(crate) fn end_enrichment(mut event: Execution, result: &RunResult) {
    let (outcome, cause, failure) = match result {
        Ok(report) => (outcome_of(report), None, None),
        Err(RunFailure::Unavailable(..)) => (Outcome::Degraded, None, None),
        Err(RunFailure::Failed(cause)) => (Outcome::Failure, Some(*cause), Some("source-run-error")),
        Err(RunFailure::Misconfigured(cause)) => (Outcome::Failure, Some(*cause), Some("config-invalid")),
        Err(RunFailure::TimedOut) => (Outcome::TimedOut, None, Some("source-timeout")),
        Err(RunFailure::Stopped) => (Outcome::Interrupted, None, None),
    };
    if let Some(failure) = failure {
        event.note("failureKind", failure);
    }
    event.end(outcome, cause);
}

fn outcome_of(report: &RunReport) -> Outcome {
    if report.outcome() == LastOutcome::Success {
        Outcome::Success
    } else {
        Outcome::Degraded
    }
}

fn note_counts(event: &mut Execution, inputs: u64, outputs: u64, warnings: &[Warning]) {
    event.note("inputCount", inputs);
    event.note("outputCount", outputs);
    event.note("warningsCount", u64::try_from(warnings.len()).unwrap_or(u64::MAX));
    if !warnings.is_empty() {
        let codes = warnings
            .iter()
            .take(WARNINGS_OF_A_SOURCE)
            .map(|warning| warning.code.as_str());
        event.note("warningCodes", Note::texts(codes));
    }
}

/// The file that a command left in the inbox stays there.
pub(crate) fn end_handoff_cleanup(event: Execution, command: CommandName) {
    let operation = if command == CommandName::ImportCursor {
        "cursor-import"
    } else {
        command.as_str()
    };
    end(event.with("operation", operation), Some(Cause::new(ERROR)));
}

pub(crate) fn end_command(event: Execution, failure: Option<CommandFailure>) {
    end(event, failure.map(of_command));
}

fn of_command(failure: CommandFailure) -> Cause {
    let refused = |code| Cause::new("UsageEngineCommandError").with_code(code);
    match failure {
        CommandFailure::NotPorted => refused("not-ported"),
        CommandFailure::MergeRefused(code) => refused(code.as_str()),
        CommandFailure::ConfigurationRefused(cause) | CommandFailure::NotStored(cause) => cause,
        CommandFailure::Inconsistent => Cause::new("UsageEngineFatalConsistencyError"),
        CommandFailure::SourceNotCollected(uncollected) => {
            Cause::new("UsageEngineSoftSourceError").with_code(match uncollected {
                Uncollected::Disabled => "disabled",
                Uncollected::NotDetected => "not-detected",
                Uncollected::NotAdmitted => "not-admitted",
                Uncollected::Failed => "failed",
                Uncollected::TimedOut => "timed-out",
            })
        }
        CommandFailure::FileNotRead
        | CommandFailure::ExportNotKept
        | CommandFailure::NoPublication
        | CommandFailure::NotAnswered
        | CommandFailure::NotPublished(_)
        | CommandFailure::SourcesNotCollected => Cause::new(ERROR),
        CommandFailure::Stopping => Cause::new("AbortError"),
        CommandFailure::Panicked => panicked(),
    }
}
