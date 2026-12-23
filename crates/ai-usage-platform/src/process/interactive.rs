//! A program that is talked with, one line at a time.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::process::{ChildStdin, ChildStdout};

use super::group::ProcessGroup;
use super::{ProcessCommand, ProcessError};

const CHUNK: usize = 64 * 1024;

/// A running program, its input and its output. It is killed when this is dropped. Its standard error goes nowhere.
///
/// Neither side can block the other for ever: what is sent waits in memory, and is written while the next line is waited
/// for. So the caller's deadline for an answer is also the one for the question.
pub struct InteractiveProcess {
    group: ProcessGroup,
    /// `None` once the program closed it, or its output.
    input: Option<ChildStdin>,
    output: ChildStdout,
    /// How many bytes it may still write.
    output_left: usize,
    to_send: Vec<u8>,
    chunk: Vec<u8>,
    received: Received,
}

impl InteractiveProcess {
    /// Starts a program that may write this much in all.
    pub fn start(command: &ProcessCommand, maximum_output_bytes: usize) -> Result<Self, ProcessError> {
        let mut group = ProcessGroup::start(command, Stdio::piped(), Stdio::null())?;
        let input = group.take_input().ok_or(ProcessError::Unavailable)?;
        let output = group.take_output().ok_or(ProcessError::Unavailable)?;
        Ok(Self {
            group,
            input: Some(input),
            output,
            output_left: maximum_output_bytes,
            to_send: Vec::new(),
            chunk: vec![0; CHUNK],
            received: Received::default(),
        })
    }

    /// Sends a text that holds no line break, and ends the line. A program that closed its input or its output does not
    /// get it.
    pub fn send(&mut self, line: &str) {
        if self.input.is_some() {
            self.to_send.extend_from_slice(line.as_bytes());
            self.to_send.push(b'\n');
        }
    }

    /// A line that was received already, without its end. It was written before whatever is sent next.
    pub fn received_line(&mut self) -> Option<Vec<u8>> {
        self.received.next_line()
    }

    /// The next line, without its end. `None` when the program closed its output: what it wrote after the last line break
    /// is no line. A wait that is dropped loses nothing.
    ///
    /// It fails with [`ProcessError::Closed`] once, when the program does not take what was sent. What it wrote can still
    /// be read then.
    pub async fn next_line(&mut self) -> Result<Option<Vec<u8>>, ProcessError> {
        loop {
            if let Some(line) = self.received.next_line() {
                return Ok(Some(line));
            }
            tokio::select! {
                written = write_some(&mut self.input, &self.to_send), if !self.to_send.is_empty() => {
                    let Ok(written) = written else {
                        self.hang_up();
                        return Err(ProcessError::Closed);
                    };
                    self.to_send.drain(..written);
                }
                read = self.output.read(&mut self.chunk) => {
                    // An output that cannot be read has nothing more to give either.
                    let chunk = self.chunk.get(..read.unwrap_or(0)).unwrap_or_default();
                    if chunk.is_empty() {
                        self.hang_up();
                        return Ok(None);
                    }
                    // Before any line of it is looked at, so that the limit does not depend on what is in there.
                    self.output_left = self
                        .output_left
                        .checked_sub(chunk.len())
                        .ok_or(ProcessError::OutputLimit)?;
                    self.received.push(chunk);
                }
            }
        }
    }

    /// Closes the input of the program, and forgets what it did not take.
    fn hang_up(&mut self) {
        self.input = None;
        self.to_send = Vec::new();
    }

    /// Closes the input of the program, waits this long for it to end by itself, asks its group to end and waits this
    /// long again, then kills what is left. Returns once it is reaped.
    pub async fn stop(self, leaves_within: Duration, terminates_within: Duration) {
        // Its output is closed as well, so a program that is still writing does not wait for a reader.
        let Self {
            group, input, output, ..
        } = self;
        drop((input, output));
        group.end(leaves_within, terminates_within).await;
    }
}

/// Writes a part, and says how much. A write that is dropped wrote nothing.
async fn write_some(input: &mut Option<ChildStdin>, bytes: &[u8]) -> Result<usize, ProcessError> {
    let input = input.as_mut().ok_or(ProcessError::Closed)?;
    match input.write(bytes).await {
        Ok(0) | Err(_) => Err(ProcessError::Closed),
        Ok(written) => Ok(written),
    }
}

/// What was read and not looked at yet.
#[derive(Default)]
struct Received {
    bytes: Vec<u8>,
    /// Where the next line begins.
    start: usize,
    /// How far no line break was found.
    searched: usize,
}

impl Received {
    fn push(&mut self, chunk: &[u8]) {
        self.bytes.drain(..self.start);
        self.searched -= self.start;
        self.start = 0;
        self.bytes.extend_from_slice(chunk);
    }

    fn next_line(&mut self) -> Option<Vec<u8>> {
        let mut unsearched = self.bytes.get(self.searched..)?.iter();
        let Some(length) = unsearched.position(|byte| *byte == b'\n') else {
            self.searched = self.bytes.len();
            return None;
        };
        let end = self.searched + length;
        let line = self.bytes.get(self.start..end)?.to_vec();
        self.start = end + 1;
        self.searched = self.start;
        Some(line)
    }
}
