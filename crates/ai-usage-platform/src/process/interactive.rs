//! A program that is talked with, one line at a time.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::{ChildStdin, ChildStdout};

use super::group::ProcessGroup;
use super::{ProcessCommand, ProcessError};

/// A running program, its input and its output. It is killed when this is dropped. Its standard error goes nowhere.
pub struct InteractiveProcess {
    group: ProcessGroup,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    /// How many bytes it may still write.
    output_left: usize,
}

impl InteractiveProcess {
    /// Starts a program that may write this much in all.
    pub fn start(command: &ProcessCommand, maximum_output_bytes: usize) -> Result<Self, ProcessError> {
        let mut group = ProcessGroup::start(command, Stdio::piped(), Stdio::null())?;
        let input = group.take_input().ok_or(ProcessError::Unavailable)?;
        let output = group.take_output().ok_or(ProcessError::Unavailable)?;
        Ok(Self {
            group,
            input,
            output: BufReader::new(output),
            output_left: maximum_output_bytes,
        })
    }

    /// Sends a text that holds no line break, and ends the line.
    pub async fn send(&mut self, line: &str) -> Result<(), ProcessError> {
        let line = format!("{line}\n");
        self.input
            .write_all(line.as_bytes())
            .await
            .map_err(|_| ProcessError::Closed)
    }

    /// The next line, without its end. `None` when the program closed its output.
    ///
    /// A wait that is dropped may have read a part of the line, which is lost: then the conversation is over.
    pub async fn next_line(&mut self) -> Result<Option<Vec<u8>>, ProcessError> {
        let mut line = Vec::new();
        loop {
            let bytes = self.output.fill_buf().await.map_err(|_| ProcessError::Closed)?;
            if bytes.is_empty() {
                return Ok((!line.is_empty()).then_some(line));
            }
            let end = bytes.iter().position(|byte| *byte == b'\n');
            let (part, read) = match end {
                Some(end) => (bytes.get(..end).unwrap_or_default(), end + 1),
                None => (bytes, bytes.len()),
            };
            self.output_left = self.output_left.checked_sub(read).ok_or(ProcessError::OutputLimit)?;
            line.extend_from_slice(part);
            self.output.consume(read);
            if end.is_some() {
                return Ok(Some(line));
            }
        }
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
