//! What a program says on standard error while it works. Whoever started it may read nothing, and nothing that it does may
//! wait for that: the lines are written by a thread of their own, and one that finds no room is dropped.

use std::collections::VecDeque;
use std::io::Write;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

/// The lines that may wait for whoever reads them.
const WAITING: usize = 256;
/// How long the end of the program waits for its last lines to be read.
const LAST_LINES: Duration = Duration::from_secs(1);

pub struct Journal {
    /// The first one is being written.
    lines: Mutex<VecDeque<String>>,
    has_changed: Condvar,
}

impl Journal {
    pub fn writing_to(output: impl Write + Send + 'static) -> Arc<Self> {
        let journal = Arc::new(Self {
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
        loop {
            let Some(line) = lines.front().cloned() else {
                lines = self.has_changed.wait(lines).unwrap_or_else(PoisonError::into_inner);
                continue;
            };
            drop(lines);
            // A program whose standard error is closed goes on.
            let _written = output.write_all(line.as_bytes());
            lines = self.lines();
            lines.pop_front();
            self.has_changed.notify_all();
        }
    }

    /// Takes one or more lines, each with its end. Answers with `false` when there is no room for them.
    pub fn add(&self, line: String) -> bool {
        let mut lines = self.lines();
        let has_room = lines.len() < WAITING;
        if has_room {
            lines.push_back(line);
            self.has_changed.notify_all();
        }
        has_room
    }

    /// Waits a moment for what was said to be written, before the process ends.
    pub fn finish(&self) {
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

#[cfg(test)]
mod tests {
    use std::io;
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
            assert_eq!(journal.add(line(index)), index < WAITING);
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
        assert!(journal.add("the last line".to_owned()));
        journal.finish();
        assert!(journal.lines().is_empty());
        let mut said = [0; 13];
        io::Read::read_exact(&mut read, &mut said).unwrap();
        assert_eq!(&said, b"the last line");
    }
}
