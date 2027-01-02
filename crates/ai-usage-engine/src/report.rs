//! What the engine says on standard error, for whoever reads its journal: one line for each failure, made of closed
//! words, and a copy of the events of its log. No line holds a path, an answer of a provider or the text of an error.
//! Standard output is for the document that was asked for.

use std::fmt;
use std::io::{self, Write as _};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::CommandName;
use ai_usage_platform::journal::Journal;
use tokio_util::sync::CancellationToken;

/// How long the answer may still wait for its reader once the engine was told to stop.
const LAST_READER: Duration = Duration::from_secs(5);

static JOURNAL: LazyLock<Arc<Journal>> = LazyLock::new(|| Journal::writing_to(io::stderr()));

/// A step of a start.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Phase {
    WriterLease,
    StoreInitialization,
    ConfigValidation,
    Recovery,
    SourceControlStart,
}

/// Why a start failed, as far as it is told.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StartupFailure {
    /// Another engine writes the store. Nothing is wrong.
    WriterLockContended,
    In {
        phase: Phase,
        /// One of the reasons of the store.
        reason: Option<&'static str>,
    },
    /// Before the first phase: a variable of the environment holds what it cannot hold.
    Setting(&'static str),
    /// Before the first phase, or after the last one.
    Unnamed,
    /// The engine started for one command, and failed afterwards.
    Command,
}

/// What did not end as it should when the engine stopped.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Cleanup {
    ControlServer,
    Rendezvous,
    Runtime,
}

impl fmt::Display for Phase {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::WriterLease => "writer-lease",
            Self::StoreInitialization => "store-initialization",
            Self::ConfigValidation => "config-validation",
            Self::Recovery => "recovery",
            Self::SourceControlStart => "source-control-start",
        })
    }
}

/// The two lines whoever starts an engine looks for.
impl fmt::Display for StartupFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .write_str("Usage engine failed to start or complete its command.\nusage-engine startupFailureKind=")?;
        match self {
            Self::WriterLockContended => write!(formatter, "writer-lock-contended startupPhase={}", Phase::WriterLease),
            Self::In { phase, reason } => {
                write!(formatter, "startup-failure startupPhase={phase}")?;
                match reason {
                    Some(reason) => write!(formatter, " startupReason={reason}"),
                    None => Ok(()),
                }
            }
            Self::Setting(reason) => write!(formatter, "startup-failure startupReason={reason}"),
            Self::Unnamed => formatter.write_str("startup-failure"),
            Self::Command => formatter.write_str("command-failure"),
        }
    }
}

impl fmt::Display for Cleanup {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::ControlServer => "control-server",
            Self::Rendezvous => "rendezvous",
            Self::Runtime => "runtime",
        })
    }
}

pub(crate) fn line(text: impl fmt::Display) {
    JOURNAL.line(text);
}

/// Where everything here is said.
pub(crate) fn journal() -> &'static Arc<Journal> {
    &JOURNAL
}

/// Writes the document that whoever started the engine asked for. They may take as long as they like to read it, until
/// `stopping`: whoever waits here holds nothing that somebody else could need.
pub(crate) async fn answer(document: String, stopping: CancellationToken) -> io::Result<()> {
    let mut writing = tokio::task::spawn_blocking(move || {
        let mut output = io::stdout().lock();
        writeln!(output, "{document}")?;
        output.flush()
    });
    let written = tokio::select! {
        biased;
        written = &mut writing => written,
        () = stopping.cancelled() => tokio::time::timeout(LAST_READER, writing).await?,
    };
    written.map_err(io::Error::other)?
}

pub(crate) fn cleanup_failed(cleanup: Cleanup) {
    line(format_args!("usage-engine cleanupFailure={cleanup}"));
}

/// `why` is made of closed words.
pub(crate) fn store_failed(failed: &str, why: &str) {
    line(format_args!("usage-engine store={failed} {why}"));
}

/// The stream of events is broken: what the engine had to say is no document of the protocol.
pub(crate) fn events_failed() {
    line("usage-engine controlFailure=event-stream");
}

/// A defect of this engine ended a run of a source, or the look for its input. `part` is a closed word. A run that failed
/// for another reason says why in its event.
pub(crate) fn source_panicked(source: SourceId, part: &str) {
    line(format_args!("usage-engine sourceFailure={source} reason={part}"));
}

/// The store has more Sessions than a report may. `reason` is a closed word. `detail` says it to the operator, and holds
/// nothing that was stored.
pub(crate) fn publication_too_large(reason: &str, detail: &str) {
    line(format_args!(
        "usage-engine publicationFailure={reason} detail={detail:?}"
    ));
}

/// A defect of this engine ended a publication. One that failed for another reason says why in its event.
pub(crate) fn publication_panicked() {
    line("usage-engine publicationFailure=panicked");
}

/// A defect of this engine ended a command. Why any other one failed is in its event.
pub(crate) fn command_panicked(command: CommandName) {
    line(format_args!("usage-engine commandFailure={command} reason=panicked"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_start_is_told_in_the_words_of_the_reference() {
        let first = "Usage engine failed to start or complete its command.\nusage-engine startupFailureKind=";
        for (failure, expected) in [
            (
                StartupFailure::WriterLockContended,
                "writer-lock-contended startupPhase=writer-lease",
            ),
            (
                StartupFailure::In {
                    phase: Phase::StoreInitialization,
                    reason: Some("schema-too-new"),
                },
                "startup-failure startupPhase=store-initialization startupReason=schema-too-new",
            ),
            (
                StartupFailure::In {
                    phase: Phase::ConfigValidation,
                    reason: None,
                },
                "startup-failure startupPhase=config-validation",
            ),
            (
                StartupFailure::Setting("log-level-invalid"),
                "startup-failure startupReason=log-level-invalid",
            ),
            (StartupFailure::Unnamed, "startup-failure"),
            (StartupFailure::Command, "command-failure"),
        ] {
            assert_eq!(failure.to_string(), format!("{first}{expected}"));
        }
    }
}
