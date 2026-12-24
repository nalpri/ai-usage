//! One connection to the events of an engine, as server-sent events.

use std::time::Duration;

use ai_usage_domain::json_input;
use reqwest::Response;
use tokio::time::{Instant, timeout_at};

use crate::bounds::STATUS_EVENT;
use crate::client::document;
use crate::error::{ControlError, ErrorCode, ErrorPayload, Operation};
use crate::event::{Event, Payload};
use crate::javascript::BYTE_ORDER_MARK;

const OPERATION: Operation = Operation::Events;
/// The name of every event of an engine. What happened is in the document.
const EVENT_NAME: &str = "usage-engine";

#[derive(Debug)]
pub(crate) struct EventStream {
    response: Response,
    frames: Frames,
    idle: Duration,
    /// When the wait for the next bytes ends. It outlives a call that was dropped.
    idle_until: Option<Instant>,
}

impl EventStream {
    pub(crate) fn new(response: Response, idle: Duration) -> Self {
        Self {
            response,
            frames: Frames::default(),
            idle,
            idle_until: None,
        }
    }

    /// The next event, or `None` when the engine closed the stream. Nothing is lost when the future is dropped.
    pub(crate) async fn next(&mut self) -> Result<Option<Event>, ControlError> {
        loop {
            if let Some(frame) = self.frames.next()? {
                return read(&frame).map(Some);
            }
            let idle = self.idle;
            let until = *self.idle_until.get_or_insert_with(|| Instant::now() + idle);
            let received = timeout_at(until, self.response.chunk()).await;
            self.idle_until = None;
            let chunk = received
                .map_err(|_| {
                    ControlError::new(ErrorCode::Timeout, OPERATION, "Usage engine event stream became idle.")
                })?
                .map_err(|_| ControlError::known(ErrorCode::TransportFailed, OPERATION))?;
            match chunk {
                Some(bytes) => self.frames.push(&bytes)?,
                None => return self.frames.end().map(|()| None),
            }
        }
    }
}

fn not_text() -> ControlError {
    ControlError::invalid(OPERATION, "Usage engine event stream is not valid UTF-8.")
}

fn read(frame: &Frame) -> Result<Event, ControlError> {
    if frame.event != EVENT_NAME || frame.id.is_empty() {
        return Err(ControlError::invalid(
            OPERATION,
            "Usage engine event frame metadata is invalid.",
        ));
    }
    let value = json_input::from_str(&frame.data)
        .map_err(|_| ControlError::invalid(OPERATION, "Usage engine event data is not valid JSON."))?;
    let mut event = document::<Event>(&value, OPERATION, "Usage engine event payload is invalid.")?;
    if event.event_id.as_str() != frame.id {
        return Err(ControlError::invalid(
            OPERATION,
            "Usage engine SSE and payload event IDs differ.",
        ));
    }
    if let Payload::CommandCompleted(completion) = &mut event.payload
        && let Err(error) = &mut completion.outcome
    {
        *error = ErrorPayload::from(error.code);
    }
    Ok(event)
}

#[derive(Debug, Default)]
struct Frame {
    data: String,
    event: String,
    id: String,
}

/// The bytes of a stream, cut into frames.
#[derive(Debug, Default)]
struct Frames {
    has_begun: bool,
    /// The first bytes of a character whose last ones are still to come.
    cut: Vec<u8>,
    /// What came after the last whole line.
    rest: String,
    data: Vec<String>,
    event: String,
    id: String,
}

impl Frames {
    /// Refuses bytes that are no text as soon as they come, with every line that came together with them.
    fn push(&mut self, bytes: &[u8]) -> Result<(), ControlError> {
        self.cut.extend_from_slice(bytes);
        let whole = match std::str::from_utf8(&self.cut) {
            Ok(text) => text.len(),
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            Err(_) => return Err(not_text()),
        };
        let cut = self.cut.split_off(whole);
        let text = String::from_utf8(std::mem::replace(&mut self.cut, cut)).map_err(|_| not_text())?;
        let is_first = !self.has_begun;
        self.has_begun |= !text.is_empty();
        self.rest.push_str(match text.strip_prefix(BYTE_ORDER_MARK) {
            Some(rest) if is_first => rest,
            _ => &text,
        });
        Ok(())
    }

    fn next(&mut self) -> Result<Option<Frame>, ControlError> {
        let mut read = 0;
        let mut frame = None;
        while frame.is_none() {
            let unread = self.rest.get(read..).unwrap_or_default();
            let line = unread.split_inclusive('\n').next().unwrap_or_default().to_owned();
            if line.len() > STATUS_EVENT * 2 {
                return Err(ControlError::new(
                    ErrorCode::ResponseTooLarge,
                    OPERATION,
                    "Usage engine event stream line exceeds its byte limit.",
                ));
            }
            let Some(whole) = line.strip_suffix('\n') else {
                break;
            };
            read += line.len();
            frame = self.take(whole.strip_suffix('\r').unwrap_or(whole))?;
        }
        self.rest.drain(..read);
        Ok(frame)
    }

    /// What is left when the stream ends is no event. It still has to be the beginning of one.
    fn end(&self) -> Result<(), ControlError> {
        if self.cut.is_empty() { Ok(()) } else { Err(not_text()) }
    }

    /// Takes one line, and gives the frame that an empty one ends.
    fn take(&mut self, line: &str) -> Result<Option<Frame>, ControlError> {
        if line.is_empty() {
            let has_data = !self.data.is_empty();
            let frame = Frame {
                data: std::mem::take(&mut self.data).join("\n"),
                event: std::mem::take(&mut self.event),
                id: std::mem::take(&mut self.id),
            };
            return Ok(has_data.then_some(frame));
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            // A comment, which is what a heartbeat is.
            "" => return Ok(None),
            "data" => self.data.push(value.to_owned()),
            "event" => value.clone_into(&mut self.event),
            "id" => value.clone_into(&mut self.id),
            _ => {
                return Err(ControlError::invalid(
                    OPERATION,
                    "Usage engine event stream contains an unknown field.",
                ));
            }
        }
        // As they would stand one below the other.
        let data = self
            .data
            .iter()
            .map(|line| line.len() + 1)
            .sum::<usize>()
            .saturating_sub(1);
        let size = self.event.len() + 1 + self.id.len() + 1 + data;
        if size > STATUS_EVENT {
            return Err(ControlError::new(
                ErrorCode::ResponseTooLarge,
                OPERATION,
                "Usage engine event frame exceeds its byte limit.",
            ));
        }
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRAME: &str = "id: 1\nevent: é\ndata: a\ndata: b\n\n";

    fn data(frames: &mut Frames) -> Option<String> {
        frames.next().unwrap().map(|frame| frame.data)
    }

    #[test]
    fn a_stream_may_be_cut_anywhere_and_begin_with_a_mark() {
        let text = format!("\u{feff}{FRAME}: \u{feff}\r\ndata: \u{feff}\r\n\r\n");
        for size in 1..=text.len() {
            let mut frames = Frames::default();
            let mut read = Vec::new();
            for part in text.as_bytes().chunks(size) {
                frames.push(part).unwrap();
                while let Some(data) = data(&mut frames) {
                    read.push(data);
                }
            }
            assert_eq!(read, ["a\nb", "\u{feff}"], "{size}");
            frames.end().unwrap();
        }
    }

    #[test]
    fn bytes_that_are_no_text_are_refused_before_what_came_with_them() {
        let mut frames = Frames::default();
        assert!(frames.push(&[FRAME.as_bytes(), &[0xff]].concat()).is_err());
        let mut frames = Frames::default();
        frames.push(&[FRAME.as_bytes(), &[0xc3]].concat()).unwrap();
        assert_eq!(data(&mut frames).unwrap(), "a\nb");
        assert!(frames.end().is_err());
        assert!(frames.push(b"(").is_err());
    }

    /// The sizes at which the TypeScript client refuses, which counts the separators too.
    #[test]
    fn a_limit_counts_what_javascript_counts() {
        let is_read = |text: &str| {
            let mut frames = Frames::default();
            frames.push(text.as_bytes()).unwrap();
            frames.next().is_ok()
        };
        for (before, after, room) in [
            ("event: ", "\n", STATUS_EVENT - 2),
            ("data: ", "\n", STATUS_EVENT - 2),
            ("data: a\ndata: ", "\n", STATUS_EVENT - 4),
            (":", "\n", STATUS_EVENT * 2 - 2),
            (":", "", STATUS_EVENT * 2 - 1),
        ] {
            let text = |size: usize| format!("{before}{}{after}", "x".repeat(size));
            assert!(is_read(&text(room)), "{before}");
            assert!(!is_read(&text(room + 1)), "{before}");
        }
    }
}
