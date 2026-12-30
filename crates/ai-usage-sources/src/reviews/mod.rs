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
pub mod workers;

#[cfg(test)]
mod tests;

pub use checkout::{
    Base, Checkout, CheckoutFacts, Fact, FrozenRevision, Revision, checkout_facts, freeze, resolve_checkout,
};
pub use git::{Reviewed, ScopeError};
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

/// How long a client has to end before it is killed.
const GRACE: Duration = Duration::from_secs(5);
/// How long whoever a client left behind may go on writing to its output.
const LAST_OUTPUT: Duration = Duration::from_secs(10);
/// How long a client that is told to end takes at most.
pub const LONGEST_END: Duration = GRACE.saturating_add(LAST_OUTPUT);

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
            stop_grace: GRACE,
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

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum LaunchError {
    #[error("AI_USAGE_CLAUDE_EXECUTABLE must be an absolute path or a bare command name; got \"{0}\"")]
    ExecutableInvalid(String),
    #[error("{0} was not found on the allow-listed PATH")]
    ExecutableMissing(String),
    #[error("the launch session id must be a lowercase UUID")]
    InvalidSession,
    #[error("claude {flag} {reason}; the CLI cannot be qualified")]
    Probe { flag: &'static str, reason: ProbeFailure },
    #[error("claude --version did not answer a version number")]
    ClaudeVersion,
    #[error("claude {version} does not offer {}; a read-only review needs every one of them", flags.join(", "))]
    MissingFlags { version: String, flags: Vec<&'static str> },
    #[error("the installed client could not be qualified for a read-only review")]
    InvalidOptions,
    #[error("Codex review requires the selected model")]
    ModelRequired,
    #[error("Codex version could not be qualified")]
    CodexVersion,
    #[error("Codex effective config could not be read")]
    Config,
    #[error("Codex uses an unsupported model provider")]
    Provider,
    #[error("Codex did not confirm every external capability disabled")]
    Capabilities,
    #[error("Codex web search is not disabled")]
    WebSearch,
    #[error("Codex did not confirm project instruction files disabled")]
    ProjectInstructions,
    #[error("Codex MCP configuration exceeds the qualification bound")]
    McpLimit,
    #[error("Codex MCP configuration contains an unsupported identifier")]
    McpIdentifier,
    #[error("Codex did not return a native thread identity")]
    ThreadIdentity,
    #[error("Codex did not confirm the selected model and read-only policy")]
    Policy,
    #[error("Codex did not confirm the selected reasoning effort")]
    Effort,
    #[error("Codex still exposes an MCP server; external-tool isolation could not be qualified")]
    McpActive,
    #[error("CodexAppServerError")]
    AppServer,
    #[error("BoundedProcessError")]
    VersionProcess,
    #[error("UsageStoreError")]
    RecordFailed,
    #[error(transparent)]
    ScopeUnavailable(#[from] ScopeError),
    #[error("claude could not be started in the checkout: {0}")]
    SpawnFailed(SpawnFailure),
    #[error("Codex ChatGPT account differs from the qualified route; qualify again")]
    IdentityChanged,
    #[error(
        "Codex credits are enabled or unknown. This CLI exposes no per-turn no-credit guarantee; review was not generated. No account setting was changed."
    )]
    Credits,
    #[error(
        "Codex included usage is denied, unknown, stale or not attributable to the selected model ({0}); review was not generated; no credits or retry used"
    )]
    CapacityUnavailable(CapacityReason),
    #[error(
        "the checkout carries .codex/config.toml, which Codex would load beneath the read-only overrides; remove or rename it before reviewing with Codex"
    )]
    ProjectConfigPresent,
    #[error("launch was cancelled before generation")]
    Cancelled,
    #[error("the process supervisor stopped unexpectedly")]
    SupervisorLost,
}

/// Only the OS code enters a stored reason. There is no message or argument vector here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SpawnFailure(Option<rustix::io::Errno>);
impl SpawnFailure {
    fn code(self) -> Option<&'static str> {
        use rustix::io::Errno;
        Some(match self.0 {
            Some(Errno::NOENT) => "ENOENT",
            Some(Errno::ACCESS) => "EACCES",
            Some(Errno::PERM) => "EPERM",
            Some(Errno::NOEXEC) => "ENOEXEC",
            Some(Errno::NOTDIR) => "ENOTDIR",
            Some(Errno::LOOP) => "ELOOP",
            Some(Errno::NAMETOOLONG) => "ENAMETOOLONG",
            Some(Errno::AGAIN) => "EAGAIN",
            Some(Errno::NOMEM) => "ENOMEM",
            Some(Errno::TXTBSY) => "ETXTBSY",
            Some(Errno::MFILE) => "EMFILE",
            Some(Errno::NFILE) => "ENFILE",
            Some(Errno::TOOBIG) => "E2BIG",
            Some(Errno::IO) => "EIO",
            Some(Errno::BADF) => "EBADF",
            Some(Errno::ISDIR) => "EISDIR",
            Some(Errno::FAULT) => "EFAULT",
            Some(Errno::INTR) => "EINTR",
            Some(Errno::NOSYS) => "ENOSYS",
            #[cfg(target_os = "linux")]
            Some(Errno::LIBBAD) => "ELIBBAD",
            Some(Errno::INVAL) => "EINVAL",
            _ => return None,
        })
    }
}
impl std::fmt::Display for SpawnFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Error")?;
        if let Some(code) = self.code() {
            write!(f, " {code}")?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum ProbeFailure {
    #[error("unavailable")]
    Unavailable,
    #[error("timed-out")]
    TimedOut,
    #[error("output-limit")]
    OutputLimit,
    #[error("failed")]
    Failed,
    #[error("exited {0}")]
    Exit(i32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum CapacityReason {
    #[error("included-usage")]
    IncludedUsage,
    #[error("unknown-alias")]
    UnknownAlias,
    #[error("unknown-capacity")]
    UnknownCapacity,
    #[error("denied")]
    Denied,
}

impl LaunchError {
    /// The reason stored by the engine, including its harness-specific prefix.
    pub fn failure_reason(&self) -> String {
        let kind = match self {
            Self::ScopeUnavailable(_) => "scope-unavailable",
            Self::IdentityChanged => "identity-changed",
            Self::Credits | Self::CapacityUnavailable(_) => "capacity-unavailable",
            Self::ProjectConfigPresent => "project-config-present",
            Self::ModelRequired
            | Self::CodexVersion
            | Self::Config
            | Self::Provider
            | Self::Capabilities
            | Self::WebSearch
            | Self::ProjectInstructions
            | Self::McpLimit
            | Self::McpIdentifier
            | Self::ThreadIdentity
            | Self::Policy
            | Self::Effort
            | Self::McpActive => "cli-unqualified",
            Self::ExecutableInvalid(_)
            | Self::ExecutableMissing(_)
            | Self::InvalidSession
            | Self::Probe { .. }
            | Self::ClaudeVersion
            | Self::MissingFlags { .. }
            | Self::InvalidOptions
            | Self::AppServer
            | Self::VersionProcess
            | Self::RecordFailed
            | Self::SpawnFailed(_)
            | Self::Cancelled
            | Self::SupervisorLost => "executor-unavailable",
        };
        format!("{kind}: {self}")
    }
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

/// Owns the client. Dropping this handle or its outcome future kills the client's process group.
/// The launch token controls the entire review. Keep it independent of the HTTP request.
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

/// The cancellation token covers startup and the whole run. Never use an HTTP request token.
/// Keep the returned handle until settlement. Dropping it kills the client.
pub async fn launch(
    spec: &Spec,
    harness: Harness<'_>,
    environment: &Environment,
    events: impl Events,
    cancellation: &CancellationToken,
) -> Result<Launch, LaunchError> {
    if spec.limits.heartbeat.is_zero() || spec.limits.turns == 0 {
        return Err(LaunchError::InvalidOptions);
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
