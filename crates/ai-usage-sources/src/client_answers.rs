//! What the command-line clients of GitHub and of Jira have in common: how a call fails, and the numbers and dates of
//! their answers.
//!
//! The dates are ISO 8601 texts. The TypeScript readers also take numbers, lists and other spellings for a date, which
//! no client prints, and which are none here.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::pull_request::LARGEST_INTEGER;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::unseen::Unseen;
use ai_usage_domain::usage_row::exact_count;
use ai_usage_platform::process::ProcessError;
use ai_usage_platform::time_zone;
use serde_json::Value;

/// Why a look showed nothing.
#[derive(Clone)]
pub(crate) struct Failure {
    pub(crate) unseen: Unseen,
    pub(crate) message: String,
    /// Whether the next ones would meet it too.
    pub(crate) is_for_all: bool,
}

impl Failure {
    pub(crate) fn of_one(unseen: Unseen, message: impl Into<String>) -> Self {
        Self {
            unseen,
            message: message.into(),
            is_for_all: false,
        }
    }

    pub(crate) fn of_all(unseen: Unseen, message: impl Into<String>) -> Self {
        Self {
            is_for_all: true,
            ..Self::of_one(unseen, message)
        }
    }

    /// Of one that nobody asked about, since this had happened.
    pub(crate) fn passed_on(&self) -> Self {
        Self {
            message: format!("not attempted: {}", self.message),
            ..self.clone()
        }
    }
}

/// Why a search found nothing.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SearchFailure {
    pub outcome: SearchOutcome,
    pub message: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SearchOutcome {
    Invalid,
    Network,
    NotFound,
    Timeout,
    Unauthenticated,
    /// The client is not there.
    Unavailable,
}

impl SearchOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Network => "network",
            Self::NotFound => "not-found",
            Self::Timeout => "timeout",
            Self::Unauthenticated => "unauthenticated",
            Self::Unavailable => "unavailable",
        }
    }
}

impl SearchFailure {
    /// Of a search whose client did not end by itself.
    pub(crate) fn of_call(client: &str, error: ProcessError) -> Self {
        let (outcome, trouble) = match error {
            ProcessError::Unavailable | ProcessError::Refused => (SearchOutcome::Unavailable, "unavailable"),
            ProcessError::TimedOut => (SearchOutcome::Timeout, "timed-out"),
            ProcessError::OutputLimit => (SearchOutcome::Invalid, "output-limit"),
            ProcessError::Signalled
            | ProcessError::OutputHeld
            | ProcessError::Undecodable
            | ProcessError::Closed
            | ProcessError::Cancelled => (SearchOutcome::Invalid, "failed"),
        };
        Self {
            outcome,
            message: format!("{client} discovery {trouble}"),
        }
    }

    /// Of a search that its client ended with a failure, with the outcome that the status in its answer stands for.
    pub(crate) fn of_status(client: &str, outcome: SearchOutcome, exit_code: i32) -> Self {
        Self {
            outcome,
            message: format!("{client} discovery {} (exit {exit_code})", outcome.as_str()),
        }
    }
}

/// `None` for a date that is none, and nothing for one that is not there.
#[expect(
    clippy::option_option,
    reason = "a date that is missing is another thing than one that is wrong"
)]
pub(crate) fn maybe_instant(value: Option<&Value>) -> Option<Option<Instant>> {
    match value {
        None => Some(None),
        Some(Value::String(text)) if text.is_empty() => Some(None),
        Some(value) => instant_of(value).map(Some),
    }
}

/// The date in a text. A time without a zone is in the one of the machine.
pub(crate) fn instant_of(value: &Value) -> Option<Instant> {
    instant_ms_in(value.as_str()?, &time_zone::of_host()).and_then(Instant::from_ms)
}

/// A number that JavaScript tells from the next one, however it is written.
pub(crate) fn whole_number(value: &Value) -> Option<u64> {
    value
        .as_number()
        .and_then(exact_count)
        .filter(|number| *number <= LARGEST_INTEGER)
}
