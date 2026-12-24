//! What the engine says on standard error, for whoever reads its journal: one line for each failure, made of closed
//! words. No line holds a path, an answer of a provider or the text of an error. Standard output is for the document that
//! was asked for.

use std::collections::VecDeque;
use std::io::{self, Write};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use std::{fmt, thread};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::CommandName;
use ai_usage_platform::event_log::{LossReason, Losses};
use ai_usage_store::StoreErrorReason;
use tokio_util::sync::CancellationToken;

/// The lines that may wait for whoever reads standard error.
const WAITING: usize = 256;
/// How long the end of the process waits for its last lines to be read.
const LAST_LINES: Duration = Duration::from_secs(1);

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

/// Written by a thread of its own. Whoever started the engine may read nothing, and nothing the engine does may wait for
/// that: a line that finds no room is dropped.
struct Journal {
    /// The first one is being written.
    lines: Mutex<VecDeque<String>>,
    has_changed: Condvar,
}

impl Journal {
    fn writing_to(output: impl Write + Send + 'static) -> Arc<Self> {
        let journal = Arc::new(Self {
            lines: Mutex::default(),
            has_changed: Condvar::new(),
        });
        let writing = Arc::clone(&journal);
        // An engine without this thread says nothing, and goes on.
        drop(
            thread::Builder::new()
                .name("journal".to_owned())
                .spawn(move || writing.write(output)),
        );
        journal
    }

    fn write(&self, mut output: impl Write) {
        let mut lines = self.lines();
        loop {
            let Some(line) = lines.front().cloned() else {
                lines = self.has_changed.wait(lines).unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            drop(lines);
            // An engine whose standard error is closed goes on.
            let _written = output.write_all(line.as_bytes());
            lines = self.lines();
            lines.pop_front();
            self.has_changed.notify_all();
        }
    }

    fn add(&self, line: String) {
        let mut lines = self.lines();
        if lines.len() < WAITING {
            lines.push_back(line);
            self.has_changed.notify_all();
        }
    }

    fn finish(&self) {
        let is_waiting = |lines: &mut VecDeque<String>| !lines.is_empty();
        drop(
            self.has_changed
                .wait_timeout_while(self.lines(), LAST_LINES, is_waiting),
        );
    }

    fn lines(&self) -> MutexGuard<'_, VecDeque<String>> {
        self.lines.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub(crate) fn line(text: impl fmt::Display) {
    JOURNAL.add(format!("{text}\n"));
}

/// Waits a moment for what was said to be written, before the process ends.
pub(crate) fn finish() {
    JOURNAL.finish();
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

/// The stream of events is broken: what the engine had to say is no document of the protocol.
pub(crate) fn events_failed() {
    line("usage-engine controlFailure=event-stream");
}

/// `failure` is a closed word: the reason of a provider or of the store.
pub(crate) fn source_failed(source: SourceId, failure: &str) {
    line(format_args!("usage-engine sourceFailure={source} reason={failure}"));
}

/// `reason` is a closed word. `detail` says it to the operator, and holds nothing that was stored.
pub(crate) fn publication_failed(reason: &str, detail: Option<&str>) {
    match detail {
        Some(detail) => line(format_args!(
            "usage-engine publicationFailure={reason} detail={detail:?}"
        )),
        None => line(format_args!("usage-engine publicationFailure={reason}")),
    }
}

/// The revisions that no reader can use any more were not deleted. The next publication deletes them.
pub(crate) fn revisions_kept(reason: StoreErrorReason) {
    line(format_args!("usage-engine retentionFailure={}", reason.as_str()));
}

/// A source was not read at its cadence, so many times in a row.
pub(crate) fn source_missed(source: SourceId, miss: Miss, cadences: u64) {
    line(format_args!(
        "usage-engine sourceMissed={source} reason={miss} cadences={cadences}"
    ));
}

/// The log of events is not whole. Without a reason it is told at the end, with all that was lost.
pub(crate) fn events_lost(reason: Option<LossReason>, Losses { dropped, failed }: Losses) {
    match reason {
        Some(reason) => line(format_args!(
            "usage-engine logFailure={reason} dropped={dropped} failed={failed}"
        )),
        None => line(format_args!("usage-engine logLosses dropped={dropped} failed={failed}")),
    }
}

/// `reason` is a closed word.
pub(crate) fn command_failed(command: CommandName, reason: &str) {
    line(format_args!("usage-engine commandFailure={command} reason={reason}"));
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;

    /// Takes nothing while `held` has a sender, like a pipe that is full.
    struct Unread {
        held: mpsc::Receiver<()>,
        said: mpsc::Sender<String>,
    }

    impl Write for Unread {
        fn write(&mut self, text: &[u8]) -> io::Result<usize> {
            assert!(self.held.recv().is_err());
            self.said.send(String::from_utf8_lossy(text).into_owned()).unwrap();
            Ok(text.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn an_output_that_nobody_reads_holds_nothing_up() {
        let (release, held) = mpsc::channel();
        let (said, heard) = mpsc::channel();
        let journal = Journal::writing_to(Unread { held, said });
        let line = |index: usize| format!("line {index}");
        for index in 0..10_000 {
            journal.add(line(index));
        }
        // The end of the process does not wait for ever either.
        journal.finish();
        assert_eq!(journal.lines().len(), WAITING);
        assert!(heard.try_recv().is_err());

        // Whoever reads it then gets the first ones.
        drop(release);
        journal.finish();
        assert!(heard.try_iter().eq((0..WAITING).map(line)));
    }

    #[test]
    fn the_last_line_is_written_before_the_end() {
        let (mut read, write) = io::pipe().unwrap();
        let journal = Journal::writing_to(write);
        journal.add("the last line".to_owned());
        journal.finish();
        assert!(journal.lines().is_empty());
        let mut said = [0; 13];
        io::Read::read_exact(&mut read, &mut said).unwrap();
        assert_eq!(&said, b"the last line");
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
