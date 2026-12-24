//! Why a document of the protocol is refused, and what a command or a request may fail with.

use std::borrow::Cow;

use serde::Serialize;

use crate::reading::{Fault, Field, Read, text, word};
use crate::vocabulary::vocabulary;
use crate::{bounds, javascript};

/// A document that is not one of this protocol. The message says what is wrong and where, never what was there.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("{message}")]
pub struct ContractError {
    reason: Refusal,
    message: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refusal {
    InvalidContract,
    /// The document says it is of another version, whatever else is wrong with it.
    ProtocolMismatch,
}

const LARGEST_MESSAGE_UNITS: usize = 512;

impl ContractError {
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self {
            reason: Refusal::InvalidContract,
            message: message.into(),
        }
    }

    pub(crate) fn another_version() -> Self {
        Self {
            reason: Refusal::ProtocolMismatch,
            message: "Usage engine protocol version mismatch.".to_owned(),
        }
    }

    /// What is wrong in the document `subject` names.
    pub(crate) fn within(subject: &str, fault: &Fault) -> Self {
        let message = format!("{subject}: {fault}");
        Self::invalid(javascript::cut(&message, LARGEST_MESSAGE_UNITS))
    }

    pub fn reason(&self) -> Refusal {
        self.reason
    }
}

vocabulary! {
    /// What went wrong, for a program. [`ErrorCode::message`] says it to people.
    pub enum ErrorCode {
        Aborted = "aborted",
        AuthenticationFailed = "authentication-failed",
        CommandFailed = "command-failed",
        CommandRejected = "command-rejected",
        EngineBusy = "engine-busy",
        EngineUnavailable = "engine-unavailable",
        InvalidResponse = "invalid-response",
        MergeInvalidInput = "merge-invalid-input",
        MergeInvalidJson = "merge-invalid-json",
        MergeSelfMerge = "merge-self-merge",
        MergeStoreFailed = "merge-store-failed",
        PreviewStale = "preview-stale",
        ProjectGroupsStale = "project-groups-stale",
        ProtocolMismatch = "protocol-mismatch",
        RequestTooLarge = "request-too-large",
        ResponseTooLarge = "response-too-large",
        Timeout = "timeout",
        TransportFailed = "transport-failed",
    }
}

/// What a client was asking for when it failed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Operation {
    Command,
    Events,
    Status,
}

/// What a client may do after a failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Retry {
    Never,
    /// Open the stream of events again.
    Reconnect,
    /// Ask again: the request changes nothing.
    SafeRequest,
    /// Send the command again under the same identifier. An engine that still knows the identifier does not run the
    /// command twice. It remembers the last commands only, and an engine that was started again remembers none.
    SameCommandId,
}

impl ErrorCode {
    /// The one message of this code. What the engine wrote may name a path, so a client shows this instead.
    pub const fn message(self) -> &'static str {
        match self {
            Self::Aborted => "Usage engine request was aborted.",
            Self::AuthenticationFailed => "Usage engine authentication failed.",
            Self::CommandFailed => "Usage engine command failed.",
            Self::CommandRejected => "Usage engine command was rejected.",
            Self::EngineBusy => "Usage engine is busy.",
            Self::EngineUnavailable => "Usage engine is unavailable.",
            Self::InvalidResponse => "Usage engine returned an invalid response.",
            Self::MergeInvalidInput => "The merge file is invalid.",
            Self::MergeInvalidJson => "The merge file does not contain valid JSON.",
            Self::MergeSelfMerge => "The merge file belongs to this machine.",
            Self::MergeStoreFailed => "The usage store could not apply the merge file.",
            Self::PreviewStale => "The merge file changed after it was previewed.",
            Self::ProjectGroupsStale => "The project groups changed after they were read.",
            Self::ProtocolMismatch => "Usage engine protocol version mismatch.",
            Self::RequestTooLarge => "Usage engine request exceeds its byte limit.",
            Self::ResponseTooLarge => "Usage engine response exceeds its byte limit.",
            Self::Timeout => "Usage engine request timed out.",
            Self::TransportFailed => "Usage engine transport failed.",
        }
    }

    pub const fn retry(self, operation: Operation) -> Retry {
        match self {
            Self::EngineBusy | Self::EngineUnavailable | Self::Timeout | Self::TransportFailed => match operation {
                Operation::Command => Retry::SameCommandId,
                Operation::Events => Retry::Reconnect,
                Operation::Status => Retry::SafeRequest,
            },
            Self::Aborted
            | Self::AuthenticationFailed
            | Self::CommandFailed
            | Self::CommandRejected
            | Self::InvalidResponse
            | Self::MergeInvalidInput
            | Self::MergeInvalidJson
            | Self::MergeSelfMerge
            | Self::MergeStoreFailed
            | Self::PreviewStale
            | Self::ProjectGroupsStale
            | Self::ProtocolMismatch
            | Self::RequestTooLarge
            | Self::ResponseTooLarge => Retry::Never,
        }
    }
}

/// Why a client did not get what it asked for. It holds nothing of what a connection, a file or the engine said.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("{message}")]
pub struct ControlError {
    code: ErrorCode,
    operation: Operation,
    message: Cow<'static, str>,
}

impl ControlError {
    pub(crate) fn new(code: ErrorCode, operation: Operation, message: impl Into<Cow<'static, str>>) -> Self {
        Self {
            code,
            operation,
            message: message.into(),
        }
    }

    /// With the message of the code.
    pub(crate) fn known(code: ErrorCode, operation: Operation) -> Self {
        Self::new(code, operation, code.message())
    }

    pub(crate) fn invalid(operation: Operation, message: &'static str) -> Self {
        Self::new(ErrorCode::InvalidResponse, operation, message)
    }

    pub fn code(&self) -> ErrorCode {
        self.code
    }

    pub fn operation(&self) -> Operation {
        self.operation
    }

    pub fn retry(&self) -> Retry {
        self.code.retry(self.operation)
    }
}

/// A failure as the engine tells it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ErrorPayload {
    pub code: ErrorCode,
    pub message: String,
}

impl ErrorPayload {
    pub(crate) fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["code", "message"])?;
        Ok(Self {
            code: members.required("code", word)?,
            message: members.required("message", text(bounds::MESSAGE))?,
        })
    }

    /// The same failure with the message of its code.
    pub(crate) fn with_known_message(self) -> Self {
        Self::from(self.code)
    }
}

impl From<ErrorCode> for ErrorPayload {
    fn from(code: ErrorCode) -> Self {
        Self {
            code,
            message: code.message().to_owned(),
        }
    }
}
