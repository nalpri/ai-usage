//! One connection to the events of an engine, as server-sent events.

use std::time::Duration;

use ai_usage_domain::json_input;
use reqwest::Response;
use tokio::time::{Instant, timeout_at};

use crate::bounds::STATUS_EVENT;
use crate::client::document;
use crate::error::{ControlError, ErrorCode, ErrorPayload, Operation};
use crate::event::{Event, Payload};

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
                Some(bytes) => self.frames.push(&bytes),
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
    /// What came after the last whole line.
    rest: Vec<u8>,
    data: Vec<String>,
    event: String,
    id: String,
}

impl Frames {
    fn push(&mut self, bytes: &[u8]) {
        self.rest.extend_from_slice(bytes);
    }

    fn next(&mut self) -> Result<Option<Frame>, ControlError> {
        let mut read = 0;
        let mut frame = None;
        while frame.is_none() {
            let unread = self.rest.get(read..).unwrap_or_default();
            let Some(length) = unread.iter().position(|byte| *byte == b'\n') else {
                break;
            };
            let line = unread.get(..length).unwrap_or_default().to_vec();
            read += length + 1;
            let line = String::from_utf8(line).map_err(|_| not_text())?;
            frame = self.take(line.strip_suffix('\r').unwrap_or(&line))?;
        }
        self.rest.drain(..read);
        if frame.is_none() && self.rest.len() > STATUS_EVENT * 2 {
            return Err(ControlError::new(
                ErrorCode::ResponseTooLarge,
                OPERATION,
                "Usage engine event stream line exceeds its byte limit.",
            ));
        }
        Ok(frame)
    }

    /// What is left when the stream ends is no event. It still has to be the beginning of one.
    fn end(&self) -> Result<(), ControlError> {
        match std::str::from_utf8(&self.rest) {
            Ok(_) => Ok(()),
            Err(_) => Err(not_text()),
        }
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
        let size = self.data.iter().map(|line| line.len() + 1).sum::<usize>() + self.event.len() + self.id.len() + 1;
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
