//! What a machine is able to run a review or a delegated task with: the clients that are installed, and the accounts they
//! are signed in to.
//!
//! An observation never holds what a client wrote about a person. An account is known by a digest, and how the sign-in was
//! found out is told in words of this program.

use serde_json::Value;

use crate::instant::Instant;
use crate::quota::payload::{identifier, text};
use crate::text::{is_blank, is_longer};

/// The most of a version, of an evidence and of the id of a machine, in UTF-16 units like the two below.
pub const MAX_TEXT: usize = 256;
pub const MAX_AUTH_METHOD: usize = 64;
const MAX_PATH: usize = 4096;
const FINGERPRINT_DIGITS: usize = 16;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum ExecutorHarness {
    ClaudeCode,
    Codex,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AuthState {
    LoggedIn,
    LoggedOut,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ObservationOutcome {
    /// The client answered. That nobody is signed in is an answer.
    Observed,
    /// It is not installed, or cannot be started.
    Unavailable,
    Timeout,
    /// It answered something else than what it was asked, or it failed.
    Invalid,
}

/// One client of one machine at one time.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecutorObservation {
    /// A digest of the account. `None` when the client does not say which one it is signed in to.
    pub account_fingerprint: Option<String>,
    /// How the sign-in was found out.
    pub auth_evidence: String,
    /// How the person signed in, in a word of the client.
    pub auth_method: Option<String>,
    pub auth_state: AuthState,
    pub binary_path: Option<String>,
    pub harness: ExecutorHarness,
    pub machine_id: String,
    pub observed_at: Instant,
    pub outcome: ObservationOutcome,
    pub version: Option<String>,
}

impl ExecutorHarness {
    /// In the order in which they are observed.
    pub const ALL: [Self; 2] = [Self::ClaudeCode, Self::Codex];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude-code",
            Self::Codex => "codex",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|harness| harness.as_str() == text)
    }
}

impl AuthState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LoggedIn => "logged-in",
            Self::LoggedOut => "logged-out",
            Self::Unknown => "unknown",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        [Self::LoggedIn, Self::LoggedOut, Self::Unknown]
            .into_iter()
            .find(|state| state.as_str() == text)
    }
}

impl ObservationOutcome {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Observed => "observed",
            Self::Unavailable => "unavailable",
            Self::Timeout => "timeout",
            Self::Invalid => "invalid",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        [Self::Observed, Self::Unavailable, Self::Timeout, Self::Invalid]
            .into_iter()
            .find(|outcome| outcome.as_str() == text)
    }
}

impl ExecutorObservation {
    /// Whether every text is one that a person can be shown, within its bounds. No other observation is stored.
    pub fn is_sound(&self) -> bool {
        let is_none_or_text =
            |text: &Option<String>, maximum: usize| text.as_ref().is_none_or(|text| is_printable(text, maximum));
        is_printable(&self.machine_id, MAX_TEXT)
            && is_printable(&self.auth_evidence, MAX_TEXT)
            && is_none_or_text(&self.auth_method, MAX_AUTH_METHOD)
            && is_none_or_text(&self.binary_path, MAX_PATH)
            && is_none_or_text(&self.version, MAX_TEXT)
            && self.account_fingerprint.as_deref().is_none_or(is_fingerprint)
    }
}

/// Text that is not blank and holds no control character.
fn is_printable(text: &str, maximum: usize) -> bool {
    !text.chars().all(is_blank) && !is_longer(text, maximum) && !text.chars().any(char::is_control)
}

pub fn is_fingerprint(text: &str) -> bool {
    text.len() == FINGERPRINT_DIGITS && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The text that names the account of Claude Code: the answer of `claude auth status`. It is personal, so only a digest of
/// it may leave the process. `None` when the answer names neither an organization nor an address.
pub fn claude_account_identity(status: &Value) -> Option<String> {
    let organization = text(status.get("orgId")).and_then(identifier);
    let email = text(status.get("email")).and_then(identifier);
    if organization.is_none() && email.is_none() {
        return None;
    }
    let organization = organization.unwrap_or_default();
    let email = email.unwrap_or_default().to_lowercase();
    Some(format!(
        "ai-usage executor account v1\norg={organization}\nemail={email}"
    ))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn observation() -> ExecutorObservation {
        ExecutorObservation {
            account_fingerprint: Some("0123456789abcdef".to_owned()),
            auth_evidence: "codex login status exit 0".to_owned(),
            auth_method: Some("chatgpt".to_owned()),
            auth_state: AuthState::LoggedIn,
            binary_path: Some("/programs/codex".to_owned()),
            harness: ExecutorHarness::Codex,
            machine_id: "machine-one".to_owned(),
            observed_at: Instant::from_ms(0).unwrap(),
            outcome: ObservationOutcome::Observed,
            version: Some("codex-cli 0.164.0".to_owned()),
        }
    }

    #[test]
    fn an_observation_holds_texts_that_can_be_shown() {
        type Change = fn(&mut ExecutorObservation);
        let changes: [(Change, bool); 17] = [
            (|_| {}, true),
            (|seen| seen.account_fingerprint = None, true),
            (
                |seen| seen.account_fingerprint = Some("0123456789abcde".to_owned()),
                false,
            ),
            (
                |seen| seen.account_fingerprint = Some("0123456789abcdeF".to_owned()),
                false,
            ),
            (|seen| seen.auth_evidence = "\u{feff} ".to_owned(), false),
            (|seen| seen.auth_evidence = "é".repeat(256), true),
            (|seen| seen.auth_evidence = "é".repeat(257), false),
            (|seen| seen.auth_method = None, true),
            (|seen| seen.auth_method = Some("m".repeat(64)), true),
            (|seen| seen.auth_method = Some("m".repeat(65)), false),
            (|seen| seen.binary_path = Some(format!("/{}", "p".repeat(4095))), true),
            (|seen| seen.binary_path = Some(format!("/{}", "p".repeat(4096))), false),
            (|seen| seen.machine_id = String::new(), false),
            (|seen| seen.machine_id = "m".repeat(257), false),
            (|seen| seen.version = None, true),
            (|seen| seen.version = Some("1.0\t(build)".to_owned()), false),
            (|seen| seen.version = Some("1.0\u{9f}".to_owned()), false),
        ];
        for (change, is_sound) in changes {
            let mut seen = observation();
            change(&mut seen);
            assert_eq!(seen.is_sound(), is_sound, "{seen:?}");
        }
    }

    #[test]
    fn every_word_is_read_as_it_is_written() {
        for harness in ExecutorHarness::ALL {
            assert_eq!(ExecutorHarness::parse(harness.as_str()), Some(harness));
        }
        for state in [AuthState::LoggedIn, AuthState::LoggedOut, AuthState::Unknown] {
            assert_eq!(AuthState::parse(state.as_str()), Some(state));
        }
        for outcome in [
            ObservationOutcome::Observed,
            ObservationOutcome::Unavailable,
            ObservationOutcome::Timeout,
            ObservationOutcome::Invalid,
        ] {
            assert_eq!(ObservationOutcome::parse(outcome.as_str()), Some(outcome));
        }
        assert_eq!(ExecutorHarness::parse("claude"), None);
        assert_eq!(AuthState::parse(""), None);
        assert_eq!(ObservationOutcome::parse("failed"), None);
    }

    #[test]
    fn an_account_of_claude_code_is_named_by_what_its_client_says_of_it() {
        let named = |organization: &str, email: &str| {
            Some(format!(
                "ai-usage executor account v1\norg={organization}\nemail={email}"
            ))
        };
        let longest = "o".repeat(512);
        for (status, identity) in [
            (
                json!({ "orgId": " Org-1 ", "email": "Person@Example.Test\n" }),
                named("Org-1", "person@example.test"),
            ),
            (json!({ "orgId": "org-1" }), named("org-1", "")),
            (
                json!({ "orgId": 1, "email": "p@example.test" }),
                named("", "p@example.test"),
            ),
            (json!({ "orgId": longest }), named(&longest, "")),
            (json!({ "orgId": format!("{longest}o"), "email": " " }), None),
            (json!([]), None),
        ] {
            assert_eq!(claude_account_identity(&status), identity);
        }
    }
}
