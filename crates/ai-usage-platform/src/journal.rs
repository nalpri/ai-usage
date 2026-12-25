//! What a program says on standard error while it works. Whoever started it may read nothing, and nothing that it does may
//! wait for that: the lines are written by a thread of their own, and one that finds no room is dropped.

use std::collections::VecDeque;
use std::io::{self, Write};
use std::os::fd::AsFd;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use std::{fmt, thread};

use rustix::event::{PollFd, PollFlags, Timespec, poll};

use crate::aside::aside;
use crate::event_log::{Console, Losses, Outcome};

/// The lines that may wait for whoever reads them.
const WAITING: usize = 256;
/// How long the end of the program waits for its last lines to be read.
const LAST_LINES: Duration = Duration::from_secs(1);
/// The same once somebody asked twice for the end, when standard error is full: a reader who is only late still gets the
/// line that says so.
const LAST_LINE: Duration = Duration::from_millis(200);
/// How long a pipe that does not block is left alone when it is full.
const LOOK_AGAIN: Duration = Duration::from_millis(10);

pub struct Journal {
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
    pub fn writing_to(output: impl Write + Send + 'static) -> Arc<Self> {
        let journal = Arc::new(Self {
            failed: AtomicU64::new(0),
            lines: Mutex::default(),
            has_changed: Condvar::new(),
        });
        let writing = Arc::clone(&journal);
        // A program without this thread says nothing, and goes on.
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
            // A program whose standard error is closed goes on.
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

    pub fn line(&self, text: impl fmt::Display) {
        // A line that is lost is no reason to say more.
        let _has_room = self.add(false, &text);
    }

    /// Answers with `false` when there is no room for the line.
    fn add(&self, is_event: bool, text: &dyn fmt::Display) -> bool {
        let mut lines = self.lines();
        let has_room = lines.len() < WAITING;
        if has_room {
            let text = format!("{text}\n");
            lines.push_back(Line { is_event, text });
            self.has_changed.notify_all();
        }
        has_room
    }

    /// Waits a moment for what was said to be written, before the process ends.
    pub fn finish(&self) {
        self.wait(LAST_LINES);
    }

    /// The same for somebody who does not want to wait. The lines go to `output`.
    pub fn finish_at_once(&self, output: impl AsFd) {
        self.wait(last_patience(output));
    }

    /// The same as [`Journal::finish`] for a program that listens to signals meanwhile.
    pub async fn finished(self: &Arc<Self>) {
        let journal = Arc::clone(self);
        aside(move || journal.finish()).await;
    }

    fn wait(&self, patience: Duration) {
        let is_waiting = |lines: &mut VecDeque<Line>| !lines.is_empty();
        drop(self.has_changed.wait_timeout_while(self.lines(), patience, is_waiting));
    }

    fn lines(&self) -> MutexGuard<'_, VecDeque<Line>> {
        self.lines.lock().unwrap_or_else(PoisonError::into_inner)
    }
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
impl Console for Arc<Journal> {
    fn copy(&self, lines: &str, _: Outcome) -> bool {
        self.add(true, &lines)
    }

    fn say(&self, line: &str) {
        self.line(line);
    }

    fn lost(&self, until: Instant) -> Losses {
        let patience = until.saturating_duration_since(Instant::now());
        let is_waiting = |lines: &mut VecDeque<Line>| lines.iter().any(|line| line.is_event);
        let waited = self.has_changed.wait_timeout_while(self.lines(), patience, is_waiting);
        let (mut lines, _) = waited.unwrap_or_else(PoisonError::into_inner);
        // The first one is being written, and stays for that. It counts as lost, although it may still arrive.
        let left = lines.iter().filter(|line| line.is_event).count();
        let mut place = 0;
        lines.retain(|line| {
            place += 1;
            place == 1 || !line.is_event
        });
        Losses {
            dropped: u64::try_from(left).unwrap_or(u64::MAX),
            failed: self.failed.load(Ordering::Relaxed),
        }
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
            for line in ["first", "second", "third"] {
                assert!(journal.copy(line, Outcome::Success));
            }
            journal.finish();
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
        let line = |index: usize| format!("line {index}\n");
        for index in 0..10_000 {
            assert_eq!(journal.copy(line(index).trim_end(), Outcome::Success), index < WAITING);
        }
        // The end of the process does not wait for ever either.
        journal.wait(LAST_LINE);
        assert_eq!(journal.lines().len(), WAITING);
        assert!(heard.try_recv().is_err());

        // Whoever reads it then gets the first ones.
        drop(release);
        journal.finish();
        assert!(heard.try_iter().eq((0..WAITING).map(line)));
    }

    #[test]
    fn events_that_nobody_read_until_the_end_are_lost() {
        let (release, held) = mpsc::channel();
        let (said, heard) = mpsc::channel();
        let journal = Journal::writing_to(Unread { held, said });
        for event in ["first", "second", "third"] {
            assert!(journal.copy(event, Outcome::Success));
        }
        journal.line("a notice");
        assert_eq!(journal.lost(Instant::now()), Losses { dropped: 3, failed: 0 });

        // Only the one that was being written can still arrive, and what is no event.
        drop(release);
        journal.finish();
        assert!(heard.try_iter().eq(["first\n", "a notice\n"].map(str::to_owned)));
        assert_eq!(journal.lost(Instant::now()), Losses::default());
    }

    #[test]
    fn the_last_line_is_written_before_the_end() {
        let (mut read, write) = io::pipe().unwrap();
        let journal = Journal::writing_to(write);
        assert!(journal.copy("the last line", Outcome::Success));
        journal.finish();
        assert!(journal.lines().is_empty());
        let mut said = [0; 13];
        io::Read::read_exact(&mut read, &mut said).unwrap();
        assert_eq!(&said, b"the last line");
    }
}
