//! Owned read-only reviews. Admission and the route are the caller's decisions. Only the patch goes
//! to the client. A lost turn cannot be safely retried, even when the local process has been reaped.

mod capacity;
mod checkout;
mod claude;
mod codex;
mod common;
mod git;
mod scan;
mod scope;

#[cfg(test)]
mod tests;

pub use checkout::{
    Base, Checkout, CheckoutFacts, Fact, FrozenRevision, Revision, checkout_facts, freeze, resolve_checkout,
};
pub use git::ScopeError;
pub use scan::{ProcessScan, find_processes};
pub use scope::{File, PatchLimits, Prepared, Scope, prepare_scope};

use ai_usage_domain::text::{cut, is_longer, trimmed};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy)]
pub struct Limits {
    pub timeout: Duration,
    pub heartbeat: Duration,
    pub output_bytes: usize,
    pub turns: u32,
    pub request: Duration,
    pub stop_grace: Duration,
    pub patch: PatchLimits,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(600),
            heartbeat: Duration::from_secs(15),
            output_bytes: 2 * 1024 * 1024,
            turns: 8,
            request: Duration::from_secs(15),
            stop_grace: Duration::from_secs(5),
            patch: PatchLimits::default(),
        }
    }
}

/// The checkout has already been admitted. A frozen revision bypasses HEAD entirely.
pub struct Spec {
    pub checkout: PathBuf,
    pub launch_session_id: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub session_title: Option<String>,
    pub revision: Option<FrozenRevision>,
    pub limits: Limits,
}

pub enum Harness<'a> {
    Claude {
        managed_settings_paths: Option<&'a [PathBuf]>,
    },
    Codex {
        account_fingerprint: &'a str,
        clock: &'a Clock,
    },
}

pub enum Event {
    Init(String),
    Turn(String),
    Heartbeat,
}

/// Return false when the engine cannot record the event. Codex requires a durable init before turn/start.
pub trait Events: Send + Sync + 'static {
    fn record(&self, event: Event) -> impl Future<Output = bool> + Send;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum LaunchError {
    #[error("the executable must be an absolute path or a name on PATH")]
    ExecutableInvalid,
    #[error("the executable is unavailable")]
    ExecutableMissing,
    #[error("the installed client could not be qualified for a read-only review")]
    CliUnqualified,
    #[error("the review scope is unavailable: {0}")]
    ScopeUnavailable(#[from] ScopeError),
    #[error("the review could not be started")]
    SpawnFailed,
    #[error("the Codex ChatGPT account differs from the qualified route")]
    IdentityChanged,
    #[error("Codex included capacity without credits could not be established")]
    CapacityUnavailable,
    #[error("the checkout carries .codex/config.toml")]
    ProjectConfigPresent,
    #[error("launch was cancelled before generation")]
    Cancelled,
    #[error("the process supervisor stopped unexpectedly")]
    SupervisorLost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Failed,
    Finished,
    Lost,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ResultKind {
    Error,
    Review,
    Timeout,
}

/// Never format a review or an outcome as a diagnostic: they contain private text.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub kind: Kind,
    pub duration_ms: u64,
    pub exit_code: Option<i32>,
    pub failure_reason: Option<String>,
    pub native_session_id: Option<String>,
    pub num_turns: Option<u64>,
    pub result_excerpt: Option<String>,
    pub result_kind: ResultKind,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub codex: Option<Turn>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub native_turn_id: Option<String>,
    pub stop_confirmed: bool,
}

pub struct Launch {
    pub pid: u32,
    pub args: Vec<String>,
    pub guarantee: Value,
    pub scope: Scope,
    pub prompt: String,
    stop: CancellationToken,
    task: JoinHandle<Outcome>,
}

impl Launch {
    pub fn terminate(&self) {
        self.stop.cancel();
    }
    pub async fn outcome(mut self) -> Result<Outcome, LaunchError> {
        (&mut self.task).await.map_err(|_| LaunchError::SupervisorLost)
    }
}
impl Drop for Launch {
    fn drop(&mut self) {
        // Dropping a join handle alone detaches the task and leaves its client running.
        self.task.abort();
    }
}

pub async fn launch(
    spec: &Spec,
    harness: Harness<'_>,
    environment: &Environment,
    events: impl Events,
    cancellation: &CancellationToken,
) -> Result<Launch, LaunchError> {
    if spec.limits.heartbeat.is_zero() || spec.limits.turns == 0 {
        return Err(LaunchError::CliUnqualified);
    }
    let stop = cancellation.child_token();
    let start = async {
        match harness {
            Harness::Claude { managed_settings_paths } => {
                claude::start(spec, environment, events, stop, managed_settings_paths).await
            }
            Harness::Codex {
                account_fingerprint,
                clock,
            } => codex::start(spec, environment, events, stop, account_fingerprint, clock).await,
        }
    };
    tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(LaunchError::Cancelled),
        result = start => result,
    }
}

fn printable(text: &str, max: usize) -> bool {
    !text.is_empty() && !is_longer(text, max) && !text.chars().any(char::is_control)
}
fn excerpt(text: &str) -> Option<String> {
    let mut cleaned: String = text
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\t' | '\n' | '\r'))
        .collect();
    if trimmed(&cleaned).is_empty() {
        return None;
    }
    if is_longer(&cleaned, 4000) {
        cleaned = format!("{}\n[truncated]", cut(&cleaned, 3988));
    }
    Some(cleaned)
}
fn milliseconds(duration: Duration) -> u64 {
    u64::try_from((duration.as_micros() + 500) / 1000).unwrap_or(u64::MAX)
}
