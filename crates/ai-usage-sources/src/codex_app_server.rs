//! A conversation with the app server of the installed Codex client: JSON objects, one a line, over its standard input
//! and output. The client signs in by itself, and no credential is read here.

use std::ffi::OsStr;
use std::path::PathBuf;
use std::time::Duration;

use ai_usage_domain::json_input::{from_str, is_out_of_range};
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::interactive::InteractiveProcess;
use ai_usage_platform::process::{ProcessCommand, ProcessError};
use serde_json::{Map, Value, json};
use tokio::time::{Instant, timeout_at};

const EXECUTABLE_VARIABLE: &str = "AI_USAGE_CODEX_EXECUTABLE";
const HOME_VARIABLE: &str = "CODEX_HOME";
const MAXIMUM_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const ANSWERS_WITHIN: Duration = Duration::from_secs(15);
const TERMINATES_WITHIN: Duration = Duration::from_secs(1);

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum CodexAppServerError {
    #[error("the Codex executable is no absolute path and no name on the PATH, or it could not start")]
    Unavailable,
    #[error("Codex did not answer in time")]
    TimedOut,
    #[error("Codex refused, or answered with something else than its protocol")]
    Protocol,
    #[error("the conversation with Codex ended: {0}")]
    Ended(ProcessError),
}

/// A running app server. It is killed when this is dropped, and [`CodexAppServer::stop`] ends it in order.
pub(crate) struct CodexAppServer {
    process: InteractiveProcess,
    last_id: u32,
}

/// The executable that every Codex operation runs.
pub(crate) fn find_executable(environment: &Environment) -> Option<PathBuf> {
    environment.find(environment.get(EXECUTABLE_VARIABLE).unwrap_or(OsStr::new("codex")))
}

impl CodexAppServer {
    /// Starts the client. It gets the home it signs in from, and no other secret of this process.
    pub(crate) fn start(environment: &Environment) -> Result<Self, CodexAppServerError> {
        let program = find_executable(environment).ok_or(CodexAppServerError::Unavailable)?;
        let mut bounded = environment.bounded();
        if let Some(home) = environment.get(HOME_VARIABLE).filter(|home| !home.is_empty()) {
            bounded = bounded.with(HOME_VARIABLE, home);
        }
        let command = ProcessCommand {
            program,
            arguments: ["app-server", "--stdio"].map(str::to_owned).to_vec(),
            directory: None,
            environment: bounded,
        };
        let process = InteractiveProcess::start(&command, MAXIMUM_OUTPUT_BYTES).map_err(ended)?;
        Ok(Self { process, last_id: 0 })
    }

    /// The handshake, which comes first.
    pub(crate) async fn initialize(&mut self) -> Result<(), CodexAppServerError> {
        let client = json!({ "clientInfo": { "name": "ai-usage", "version": "0.1.0" }, "capabilities": null });
        self.request("initialize", client).await?;
        self.process.send(&json!({ "method": "initialized" }).to_string());
        Ok(())
    }

    /// Asks one thing and waits for its answer. After an error, the only thing left to do is to stop.
    pub(crate) async fn request(&mut self, method: &str, parameters: Value) -> Result<Value, CodexAppServerError> {
        // Whatever was received before the question is no answer to it.
        while let Some(line) = self.process.received_line() {
            self.answer_in(&line)?;
        }
        self.last_id += 1;
        let id = self.last_id;
        let question = json!({ "id": id, "method": method, "params": parameters });
        let asked_at = self.process.send(&question.to_string());
        let deadline = Instant::now() + ANSWERS_WITHIN;
        let answer = timeout_at(deadline, self.answer_to(id, asked_at))
            .await
            .map_err(|_| CodexAppServerError::TimedOut)?;
        // A refusal may have been called for just before the answer. The answer holds whether or not the client takes it.
        let _is_told = timeout_at(deadline, self.process.flush()).await.is_ok();
        answer
    }

    /// Ends the client and waits until it is gone.
    pub(crate) async fn stop(self) {
        self.process.stop(Duration::ZERO, TERMINATES_WITHIN).await;
    }

    /// Waits for the answer to a question that ends there in what is sent. Before that point it is no answer.
    async fn answer_to(&mut self, id: u32, asked_at: usize) -> Result<Value, CodexAppServerError> {
        loop {
            let line = self.process.next_line().await.map_err(ended)?;
            let line = line.ok_or(CodexAppServerError::Ended(ProcessError::Closed))?;
            let Some(mut answer) = self.answer_in(&line)? else {
                continue;
            };
            let is_asked = self.process.sent() >= asked_at;
            if !is_asked || answer.get("id").and_then(Value::as_f64) != Some(f64::from(id)) {
                continue;
            }
            if answer.contains_key("error") {
                return Err(CodexAppServerError::Protocol);
            }
            return Ok(answer.remove("result").unwrap_or_default());
        }
    }

    /// Reads a line, and gives it back when it answers something. A question of the client is refused here.
    fn answer_in(&mut self, line: &[u8]) -> Result<Option<Map<String, Value>>, CodexAppServerError> {
        let line = std::str::from_utf8(line).map_err(|_| CodexAppServerError::Protocol)?;
        let line = line.strip_prefix('\u{feff}').unwrap_or(line);
        let message = match from_str(line) {
            Ok(Value::Object(message)) => message,
            _ => return Err(CodexAppServerError::Protocol),
        };
        if !message.get("method").is_some_and(Value::is_string) {
            return Ok(Some(message));
        }
        // A notification has no id. A request would have this program approve something, sign in or run a tool.
        if let Some(id) = message.get("id") {
            // As JavaScript writes a number out of range.
            let id = if is_out_of_range(id) { &Value::Null } else { id };
            let refusal = json!({ "code": -32_000, "message": "AI Usage does not authorize runtime requests" });
            self.process.send(&json!({ "id": id, "error": refusal }).to_string());
        }
        Ok(None)
    }
}

fn ended(error: ProcessError) -> CodexAppServerError {
    if error == ProcessError::Unavailable {
        CodexAppServerError::Unavailable
    } else {
        CodexAppServerError::Ended(error)
    }
}
