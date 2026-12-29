//! Claude Code with all settings sources excluded, a fixed tool list and the prompt on stdin.

use ai_usage_domain::{json_input::from_str, text::trimmed};
use ai_usage_platform::process::environment::Environment;
use serde_json::{Value, json};
use std::path::PathBuf;
use tokio::time::{Instant, timeout_at};
use tokio_util::sync::CancellationToken;

use super::common::{self, End, Lines, Process, Stop};
use super::{
    Event, Events, Kind, Launch, LaunchError, Limits, Outcome, ResultKind, Spec, excerpt, prepare_scope, printable,
};

const TOOLS: [&str; 3] = ["Read", "Grep", "Glob"];
const REQUIRED: [&str; 11] = [
    "--print",
    "--output-format",
    "--verbose",
    "--session-id",
    "--setting-sources",
    "--safe-mode",
    "--tools",
    "--strict-mcp-config",
    "--permission-mode",
    "--allowedTools",
    "--disallowedTools",
];
const DENIED: [&str; 11] = [
    "Edit",
    "Write",
    "MultiEdit",
    "NotebookEdit",
    "Bash",
    "WebFetch",
    "WebSearch",
    "Agent",
    "Task",
    "TodoWrite",
    "Skill",
];

fn managed(paths: Option<&[PathBuf]>) -> bool {
    if let Some(paths) = paths {
        return paths.iter().any(|path| path.exists());
    }
    let directory = match std::env::consts::OS {
        "macos" => "/Library/Application Support/ClaudeCode",
        "linux" => "/etc/claude-code",
        _ => return false,
    };
    ["managed-settings.json", "managed-settings.d"]
        .iter()
        .any(|name| std::path::Path::new(directory).join(name).exists())
}

fn arguments(spec: &Spec) -> Vec<String> {
    let mut args = vec![
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--session-id",
        &spec.launch_session_id,
        "--setting-sources",
        "",
        "--safe-mode",
        "--tools",
    ];
    args.extend(TOOLS);
    args.extend(["--strict-mcp-config", "--permission-mode", "plan", "--allowedTools"]);
    args.extend(TOOLS);
    args.push("--disallowedTools");
    args.extend(DENIED);
    let turns = spec.limits.turns.to_string();
    args.extend(["--max-turns", &turns]);
    if let Some(model) = &spec.model {
        args.extend(["--model", model]);
    }
    if let Some(effort) = &spec.effort {
        args.extend(["--effort", effort]);
    }
    args.into_iter().map(str::to_owned).collect()
}

pub(super) async fn start(
    spec: &Spec,
    env: &Environment,
    events: impl Events,
    stop: CancellationToken,
    paths: Option<&[PathBuf]>,
) -> Result<Launch, LaunchError> {
    let mut command = common::command(env, false)?;
    if uuid::Uuid::parse_str(&spec.launch_session_id)
        .ok()
        .is_none_or(|id| id.to_string() != spec.launch_session_id)
    {
        return Err(LaunchError::InvalidSession);
    }
    let limits = spec.limits;
    let version = common::probe(&mut command, "--version", 256 * 1024, limits.request)
        .await
        .map_err(|reason| LaunchError::Probe {
            flag: "--version",
            reason,
        })?;
    let version = common::version(trimmed(&version)).ok_or(LaunchError::ClaudeVersion)?;
    let help = common::probe(&mut command, "--help", 256 * 1024, limits.request)
        .await
        .map_err(|reason| LaunchError::Probe { flag: "--help", reason })?;
    let flags: std::collections::HashSet<_> = common::flags(&help).collect();
    let mut required = REQUIRED.to_vec();
    for (flag, value) in [("--model", &spec.model), ("--effort", &spec.effort)] {
        if let Some(value) = value {
            if value.starts_with('-') {
                return Err(LaunchError::InvalidOptions);
            }
            required.push(flag);
        }
    }
    required.retain(|flag| !flags.contains(flag));
    if !required.is_empty() {
        return Err(LaunchError::MissingFlags {
            version: version.to_owned(),
            flags: required,
        });
    }
    let prepared = prepare_scope(&spec.checkout, env, spec.revision.as_ref(), limits.patch).await?;
    let guarantee = json!({
        "cliVersion": version,
        "effort": spec.effort,
        "managedSettings": if managed(paths) { "present" } else { "absent" },
        "model": spec.model,
        "safeMode": true,
        "settingSources": [],
        "tools": TOOLS,
    });
    let prompt = prepared.prompt(spec.session_title.as_deref());
    command.directory = Some(spec.checkout.clone());
    command.arguments = arguments(spec);
    let process = Process::start(&command)?;
    let pid = process.pid;
    let input = prompt.clone();
    let cancellation = stop.clone();
    let task = tokio::spawn(async move {
        let mut state = Stream {
            events: &events,
            session: None,
            result: None,
            deadline: Instant::now() + limits.timeout,
            stop: cancellation.clone(),
        };
        let end = process.run(&input, limits, &cancellation, &mut state, &events).await;
        state.finish(end, limits)
    });
    Ok(Launch {
        pid,
        scope: prepared.scope,
        prompt,
        guarantee,
        args: command.arguments,
        stop,
        task,
    })
}

struct Stream<'a, E> {
    events: &'a E,
    session: Option<String>,
    result: Option<Value>,
    deadline: Instant,
    stop: CancellationToken,
}
impl<E: Events> Lines for Stream<'_, E> {
    async fn line(&mut self, text: &str) {
        let text = trimmed(text);
        if text.is_empty() {
            return;
        }
        let Ok(message) = from_str::<Value>(text) else {
            return;
        };
        let session = message["session_id"]
            .as_str()
            .filter(|s| printable(s, 512) && !trimmed(s).is_empty());
        match message["type"].as_str() {
            Some("system") if message["subtype"] == "init" && self.session.is_none() => {
                if let Some(id) = session {
                    self.session = Some(id.to_owned());
                    let record = self.events.record(Event::Init(id.to_owned()));
                    let _recorded = self.stop.run_until_cancelled(timeout_at(self.deadline, record)).await;
                }
            }
            Some("result") => {
                if self.session.is_none() {
                    self.session = session.map(str::to_owned);
                }
                self.result = Some(message);
            }
            _ => {}
        }
    }
}

fn count(value: &Value) -> Option<u64> {
    let n = value.as_f64()?;
    if n.fract() != 0.0 || !(0.0..=9_007_199_254_740_991.0).contains(&n) {
        return None;
    }
    format!("{n:.0}").parse().ok()
}

impl<E> Stream<'_, E> {
    fn finish(self, end: End, limits: Limits) -> Outcome {
        let result = self.result.as_ref().unwrap_or(&Value::Null);
        let exit = end.exit_code.map_or_else(|| "null".to_owned(), |code| code.to_string());
        let failure_reason = match end.stop {
            Some(Stop::Deadline) => Some(format!(
                "timed out after {} s; the process was terminated",
                (limits.timeout.as_millis() + 500) / 1000
            )),
            Some(Stop::Overflow) => Some(format!(
                "stdout exceeded {} bytes; the process was terminated",
                limits.output_bytes
            )),
            Some(Stop::Shutdown) => Some("terminated by the engine".into()),
            None if self.result.is_none() => Some(format!("exit {exit} without a result message")),
            None if result["is_error"] == true => {
                // Only the protocol subtype is part of the reason. Never append result or errors.
                let suffix = result["subtype"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(|s| format!(" ({})", ai_usage_domain::text::cut(s, 256)))
                    .unwrap_or_default();
                Some(format!("the harness reported an error result{suffix}"))
            }
            None if end.exit_code != Some(0) => Some(format!("exit {exit} after a result")),
            None => None,
        };
        let (kind, result_kind) = if failure_reason.is_none() {
            (Kind::Finished, ResultKind::Review)
        } else if matches!(end.stop, Some(Stop::Deadline)) {
            (Kind::Failed, ResultKind::Timeout)
        } else {
            (Kind::Failed, ResultKind::Error)
        };
        Outcome {
            kind,
            result_kind,
            duration_ms: count(&result["duration_ms"]).unwrap_or(end.wall_ms),
            exit_code: end.exit_code,
            failure_reason,
            native_session_id: self.session,
            num_turns: count(&result["num_turns"]),
            result_excerpt: result["result"].as_str().and_then(excerpt),
            codex: None,
        }
    }
}
