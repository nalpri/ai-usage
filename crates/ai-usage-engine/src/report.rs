//! What the engine says on standard error, for whoever reads its journal: one line for each failure, made of closed
//! words, and a copy of the events of its log. No line holds a path, an answer of a provider or the text of an error.
//! Standard output is for the document that was asked for.

use std::collections::VecDeque;
use std::io::{self, Write};
use std::os::fd::AsFd;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use std::{fmt, thread};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::CommandName;
use ai_usage_platform::event_log::Console;
use ai_usage_store::StoreErrorReason;
use rustix::event::{PollFd, PollFlags, Timespec, poll};
use tokio_util::sync::CancellationToken;

/// The lines that may wait for whoever reads standard error.
const WAITING: usize = 256;
/// How long the end of the process waits for its last lines to be read.
const LAST_LINES: Duration = Duration::from_secs(1);
/// The same once somebody asked twice for the end, when standard error is full: a reader who is only late still gets the
/// line that says so.
const LAST_LINE: Duration = Duration::from_millis(200);
/// How long a pipe that does not block is left alone when it is full.
const LOOK_AGAIN: Duration = Duration::from_millis(10);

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

/// Why a provider was not asked when it was due.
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
    /// How many events could not be written.
    failed: AtomicU64,
    /// The first one is being written.
    lines: Mutex<VecDeque<Line>>,
    has_changed: Condvar,
}

/// One or more lines that belong together, with their end.
#[derive(Clone)]
struct Line {
    is_event: bool,
    text: String,
}

impl Journal {
    fn writing_to(output: impl Write + Send + 'static) -> Arc<Self> {
        let journal = Arc::new(Self {
            failed: AtomicU64::new(0),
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
        // A part of the last line is there, without its end.
        let mut is_broken = false;
        loop {
            let Some(Line { is_event, text }) = lines.front().cloned() else {
                lines = self.has_changed.wait(lines).unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            drop(lines);
            let text = if is_broken { format!("\n{text}") } else { text };
            // An engine whose standard error is closed goes on.
            let written = put(&mut output, text.as_bytes());
            is_broken = match written {
                Ok(()) => false,
                Err(0) => is_broken,
                Err(_) => true,
            };
            if written.is_err() && is_event {
                self.failed.fetch_add(1, Ordering::Relaxed);
            }
            lines = self.lines();
            lines.pop_front();
            self.has_changed.notify_all();
        }
    }

    /// Answers with `false` when there is no room for the line.
    fn add(&self, line: Line) -> bool {
        let mut lines = self.lines();
        let has_room = lines.len() < WAITING;
        if has_room {
            lines.push_back(line);
            self.has_changed.notify_all();
        }
        has_room
    }

    fn finish(&self, patience: Duration) {
        let is_waiting = |lines: &mut VecDeque<Line>| !lines.is_empty();
        drop(self.has_changed.wait_timeout_while(self.lines(), patience, is_waiting));
    }

    fn lines(&self) -> MutexGuard<'_, VecDeque<Line>> {
        self.lines.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Writes all of a text, or answers with how much of it is there. A pipe that does not block takes a part, and the rest once
/// somebody has read.
fn put(output: &mut impl Write, text: &[u8]) -> Result<(), usize> {
    let mut written = 0;
    while let Some(rest) = text.get(written..).filter(|rest| !rest.is_empty()) {
        match output.write(rest) {
            Ok(0) => return Err(written),
            Ok(more) => written += more,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => thread::sleep(LOOK_AGAIN),
            Err(_) => return Err(written),
        }
    }
    Ok(())
}

pub(crate) fn line(text: impl fmt::Display) {
    // A line that is lost is no reason to say more.
    let _has_room = JOURNAL.add(Line {
        is_event: false,
        text: format!("{text}\n"),
    });
}

/// Waits a moment for what was said to be written, before the process ends.
pub(crate) fn finish() {
    JOURNAL.finish(LAST_LINES);
}

/// The same for somebody who does not want to wait.
pub(crate) fn finish_at_once() {
    JOURNAL.finish(last_patience(io::stderr()));
}

/// Only somebody who does not read makes the last wait a short one. Where a line has room it is written, but a busy host can
/// take longer than [`LAST_LINE`] for that.
fn last_patience(output: impl AsFd) -> Duration {
    let mut output = [PollFd::new(&output, PollFlags::OUT)];
    match poll(&mut output, Some(&Timespec::default())) {
        Ok(0) => LAST_LINE,
        _ => LAST_LINES,
    }
}

/// Where the log of events is copied.
pub(crate) struct StandardError;

impl Console for StandardError {
    fn copy(&self, lines: &str) -> bool {
        JOURNAL.add(Line {
            is_event: true,
            text: format!("{lines}\n"),
        })
    }

    fn say(&self, text: &str) {
        line(text);
    }

    fn failed(&self) -> u64 {
        JOURNAL.failed.load(Ordering::Relaxed)
    }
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

/// A run of a source failed, or the look for its input. `failure` is a closed word. A provider that gives no answer fails
/// no run: the status tells it as a warning.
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

    fn event(text: &str) -> Line {
        Line {
            is_event: true,
            text: text.to_owned(),
        }
    }

    /// Takes so many bytes at each call, or fails.
    struct Broken {
        answers: std::vec::IntoIter<Result<usize, io::ErrorKind>>,
        said: mpsc::Sender<Vec<u8>>,
    }

    impl Write for Broken {
        fn write(&mut self, text: &[u8]) -> io::Result<usize> {
            let taken = self.answers.next().unwrap_or(Ok(text.len()))?.min(text.len());
            self.said.send(text[..taken].to_vec()).unwrap();
            Ok(taken)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_line_that_was_written_in_part_breaks_no_other() {
        use io::ErrorKind::{BrokenPipe, Interrupted, StorageFull, WouldBlock};
        for (answers, expected, failed) in [
            // Somebody reads the rest later.
            (
                vec![Ok(2), Err(WouldBlock), Err(Interrupted), Ok(1)],
                "first\nsecond\nthird\n",
                0,
            ),
            (vec![Err(BrokenPipe)], "second\nthird\n", 1),
            (vec![Ok(2), Err(StorageFull)], "fi\nsecond\nthird\n", 1),
            (vec![Ok(2), Err(StorageFull), Err(StorageFull)], "fi\nthird\n", 2),
        ] {
            let (said, heard) = mpsc::channel();
            let answers = answers.into_iter();
            let journal = Journal::writing_to(Broken { answers, said });
            for line in ["first\n", "second\n", "third\n"] {
                assert!(journal.add(event(line)));
            }
            journal.finish(LAST_LINES);
            let heard: Vec<u8> = heard.try_iter().flatten().collect();
            assert_eq!(String::from_utf8(heard).unwrap(), expected);
            assert_eq!(journal.failed.load(Ordering::Relaxed), failed);
        }
    }

    #[test]
    fn an_output_that_nobody_reads_holds_nothing_up() {
        let (release, held) = mpsc::channel();
        let (said, heard) = mpsc::channel();
        let journal = Journal::writing_to(Unread { held, said });
        let line = |index: usize| format!("line {index}");
        for index in 0..10_000 {
            assert_eq!(journal.add(event(&line(index))), index < WAITING);
        }
        // The end of the process does not wait for ever either.
        journal.finish(LAST_LINE);
        assert_eq!(journal.lines().len(), WAITING);
        assert!(heard.try_recv().is_err());

        // Whoever reads it then gets the first ones.
        drop(release);
        journal.finish(LAST_LINES);
        assert!(heard.try_iter().eq((0..WAITING).map(line)));
    }

    #[test]
    fn only_an_output_that_takes_no_more_is_given_up_early() {
        let directory = tempfile::TempDir::new().unwrap();
        let file = std::fs::File::create(directory.path().join("errors")).unwrap();
        assert_eq!(last_patience(file), LAST_LINES);
        let (read, mut write) = io::pipe().unwrap();
        assert_eq!(last_patience(&write), LAST_LINES);
        rustix::io::ioctl_fionbio(&write, true).unwrap();
        while write.write(&[b'.'; 4096]).is_ok() {}
        assert_eq!(last_patience(&write), LAST_LINE);
        drop(read);
        // Then a line fails, and nobody waits for it.
        assert_eq!(last_patience(&write), LAST_LINES);
    }

    #[test]
    fn the_last_line_is_written_before_the_end() {
        let (mut read, write) = io::pipe().unwrap();
        let journal = Journal::writing_to(write);
        assert!(journal.add(event("the last line")));
        journal.finish(LAST_LINES);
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
