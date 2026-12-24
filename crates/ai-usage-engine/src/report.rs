//! What the engine says on standard error, for whoever reads its journal: one line for each failure, made of closed
//! words. No line holds a path, an answer of a provider or the text of an error. Standard output is for the document that
//! was asked for.

use std::fmt;
use std::io::{self, Write};
use std::os::fd::AsFd;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::CommandName;
use rustix::event::{PollFd, PollFlags, Timespec, poll};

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

/// Why a provider was not asked when it was due. What it answered when it was asked is told by [`source_failed`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Miss {
    /// No engine ran.
    EngineStopped,
    /// The engine ran, and had no time for it: it was paused, or the machine had none to give.
    EngineHeldUp,
    /// The provider before it did not end.
    LaneBusy,
    MachineAsleep,
}

impl fmt::Display for Miss {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::EngineStopped => "engine-stopped",
            Self::EngineHeldUp => "engine-held-up",
            Self::LaneBusy => "lane-busy",
            Self::MachineAsleep => "machine-asleep",
        })
    }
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
    write_at_once(io::stderr().lock(), &format!("{text}\n"));
}

/// Drops the text when there is no room for it now. Whoever started the engine may read nothing, and nothing the engine
/// does may wait for that. An engine whose standard error is closed goes on too.
fn write_at_once(mut output: impl AsFd + Write, text: &str) {
    // A pipe that says it can be written to has room for 512 bytes at least, and for 4096 on Linux.
    let has_room = poll(&mut [PollFd::new(&output, PollFlags::OUT)], Some(&Timespec::default()));
    if has_room.is_ok_and(|ready| ready > 0) {
        let _written = output.write_all(text.as_bytes());
    }
}

/// The document that whoever started the engine asked for.
pub(crate) fn answer(document: impl fmt::Display) -> io::Result<()> {
    let mut output = io::stdout().lock();
    writeln!(output, "{document}")?;
    output.flush()
}

pub(crate) fn cleanup_failed(cleanup: Cleanup) {
    line(format_args!("usage-engine cleanupFailure={cleanup}"));
}

/// The stream of events is broken: what the engine had to say is no document of the protocol.
pub(crate) fn events_failed() {
    line("usage-engine controlFailure=event-stream");
}

/// `failure` is a closed word: the reason of a provider or of the store.
pub(crate) fn source_failed(source: SourceId, failure: &str) {
    line(format_args!("usage-engine sourceFailure={source} reason={failure}"));
}

/// A source was not read at its cadence, so many times in a row.
pub(crate) fn source_missed(source: SourceId, miss: Miss, cadences: u64) {
    line(format_args!(
        "usage-engine sourceMissed={source} reason={miss} cadences={cadences}"
    ));
}

/// `reason` is a closed word.
pub(crate) fn command_failed(command: CommandName, reason: &str) {
    line(format_args!("usage-engine commandFailure={command} reason={reason}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_output_that_nobody_reads_holds_nothing_up() {
        let (mut read, write) = std::io::pipe().unwrap();
        for _ in 0..10_000 {
            write_at_once(&write, "one line of a journal that nobody reads\n");
        }
        drop(write);
        let mut said = String::new();
        std::io::Read::read_to_string(&mut read, &mut said).unwrap();
        let count = said.lines().count();
        assert!((100..10_000).contains(&count), "{count}");
        assert!(
            said.lines()
                .all(|line| line == "one line of a journal that nobody reads")
        );
    }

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
