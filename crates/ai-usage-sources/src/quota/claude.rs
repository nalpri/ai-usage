//! The limits of a Claude subscription, from the installed Claude Code.
//!
//! **The vendor does not document this interface and does not support it.** `get_usage` is a control request between
//! Claude Code and the vendor's own libraries, whose method for it says in its name that nobody may rely on it. It was
//! observed on version 0.3.308 of the JavaScript library, and this module writes the same lines. It can change with any
//! release of Claude Code. So an answer that cannot be understood is a reading without limits, a request that is refused
//! is a failure of this source alone, and no other source notices.
//!
//! The session is opened for control only: no message is ever sent in it, so no model is asked and nothing is spent. It
//! has no tools, hooks, agents or settings of a person or a project, and it is not saved.

use std::ffi::OsStr;
use std::path::PathBuf;
use std::time::Duration;

use ai_usage_domain::quota::claude::observe;
use ai_usage_domain::quota::reading::Reading;
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::interactive::InteractiveProcess;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use super::{QuotaError, QuotaErrorReason, QuotaHost, QuotaReading};

const EXECUTABLE_VARIABLE: &str = "AI_USAGE_CLAUDE_EXECUTABLE";
const ARGUMENTS: [&str; 12] = [
    "--output-format",
    "stream-json",
    "--verbose",
    "--input-format",
    "stream-json",
    "--tools=",
    "--setting-sources=",
    "--strict-mcp-config",
    "--permission-mode=dontAsk",
    "--no-session-persistence",
    "--settings",
    r#"{"disableAllHooks":true}"#,
];

/// It answers in well under a second. One that does not must not hold the other sources.
const ANSWERS_WITHIN: Duration = Duration::from_secs(8);
/// For each step of the end: the interruption, the closed input and the request to terminate.
const LEAVES_WITHIN: Duration = Duration::from_secs(1);
/// A real answer takes some kilobytes. One value of this size, read whole, is what a reading can cost in memory at worst.
const MAXIMUM_OUTPUT_BYTES: usize = 2 * 1024 * 1024;

pub(super) fn find_executable(environment: &Environment) -> Option<PathBuf> {
    environment.find(environment.get(EXECUTABLE_VARIABLE).unwrap_or(OsStr::new("claude")))
}

pub(super) async fn read(
    host: &QuotaHost,
    reading: Reading,
    cancellation: &CancellationToken,
) -> Result<QuotaReading, QuotaError> {
    let mut session = Session::start(host)?;
    let read = tokio::select! {
        biased;
        () = cancellation.cancelled() => Err(QuotaError::aborted()),
        () = sleep(ANSWERS_WITHIN) => {
            Err(QuotaError::new(QuotaErrorReason::Timeout, "The Claude quota read timed out."))
        }
        read = session.ask(reading) => read,
    };
    session.end().await;
    read
}

struct Session {
    process: InteractiveProcess,
    last_id: u32,
}

impl Session {
    /// Starts the client with the whole environment: its sign-in can be in there, or in what a variable points to.
    fn start(host: &QuotaHost) -> Result<Self, QuotaError> {
        let unavailable = || QuotaError::new(QuotaErrorReason::Unsupported, "The Claude Code CLI is unavailable.");
        let environment = host
            .environment
            .clone()
            // The vendor's library withholds these two as well.
            .without("NODE_OPTIONS")
            .without("DEBUG")
            // Without it, some refusals to start are only told to people.
            .with("CLAUDE_CODE_STARTUP_FAILURE_RESULTS", "1");
        let command = ProcessCommand {
            program: find_executable(&host.environment).ok_or_else(unavailable)?,
            arguments: ARGUMENTS.map(str::to_owned).to_vec(),
            directory: Some(host.empty_directory.clone()),
            environment,
        };
        let process = InteractiveProcess::start(&command, MAXIMUM_OUTPUT_BYTES).map_err(|_| unavailable())?;
        Ok(Self { process, last_id: 0 })
    }

    async fn ask(&mut self, reading: Reading) -> Result<QuotaReading, QuotaError> {
        let handshake = json!({
            "subtype": "initialize",
            "hooks": {},
            "systemPrompt": [""],
            "agents": {},
            "skills": [],
        });
        let handshake = self.request(&handshake).await?;
        // Without the last member, the client reads the transcripts of a week to describe habits.
        let usage = self
            .request(&json!({ "subtype": "get_usage", "skip_behaviors": true }))
            .await?;
        Ok(QuotaReading {
            observation: observe(reading, &usage, handshake.get("account")),
            client_version: handshake
                .get("claude_code_version")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }

    /// Sends a control request and waits for its answer.
    async fn request(&mut self, request: &Value) -> Result<Value, QuotaError> {
        self.last_id += 1;
        let id = self.last_id.to_string();
        let line = json!({ "request_id": id, "type": "control_request", "request": request }).to_string();
        // A client that does not listen any more may have said why.
        let _is_heard = self.process.send(&line).await.is_ok();
        while let Some(line) = self.process.next_line().await.map_err(conversation_failure)? {
            // Whatever is no message is a diagnostic.
            let Ok(message) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            match message.get("type").and_then(Value::as_str) {
                Some("control_response") => {
                    if let Some(answer) = answer_to(&id, &message) {
                        return answer;
                    }
                }
                Some("control_request") => self.refuse(&message).await,
                Some("result") => {
                    if let Some(refusal) = startup_refusal(&message) {
                        return Err(refusal);
                    }
                }
                _ => {}
            }
        }
        Err(QuotaError::new(
            QuotaErrorReason::StartupFailure,
            "The Claude process ended before it answered the quota read.",
        ))
    }

    /// The client can ask as well, to use a tool for instance. Nothing here may allow it.
    async fn refuse(&mut self, message: &Value) {
        let refusal = json!({
            "type": "control_response",
            "response": {
                "subtype": "error",
                "request_id": message.get("request_id"),
                "error": "AI Usage answers no request.",
            },
        });
        let _is_heard = self.process.send(&refusal.to_string()).await.is_ok();
    }

    /// Leaves the session as its own library does: interrupt, then close the input. The answer does not matter.
    async fn end(mut self) {
        let interrupt = json!({ "subtype": "interrupt" });
        let _is_answered = timeout(LEAVES_WITHIN, self.request(&interrupt)).await.is_ok();
        self.process.stop(LEAVES_WITHIN, LEAVES_WITHIN).await;
    }
}

/// The answer to a request, if the message is one.
fn answer_to(id: &str, message: &Value) -> Option<Result<Value, QuotaError>> {
    let response = message.get("response")?;
    if response.get("request_id")?.as_str()? != id {
        return None;
    }
    if response.get("subtype").and_then(Value::as_str) == Some("success") {
        return Some(Ok(response.get("response").cloned().unwrap_or_default()));
    }
    Some(Err(QuotaError::new(
        QuotaErrorReason::Protocol,
        "Claude Code refused the quota read.",
    )))
}

fn conversation_failure(error: ProcessError) -> QuotaError {
    QuotaError::new(
        QuotaErrorReason::Protocol,
        format!("The Claude quota read failed: {error}."),
    )
}

/// The refusals to start that Claude Code names, by what changes them: to sign in again or an administrator, a newer
/// Claude Code, or something else.
const STARTUP_REFUSALS: [(&str, QuotaErrorReason); 19] = [
    ("bypass_root", QuotaErrorReason::StartupFailure),
    ("cli_version_too_old", QuotaErrorReason::Unsupported),
    ("cwd_unavailable", QuotaErrorReason::StartupFailure),
    ("gateway_access_denied", QuotaErrorReason::AuthRequired),
    ("gateway_signin_required", QuotaErrorReason::AuthRequired),
    ("managed_settings_invalid", QuotaErrorReason::StartupFailure),
    ("org_config_refused", QuotaErrorReason::AuthRequired),
    ("org_config_required_unavailable", QuotaErrorReason::StartupFailure),
    ("org_pin_api_key_conflict", QuotaErrorReason::AuthRequired),
    ("org_pin_mismatch", QuotaErrorReason::AuthRequired),
    ("org_verify_failed", QuotaErrorReason::AuthRequired),
    ("provider_not_allowed", QuotaErrorReason::AuthRequired),
    ("proxy_invalid", QuotaErrorReason::StartupFailure),
    ("remote_settings_required_unavailable", QuotaErrorReason::StartupFailure),
    ("session_held_by_background", QuotaErrorReason::StartupFailure),
    ("shell_tool_missing", QuotaErrorReason::StartupFailure),
    ("temp_dir_unusable", QuotaErrorReason::StartupFailure),
    ("worktree_resume_refused", QuotaErrorReason::StartupFailure),
    ("worktree_unverified", QuotaErrorReason::StartupFailure),
];

/// The result that the client writes instead of an answer when it refuses to start.
fn startup_refusal(message: &Value) -> Option<QuotaError> {
    let given = message.get("startup_failure_reason")?;
    let known = STARTUP_REFUSALS.iter().find(|(code, _)| given == code);
    Some(match known {
        Some((code, reason)) => QuotaError {
            startup_refusal: Some(code),
            ..QuotaError::new(*reason, format!("Claude Code refused to start: {code}."))
        },
        None => QuotaError::new(
            QuotaErrorReason::StartupFailure,
            "Claude Code refused to start for a reason this build does not know.",
        ),
    })
}
