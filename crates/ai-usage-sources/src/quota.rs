//! Live quota readings: each one asks the client that the person installed and signed in to, and none of them reads a
//! credential, sends a message to a model or calls a provider by itself.
//!
//! A reading starts its client, asks and ends it. Whatever the outcome, nothing of the client is left when it returns.
//! It stores nothing: what to do with an observation, or with a failure, is up to the engine.

pub(crate) mod claude;
mod codex;
mod opencode;

use std::borrow::Cow;
use std::path::PathBuf;

use ai_usage_domain::quota::observation::QuotaObservation;
use ai_usage_domain::quota::reading::{Provider, Reading};
use ai_usage_platform::process::environment::Environment;
use sha2::{Digest as _, Sha256};
use tokio_util::sync::CancellationToken;

use crate::codex_app_server;

/// The clients that can be asked for their quota.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LiveQuota {
    Codex,
    Claude,
    OpenCode,
}

/// Where the clients run.
#[derive(Clone, Debug)]
pub struct QuotaHost {
    /// The environment of the engine. Each client gets the part of it that it needs.
    pub environment: Environment,
    /// An empty directory that only the engine's user can open, so that a client finds no project, settings or plugin
    /// where it starts.
    pub empty_directory: PathBuf,
}

/// What a client answered.
#[derive(Clone, Debug, PartialEq)]
pub struct QuotaReading {
    pub observation: QuotaObservation,
    /// For the log. Only Claude Code says it.
    pub client_version: Option<String>,
}

/// Why a client gave no reading. The message is for the log, and holds nothing that the client wrote.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
#[error("{message}")]
pub struct QuotaError {
    pub reason: QuotaErrorReason,
    pub message: Cow<'static, str>,
    /// The code Claude Code gives when it refuses to start, if this build knows it.
    pub startup_refusal: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QuotaErrorReason {
    /// The reading was cancelled, whatever the client answered.
    Aborted,
    /// Nobody is signed in, or somebody else than the one asked for.
    AuthRequired,
    /// The client answered, and reported no limit at all.
    EmptyLimits,
    /// The client answered something else than limits.
    MalformedResult,
    /// The client failed, ended, refused, wrote too much or something that is no answer.
    Protocol,
    /// The client refused to start, and said why.
    StartupFailure,
    Timeout,
    /// No such client is installed, or one that cannot be asked.
    Unsupported,
}

impl LiveQuota {
    pub const ALL: [Self; 3] = [Self::Codex, Self::Claude, Self::OpenCode];

    pub const fn provider(self) -> Provider {
        match self {
            Self::Codex => ai_usage_domain::quota::codex::PROVIDER,
            Self::Claude => ai_usage_domain::quota::claude::PROVIDER,
            Self::OpenCode => ai_usage_domain::quota::opencode::PROVIDER,
        }
    }

    /// The executable that [`Self::read`] would start. `None` when the client is not installed.
    pub fn find_client(self, environment: &Environment) -> Option<PathBuf> {
        match self {
            Self::Codex => codex_app_server::find_executable(environment),
            Self::Claude => claude::find_executable(environment),
            Self::OpenCode => opencode::find_executable(environment),
        }
    }

    /// Asks the client.
    ///
    /// The account of `reading` is the one asked for. Codex refuses to answer for another one, and OpenCode always says
    /// itself which one it read. Claude Code does not say it, so its observation keeps the one given.
    pub async fn read(
        self,
        host: &QuotaHost,
        reading: Reading,
        cancellation: &CancellationToken,
    ) -> Result<QuotaReading, QuotaError> {
        if cancellation.is_cancelled() {
            return Err(QuotaError::aborted());
        }
        let read = match self {
            Self::Codex => codex::read(host, reading, cancellation).await,
            Self::Claude => claude::read(host, reading, cancellation).await,
            Self::OpenCode => opencode::read(host, reading, cancellation).await,
        };
        // The cancellation may have come with the answer, or while the client was ending.
        if cancellation.is_cancelled() {
            return Err(QuotaError::aborted());
        }
        read
    }
}

impl QuotaErrorReason {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Aborted => "aborted",
            Self::AuthRequired => "auth-required",
            Self::EmptyLimits => "empty-limits",
            Self::MalformedResult => "malformed-result",
            Self::Protocol => "protocol",
            Self::StartupFailure => "startup-failure",
            Self::Timeout => "timeout",
            Self::Unsupported => "unsupported",
        }
    }

    /// What the operator is told, in the terms of what they can do about it.
    pub fn warning(self, provider: &Provider) -> String {
        let label = provider.label;
        match self {
            Self::AuthRequired => format!("{label} authentication is required to refresh quota history."),
            Self::Unsupported => {
                format!("The {label} CLI is unavailable, so stored quota history may be stale.")
            }
            Self::Aborted
            | Self::EmptyLimits
            | Self::MalformedResult
            | Self::Protocol
            | Self::StartupFailure
            | Self::Timeout => {
                format!("{label} quota refresh failed; the last successful history remains available.")
            }
        }
    }
}

impl QuotaError {
    fn new(reason: QuotaErrorReason, message: impl Into<Cow<'static, str>>) -> Self {
        Self {
            reason,
            message: message.into(),
            startup_refusal: None,
        }
    }

    fn aborted() -> Self {
        Self::new(QuotaErrorReason::Aborted, "The quota reading was cancelled.")
    }
}

/// The digest that stands for an account. It is short, because it only has to tell the accounts of one person apart.
pub(crate) fn account_scope(identity: &str) -> String {
    let mut digest = hex::encode(Sha256::digest(identity));
    digest.truncate(16);
    digest
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::quota::{codex, opencode};
    use serde_json::{Value, json};

    use super::*;

    /// `tests/golden/make-accounts.js` writes the expected digests.
    #[test]
    fn an_account_has_the_digest_of_the_reference() {
        let golden: Value = serde_json::from_str(include_str!("../tests/golden/accounts.json")).unwrap();
        let scope = |identity: Option<String>| json!(identity.map(|identity| account_scope(&identity)));
        for account in golden["codex"].as_array().unwrap() {
            let answers = (json!({ "type": "chatgpt", "email": account["email"] }), account);
            assert_eq!(
                scope(codex::account_identity(&answers.0, answers.1)),
                account["scope"],
                "{account}"
            );
        }
        for workspace in golden["opencode"].as_array().unwrap() {
            assert_eq!(
                scope(opencode::account_identity(&workspace["data"])),
                workspace["scope"],
                "{workspace}"
            );
        }
        let key = json!({ "type": "apiKey", "email": "person@example.test" });
        assert_eq!(
            codex::account_identity(&key, &json!({ "accountId": "account-one" })),
            None
        );
    }

    /// The engine finds the readings of before under the same keys.
    #[test]
    fn a_source_keeps_the_keys_of_the_reference() {
        let keys = LiveQuota::ALL.map(|source| {
            let Provider { key, label, source_key } = source.provider();
            (key, label, source_key)
        });
        assert_eq!(
            keys,
            [
                ("codex", "Codex", "codex-app-server"),
                ("claude", "Claude", "claude-agent-sdk"),
                ("opencode", "OpenCode", "opencode-usage-limits"),
            ]
        );
    }

    #[test]
    fn a_warning_says_what_can_be_done() {
        let provider = LiveQuota::Codex.provider();
        for (reason, expected) in [
            (
                QuotaErrorReason::AuthRequired,
                "Codex authentication is required to refresh quota history.",
            ),
            (
                QuotaErrorReason::Unsupported,
                "The Codex CLI is unavailable, so stored quota history may be stale.",
            ),
            (
                QuotaErrorReason::Timeout,
                "Codex quota refresh failed; the last successful history remains available.",
            ),
        ] {
            assert_eq!(reason.warning(&provider), expected);
        }
    }
}
