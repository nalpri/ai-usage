//! One delegated run. The engine admits the checkout, owns the private directory and supplies
//! the prompt and schema. Only the engine judges the final message against that schema.

mod codex;
mod stream;
#[cfg(test)]
mod tests;

use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_platform::process::environment::Environment;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{Arc, OnceLock},
};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::{Limits, ProcessScan, claude, common, scan};
use common::Process;
use stream::Stream;

pub struct Spec {
    pub checkout: PathBuf,
    pub launch_marker: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub limits: Limits,
    pub prompt: String,
    pub output_schema: Option<Value>,
    /// A fresh directory the engine created with mode 0700.
    pub private_directory: PathBuf,
}

pub enum Event {
    Init {
        native_session_id: String,
        resolved_model: Option<String>,
    },
    Heartbeat,
}

/// Delivery of the next line waits for init. A refused write does not change the worker's result.
pub trait Events: Send + Sync + 'static {
    fn record(&self, event: Event) -> impl Future<Output = bool> + Send;
}

struct Observer<E>(E);
impl<E: Events> super::Events for Observer<E> {
    async fn record(&self, _: super::Event) -> bool {
        self.0.record(Event::Heartbeat).await
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Failure {
    CliUnqualified,
    ExecutableInvalid,
    ExecutableMissing,
    ProjectConfigPresent,
    SpawnFailed,
}

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct LaunchError {
    pub harness: ExecutorHarness,
    pub kind: Failure,
    message: String,
}
impl LaunchError {
    fn new(harness: ExecutorHarness, kind: Failure, message: impl Into<String>) -> Self {
        Self {
            harness,
            kind,
            message: message.into(),
        }
    }

    fn from_client(harness: ExecutorHarness, error: &super::LaunchError) -> Self {
        use super::LaunchError::*;
        let mut message = error.to_string();
        let kind = if let ExecutableInvalid(name) = error {
            if harness == ExecutorHarness::Codex {
                message = format!(
                    "AI_USAGE_CODEX_EXECUTABLE must be an absolute path or a bare command name; got \"{name}\""
                );
            }
            Failure::ExecutableInvalid
        } else if let ExecutableMissing(_) = error {
            Failure::ExecutableMissing
        } else if let SpawnFailed(detail) = error {
            if harness == ExecutorHarness::Codex {
                message = format!("codex could not be started in the checkout: {detail}");
            }
            Failure::SpawnFailed
        } else {
            Failure::CliUnqualified
        };
        Self::new(harness, kind, message)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Failed,
    Finished,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ResultKind {
    Cancelled,
    Error,
    Review,
    Timeout,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub cached_input_tokens: Option<u64>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub source: &'static str,
}

/// Contains private text. Never format it for a diagnostic.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub kind: Kind,
    pub duration_ms: u64,
    pub exit_code: Option<i32>,
    pub failure_reason: Option<String>,
    pub final_text: Option<String>,
    pub native_session_id: Option<String>,
    pub num_turns: Option<u64>,
    pub resolved_model: Option<String>,
    pub result_kind: ResultKind,
    pub usage: Option<Usage>,
}

#[derive(Clone, Copy)]
pub enum Termination {
    Cancel,
    Shutdown,
    Timeout,
}

/// Can be kept while another task awaits the outcome. The first request wins.
#[derive(Clone, Default)]
pub struct Stop {
    reason: Arc<OnceLock<Termination>>,
    token: CancellationToken,
}
impl Stop {
    pub fn terminate(&self, reason: Termination) {
        self.reason.get_or_init(|| reason);
        self.token.cancel();
    }
}

pub struct Launch {
    pub args: Vec<String>,
    pub guarantee: Value,
    pub pid: u32,
    pub stop: Stop,
    task: JoinHandle<Outcome>,
}

impl Launch {
    pub async fn outcome(mut self) -> Result<Outcome, super::LaunchError> {
        (&mut self.task).await.map_err(|_| super::LaunchError::SupervisorLost)
    }
}

impl Drop for Launch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Both workers have a marker in argv, including Codex exec.
pub async fn find_processes(marker: &str, env: &Environment) -> ProcessScan {
    if !common::valid_marker(marker) {
        return ProcessScan::Unavailable {
            reason: INVALID_MARKER.into(),
        };
    }
    scan::marked_processes(marker, env).await
}

const INVALID_MARKER: &str = "the launch marker must be a lowercase UUID";

fn guarantee(harness: ExecutorHarness, spec: &Spec, version: &str) -> Value {
    let (controls, limits): (&[&str], &[&str]) = match harness {
        ExecutorHarness::ClaudeCode => (
            &[
                "tools limited to Read, Grep and Glob",
                "no user, project or local settings (no hooks)",
                "safe mode (no plugins, skills, CLAUDE.md or MCP servers)",
                "plan permission mode",
                "no MCP servers",
            ],
            &[
                "managed policy settings cannot be excluded",
                "turn cap not qualifiable from --help",
                "the harness writes its own session log",
                "reads are not confined to the checkout",
            ],
        ),
        ExecutorHarness::Codex => (
            &[
                "Codex sandbox read-only",
                "approvals never",
                "user config and exec rules ignored",
                "no MCP servers",
                "web search disabled",
                "hooks and multi-agent disabled",
                "refuses a checkout carrying .codex/config.toml",
                "project instruction files (AGENTS.md) not loaded",
            ],
            &[
                "-c overrides are not validated by the CLI",
                "no turn cap (the deadline bounds the run)",
                "account identity not observable",
                "the harness writes its own session log",
                "reads are not confined to the checkout",
            ],
        ),
    };
    json!({
        "cliVersion": version,
        "controls": controls,
        "effort": spec.effort,
        "harness": harness.as_str(),
        "limits": limits,
        "model": spec.model,
    })
}

pub async fn launch(
    spec: &Spec,
    harness: ExecutorHarness,
    env: &Environment,
    events: impl Events,
) -> Result<Launch, LaunchError> {
    let client_error = |error: &super::LaunchError| LaunchError::from_client(harness, error);
    let refused = |message: String| LaunchError::new(harness, Failure::SpawnFailed, message);
    let is_codex = harness == ExecutorHarness::Codex;
    let found = common::resolve(env, is_codex, false);
    // As in the TypeScript application, a Codex that is not there is told after what is wrong with the job.
    if let Err(error) = &found
        && !(is_codex && matches!(error, super::LaunchError::ExecutableMissing(_)))
    {
        return Err(client_error(error));
    }
    if !common::valid_marker(&spec.launch_marker) {
        return Err(refused(INVALID_MARKER.into()));
    }
    if is_codex {
        codex::check(spec)?;
    }
    let mut command = found.map_err(|error| client_error(&error))?;
    let limits = spec.limits;
    // Codex has no cap of turns.
    if limits.heartbeat.is_zero() || (limits.turns == 0 && !is_codex) {
        return Err(client_error(&super::LaunchError::InvalidOptions));
    }
    // The client could take it for an option.
    for (name, value) in [("model", &spec.model), ("effort", &spec.effort)] {
        if value.as_ref().is_some_and(|value| value.starts_with('-')) {
            return Err(refused(format!("the {name} must not begin with -")));
        }
    }
    let (version, files) = match harness {
        ExecutorHarness::ClaudeCode => {
            let (model, effort) = (spec.model.as_deref(), spec.effort.as_deref());
            let version = claude::qualify(&mut command, model, effort, limits)
                .await
                .map_err(|error| client_error(&error))?;
            command.arguments = claude::arguments(&spec.launch_marker, model, effort, limits.turns);
            (version, None)
        }
        ExecutorHarness::Codex => {
            let (version, files) = codex::prepare(&mut command, spec).await?;
            (version, Some(files))
        }
    };
    command.environment = command.environment.with("AI_USAGE_DELEGATION_DEPTH", "1");
    command.directory = Some(spec.checkout.clone());
    let process = Process::start(&command).map_err(|error| client_error(&error))?;
    let pid = process.pid;
    let stop = Stop::default();
    let control = stop.clone();
    let input = spec.prompt.clone();
    let task = tokio::spawn(async move {
        let observer = Observer(events);
        let mut state = Stream::new(&observer.0, files);
        let end = process.run(&input, limits, &control.token, &mut state, &observer).await;
        state.finish(end, limits, control.reason.get().copied())
    });
    Ok(Launch {
        args: command.arguments,
        guarantee: guarantee(harness, spec, &version),
        pid,
        stop,
        task,
    })
}
