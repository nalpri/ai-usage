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
//!
//! The library also sets variables that say who it is (`CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_AGENT_SDK_VERSION`). This is not
//! that library, and does not. Nor does it set `CLAUDE_CODE_SDK_READS_SESSION_STATE`, with which the client reports when a
//! session is busy: no answer depends on it, and nobody reads those reports here.

use std::ffi::OsStr;
use std::path::PathBuf;
use std::time::Duration;

use ai_usage_domain::json_input::{from_str, is_out_of_range};
use ai_usage_domain::quota::claude::observe;
use ai_usage_domain::quota::reading::Reading;
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::interactive::InteractiveProcess;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use serde_json::{Value, json};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{QuotaError, QuotaErrorReason, QuotaHost, QuotaReading};

pub(crate) const EXECUTABLE_VARIABLE: &str = "AI_USAGE_CLAUDE_EXECUTABLE";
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
}

/// What a line of the client says that matters here.
enum Message {
    Answer {
        id: String,
        /// `None` when the client refused.
        result: Option<Value>,
    },
    StartupRefusal(QuotaError),
}

impl Session {
    /// Starts the client with the whole environment: its sign-in can be in there, or in what a variable points to.
    fn start(host: &QuotaHost) -> Result<Self, QuotaError> {
        let unavailable = || QuotaError::new(QuotaErrorReason::Unsupported, "The Claude Code CLI is unavailable.");
        let environment = host
            .environment
            .clone()
            // Diagnostics of the client, as the library of the vendor treats them.
            .without("NODE_OPTIONS")
            .without("DEBUG")
            // Without it, some refusals to start are only told to people.
            .with("CLAUDE_CODE_STARTUP_FAILURE_RESULTS", "1");
        let environment = if is_debugged(&host.environment) {
            environment.with("DEBUG", "1")
        } else {
            environment
        };
        let command = ProcessCommand {
            program: find_executable(&host.environment).ok_or_else(unavailable)?,
            arguments: ARGUMENTS.map(str::to_owned).to_vec(),
            directory: Some(host.empty_directory.clone()),
            environment,
        };
        let process = InteractiveProcess::start(&command, MAXIMUM_OUTPUT_BYTES).map_err(|_| unavailable())?;
        Ok(Self { process })
    }

    /// Asks for the usage without waiting for the end of the handshake, as the library does.
    async fn ask(&mut self, reading: Reading) -> Result<QuotaReading, QuotaError> {
        let handshake_id = self.send(&json!({
            "subtype": "initialize",
            "hooks": {},
            "systemPrompt": [""],
            "agents": {},
            "skills": [],
        }));
        // Without the last member, the client reads the transcripts of a week to describe habits.
        let usage_id = self.send(&json!({ "subtype": "get_usage", "skip_behaviors": true }));
        let mut handshake = None;
        let mut usage = None;
        while handshake.is_none() || usage.is_none() {
            match self.next_message().await? {
                Message::Answer { id, result } if id == usage_id && usage.is_none() => {
                    usage = Some(result.ok_or_else(refused)?);
                }
                // A handshake that is refused is only a failure once the usage is there: the client may still be about to
                // say why it does not start.
                Message::Answer { id, result } if id == handshake_id && handshake.is_none() => handshake = Some(result),
                Message::StartupRefusal(refusal) if usage.is_none() => return Err(refusal),
                Message::Answer { .. } | Message::StartupRefusal(_) => {}
            }
        }
        let handshake = handshake.flatten().ok_or_else(refused)?;
        let observation = observe(reading, &usage.unwrap_or_default(), handshake.get("account"));
        Ok(QuotaReading {
            observation: observation.ok_or_else(|| {
                QuotaError::new(
                    QuotaErrorReason::Protocol,
                    "The Claude quota request could not be normalised.",
                )
            })?,
            client_version: handshake
                .get("claude_code_version")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }

    /// Sends a control request, and gives the id that its answer will have. Nobody can guess it, so there is no answer
    /// before the question.
    fn send(&mut self, request: &Value) -> String {
        let id = Uuid::new_v4().to_string();
        let message = json!({ "request_id": id, "type": "control_request", "request": request });
        self.process.send(&message.to_string());
        id
    }

    async fn next_message(&mut self) -> Result<Message, QuotaError> {
        loop {
            let line = match self.process.next_line().await {
                Ok(Some(line)) => line,
                // The library reads a last line that has no end, and so does this.
                Ok(None) => self.process.unfinished_line().ok_or_else(|| {
                    QuotaError::new(
                        QuotaErrorReason::Protocol,
                        "The Claude process ended before it answered the quota read.",
                    )
                })?,
                // It does not listen any more, and may have said why.
                Err(ProcessError::Closed) => continue,
                Err(error) => return Err(conversation_failure(error)),
            };
            // Whatever is no JSON is a diagnostic.
            let Ok(message) = from_str::<Value>(&String::from_utf8_lossy(&line)) else {
                continue;
            };
            match message.get("type").and_then(Value::as_str) {
                Some("control_response") => {
                    let response = message.get("response").filter(|response| !response.is_null());
                    let response = response.ok_or_else(malformed)?;
                    if let Some(id) = response.get("request_id").and_then(Value::as_str) {
                        let is_success = response.get("subtype").is_some_and(|subtype| subtype == "success");
                        return Ok(Message::Answer {
                            id: id.to_owned(),
                            result: is_success.then(|| response.get("response").cloned().unwrap_or_default()),
                        });
                    }
                }
                Some("control_request") => self.refuse(&message),
                Some("result") => {
                    if is_unreadable_failure(&message) {
                        return Err(malformed());
                    }
                    if let Some(refusal) = startup_refusal(&message) {
                        return Ok(Message::StartupRefusal(refusal));
                    }
                }
                _ if message.is_null() => return Err(malformed()),
                _ => {}
            }
        }
    }

    /// The client can ask as well, to use a tool for instance. Nothing here may allow it.
    fn refuse(&mut self, message: &Value) {
        // As JavaScript writes a number out of range.
        let id = message.get("request_id").filter(|id| !is_out_of_range(id));
        let refusal = json!({
            "type": "control_response",
            "response": {
                "subtype": "error",
                "request_id": id,
                "error": "AI Usage answers no request.",
            },
        });
        self.process.send(&refusal.to_string());
    }

    /// Leaves the session as its own library does: interrupt, then close the input. The answer does not matter.
    async fn end(mut self) {
        let interrupt_id = self.send(&json!({ "subtype": "interrupt" }));
        let answered = async {
            while let Ok(message) = self.next_message().await {
                if matches!(message, Message::Answer { id, .. } if id == interrupt_id) {
                    break;
                }
            }
        };
        let _is_answered = timeout(LEAVES_WITHIN, answered).await.is_ok();
        self.process.stop(LEAVES_WITHIN, LEAVES_WITHIN).await;
    }
}

/// `DEBUG_CLAUDE_AGENT_SDK` asks for the diagnostics of the client, in the words that the library understands.
fn is_debugged(environment: &Environment) -> bool {
    let asked = environment.get("DEBUG_CLAUDE_AGENT_SDK").and_then(OsStr::to_str);
    asked.is_some_and(|asked| ["1", "true", "yes", "on"].contains(&asked.trim().to_lowercase().as_str()))
}

fn refused() -> QuotaError {
    QuotaError::new(QuotaErrorReason::Protocol, "Claude Code refused the quota read.")
}

fn malformed() -> QuotaError {
    QuotaError::new(
        QuotaErrorReason::Protocol,
        "Claude Code answered with something else than its protocol.",
    )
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

/// Whether a result says that it failed and not how, in a list of texts. The library of the vendor fails on such a line,
/// even when it names a reason not to start.
fn is_unreadable_failure(message: &Value) -> bool {
    let is_listed = message
        .get("errors")
        .and_then(Value::as_array)
        .is_some_and(|errors| errors.iter().all(Value::is_string));
    message.get("is_error") == Some(&Value::Bool(true))
        && message.get("subtype").is_none_or(|subtype| subtype != "success")
        && !is_listed
}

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
