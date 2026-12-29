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
    /// Absent after a failed write or the end of the conversation.
    input: Option<ChildStdin>,
    output: ChildStdout,
    /// How many bytes it may still write.
    output_left: usize,
    to_send: Vec<u8>,
    /// How many bytes the system took for it.
    sent: usize,
    reads_before_write: u8,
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
            sent: 0,
            reads_before_write: 0,
            chunk: vec![0; CHUNK],
            received: Received::default(),
        })
    }

    /// Queues a text with no line break and ends the line. Once the conversation ends, nothing is queued.
    ///
    /// Gives what [`InteractiveProcess::sent`] reaches once the line is written whole. Nothing answers it before.
    pub fn send(&mut self, line: &str) -> usize {
        let end = self.sent + self.to_send.len() + line.len() + 1;
        if self.input.is_some() {
            self.to_send.extend_from_slice(line.as_bytes());
            self.to_send.push(b'\n');
        }
        end
    }

    pub fn pid(&self) -> Option<u32> {
        self.group.pid()
    }

    /// How many bytes were written to the program.
    pub fn sent(&self) -> usize {
        self.sent
    }

    /// Writes all that waits to be sent, as far as the program takes it. What it writes meanwhile is kept.
    pub async fn flush(&mut self) {
        while !self.to_send.is_empty() {
            match self.exchange().await {
                Ok(true) => {}
                Ok(false) => {
                    self.hang_up();
                    return;
                }
                Err(_) => return,
            }
        }
    }

    /// A line that was received already, without its end. It was written before whatever is sent next.
    pub fn received_line(&mut self) -> Option<Vec<u8>> {
        self.received.next_line()
    }

    /// The next line, without its end. `None` when the program closed its output, which ends the conversation. A wait
    /// that is dropped loses nothing.
    ///
    /// The limit counts what was received, and a line is only given out when all that came with it is within the limit.
    ///
    /// It fails with [`ProcessError::Closed`] once, when the program does not take what was sent. What it wrote can still
    /// be read then.
    pub async fn next_line(&mut self) -> Result<Option<Vec<u8>>, ProcessError> {
        let line = self.read_line().await?;
        if line.is_none() {
            self.hang_up();
        }
        Ok(line)
    }

    /// Like next_line, but keep the input open at EOF and wait for the process to exit.
    /// A client that closed stdout may still need an interrupt on stdin.
    pub async fn next_line_until_exit(&mut self) -> Result<Option<Vec<u8>>, ProcessError> {
        if let Some(line) = self.read_line().await? {
            return Ok(Some(line));
        }
        loop {
            tokio::select! {
                biased;
                () = self.group.ended() => {
                    self.hang_up();
                    return Ok(None);
                }
                written = write_some(&mut self.input, &self.to_send), if !self.to_send.is_empty() => {
                    self.wrote(written)?;
                }
            }
        }
    }

    async fn read_line(&mut self) -> Result<Option<Vec<u8>>, ProcessError> {
        loop {
            if let Some(line) = self.received.next_line() {
                return Ok(Some(line));
            }
            if !self.exchange().await? {
                return Ok(None);
            }
        }
    }

    /// What the program wrote after its last line break. Once its output is closed, that is a line that it did not end.
    pub fn unfinished_line(&mut self) -> Option<Vec<u8>> {
        self.received.rest()
    }

    /// Whether the program itself ended. What it wrote may still be there to be read.
    pub fn has_ended(&self) -> bool {
        self.group.has_ended()
    }

    /// Stops a client that broke the protocol, even while the owner is waiting for a durable record.
    pub fn kill_group(&self) {
        self.group.signal(rustix::process::Signal::KILL);
    }

    /// Prefer a read, so that a program that was dead before it is asked gives EOF before a refused write: a pipe holds less
    /// than four full reads. After four reads with a pending question, give the writer the first chance. A program that
    /// dies only then may refuse the write first.
    async fn exchange(&mut self) -> Result<bool, ProcessError> {
        let waiting = !self.to_send.is_empty();
        let read = self.output.read(&mut self.chunk);
        let write = write_some(&mut self.input, &self.to_send);
        let size = if waiting && self.reads_before_write >= 4 {
            tokio::select! {
                biased;
                written = write => return self.wrote(written),
                size = read => size,
            }
        } else {
            tokio::select! {
                biased;
                size = read => size,
                written = write, if waiting => return self.wrote(written),
            }
        };
        let chunk = self.chunk.get(..size.unwrap_or(0)).unwrap_or_default();
        if chunk.is_empty() {
            return Ok(false);
        }
        let Some(output_left) = self.output_left.checked_sub(chunk.len()) else {
            self.output_left = 0;
            return Err(ProcessError::OutputLimit);
        };
        self.output_left = output_left;
        self.received.push(chunk);
        if waiting {
            self.reads_before_write = self.reads_before_write.saturating_add(1);
        }
        Ok(true)
    }

    fn wrote(&mut self, written: Result<usize, ProcessError>) -> Result<bool, ProcessError> {
        self.reads_before_write = 0;
        let Ok(written) = written else {
            self.hang_up();
            return Err(ProcessError::Closed);
        };
        self.to_send.drain(..written);
        self.sent += written;
        Ok(true)
    }

    /// Closes the input of the program, and forgets what it did not take.
    fn hang_up(&mut self) {
        self.input = None;
        self.to_send = Vec::new();
    }

    /// Closes the input of the program, waits this long for it to end by itself, asks its group to end and waits this
    /// long again, then kills what is left. Returns once it is reaped.
    pub async fn stop(self, leaves_within: Duration, terminates_within: Duration) {
        self.stop_and_wait(leaves_within, terminates_within).await;
    }

    /// Like stop, but reports whether we saw the child reaped.
    pub async fn stop_and_wait(self, leaves_within: Duration, terminates_within: Duration) -> bool {
        // Its output is closed as well, so a program that is still writing does not wait for a reader.
        let Self {
            group, input, output, ..
        } = self;
        drop((input, output));
        group.end(leaves_within, terminates_within).await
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

    fn rest(&mut self) -> Option<Vec<u8>> {
        let rest = self.bytes.get(self.start..)?.to_vec();
        *self = Self::default();
        (!rest.is_empty()).then_some(rest)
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
