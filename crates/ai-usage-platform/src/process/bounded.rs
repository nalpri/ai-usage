//! A program run to its end, within a time and an amount of output.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt as _};
use tokio::time::{Instant, sleep, sleep_until};
use tokio_util::sync::CancellationToken;

use super::group::ProcessGroup;
use super::{ProcessCommand, ProcessError};

/// Once the program ended, a silence this long on an output that stays open means that a descendant holds it.
const HELD_AFTER_SILENCE: Duration = Duration::from_secs(1);
/// The same, when the descendant goes on writing.
const HELD_AFTER: Duration = Duration::from_secs(5);
const MAXIMUM_JUDGED_ERRORS: usize = 4096;
const CHUNK: usize = 16 * 1024;
/// Tells the order of the bytes of a text, and is no part of it.
const MARK: &[u8] = "\u{feff}".as_bytes();

#[derive(Clone, Copy, Debug)]
pub struct ProcessLimits {
    /// The most the program may write on its standard output.
    pub output_bytes: usize,
    pub time: Duration,
}

/// A program that ran to its end. What its exit code means is up to the caller.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Completed<Judgement> {
    pub exit_code: i32,
    pub output: String,
    pub judged_errors: Option<Judgement>,
}

/// Runs a program without input, and reads its output as text.
///
/// Its standard error is read and thrown away, because diagnostics can hold tokens and paths. `judge_errors` sees it once,
/// if it is short, and answers in words of its own. It must not repeat the text.
pub async fn run<Judgement>(
    command: &ProcessCommand,
    limits: ProcessLimits,
    cancellation: &CancellationToken,
    judge_errors: impl FnOnce(&str) -> Option<Judgement>,
) -> Result<Completed<Judgement>, ProcessError> {
    if cancellation.is_cancelled() {
        return Err(ProcessError::Cancelled);
    }
    let mut group = ProcessGroup::start(command, Stdio::null(), Stdio::piped())?;
    let ended = tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(ProcessError::Cancelled),
        () = sleep(limits.time) => Err(ProcessError::TimedOut),
        ended = read_to_end(&mut group, limits.output_bytes) => ended,
    };
    let status = group.kill().await;
    let ended = ended?;
    Ok(Completed {
        exit_code: status
            .ok_or(ProcessError::Closed)?
            .code()
            .ok_or(ProcessError::Signalled)?,
        output: text_of(ended.output)?,
        judged_errors: ended
            .errors
            .and_then(|errors| judge_errors(&String::from_utf8_lossy(errors.strip_prefix(MARK).unwrap_or(&errors)))),
    })
}

fn text_of(mut output: Vec<u8>) -> Result<String, ProcessError> {
    if output.starts_with(MARK) {
        output.drain(..MARK.len());
    }
    String::from_utf8(output).map_err(|_| ProcessError::Undecodable)
}

struct Ended {
    output: Vec<u8>,
    /// `None` when there were more than anybody judges.
    errors: Option<Vec<u8>>,
}

async fn read_to_end(group: &mut ProcessGroup, maximum_output: usize) -> Result<Ended, ProcessError> {
    let (mut output, mut errors) = (Pipe::new(group.take_output()), Pipe::new(group.take_errors()));
    let mut read_output = Vec::new();
    let mut read_errors = Some(Vec::new());
    let mut has_ended = false;
    let mut silent_since = Instant::now();
    let mut held_at = silent_since;
    loop {
        if has_ended && !output.is_open() && !errors.is_open() {
            return Ok(Ended {
                output: read_output,
                errors: read_errors,
            });
        }
        tokio::select! {
            chunk = output.read(), if output.is_open() => {
                if chunk.len() > maximum_output - read_output.len() {
                    return Err(ProcessError::OutputLimit);
                }
                read_output.extend_from_slice(chunk);
                silent_since = Instant::now();
            }
            chunk = errors.read(), if errors.is_open() => {
                read_errors = read_errors.filter(|read| read.len() + chunk.len() <= MAXIMUM_JUDGED_ERRORS);
                if let Some(read) = &mut read_errors {
                    read.extend_from_slice(chunk);
                }
                silent_since = Instant::now();
            }
            () = group.ended(), if !has_ended => {
                has_ended = true;
                silent_since = Instant::now();
                held_at = silent_since + HELD_AFTER;
            }
            () = sleep_until(held_at.min(silent_since + HELD_AFTER_SILENCE)), if has_ended => {
                return Err(ProcessError::OutputHeld);
            }
        }
    }
}

/// One end of a pipe, until the other one is closed.
struct Pipe<Source> {
    source: Option<Source>,
    chunk: Vec<u8>,
}

impl<Source: AsyncRead + Unpin> Pipe<Source> {
    fn new(source: Option<Source>) -> Self {
        Self {
            source,
            chunk: vec![0; CHUNK],
        }
    }

    const fn is_open(&self) -> bool {
        self.source.is_some()
    }

    /// The next bytes, or none when the pipe is closed. A read that is dropped loses nothing.
    async fn read(&mut self) -> &[u8] {
        let read = match &mut self.source {
            Some(source) => source.read(&mut self.chunk).await.unwrap_or(0),
            None => 0,
        };
        if read == 0 {
            self.source = None;
        }
        self.chunk.get(..read).unwrap_or_default()
    }
}
