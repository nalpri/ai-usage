//! Client resolution, qualification and the finite-input JSONL runner shared with delegation.

use ai_usage_platform::process::{
    ProcessCommand,
    bounded::{ProcessLimits, run},
    environment::Environment,
    group::ProcessGroup,
};
use regex::Regex;
use rustix::process::Signal;
use std::{ffi::OsStr, os::unix::process::ExitStatusExt as _, process::Stdio, sync::LazyLock, time::Duration};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    time::{Instant, interval_at, sleep_until, timeout_at},
};
use tokio_util::sync::CancellationToken;

use super::{LaunchError, Limits, milliseconds};
use crate::{codex_app_server, pattern::pattern, quota::claude};

pub(super) fn command(env: &Environment, codex: bool) -> Result<ProcessCommand, LaunchError> {
    let (name, key, home) = if codex {
        (
            "codex",
            codex_app_server::EXECUTABLE_VARIABLE,
            codex_app_server::HOME_VARIABLE,
        )
    } else {
        ("claude", claude::EXECUTABLE_VARIABLE, "CLAUDE_CONFIG_DIR")
    };
    let named = env.get(key).unwrap_or(OsStr::new(name));
    if named.as_encoded_bytes().contains(&b'/') && !std::path::Path::new(named).is_absolute() {
        return Err(LaunchError::ExecutableInvalid);
    }
    let program = env.find(named).ok_or(LaunchError::ExecutableMissing)?;
    let mut environment = env.bounded();
    if let Some(value) = env.get(home).filter(|v| !v.is_empty()) {
        environment = environment.with(home, value);
    }
    Ok(ProcessCommand {
        program,
        environment,
        directory: None,
        arguments: Vec::new(),
    })
}

pub(super) async fn probe(
    command: &mut ProcessCommand,
    flag: &str,
    bytes: usize,
    time: Duration,
) -> Result<String, LaunchError> {
    command.arguments = vec![flag.into()];
    let result = run(
        command,
        ProcessLimits {
            output_bytes: bytes,
            time,
        },
        &CancellationToken::new(),
        |_| None::<()>,
    )
    .await
    .map_err(|_| LaunchError::CliUnqualified)?;
    if result.exit_code != 0 {
        return Err(LaunchError::CliUnqualified);
    }
    Ok(result.output)
}

pub(super) fn version(text: &str) -> Result<&str, LaunchError> {
    static VERSION: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(\d+\.\d+\.\d+)(?-u:\b)"));
    VERSION
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str())
        .ok_or(LaunchError::CliUnqualified)
}

pub(super) fn flags(help: &str) -> impl Iterator<Item = &str> {
    static FLAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?:^|[^A-Za-z0-9_-])(--[A-Za-z][A-Za-z0-9_-]*)"));
    FLAG.captures_iter(help).filter_map(|c| c.get(1).map(|m| m.as_str()))
}

#[derive(Clone, Copy)]
pub(super) enum Stop {
    Deadline,
    Overflow,
    Shutdown,
}
#[derive(Clone, Copy)]
pub(super) struct End {
    pub(super) exit_code: Option<i32>,
    pub(super) stop: Option<Stop>,
    pub(super) wall_ms: u64,
}

pub(super) trait Lines {
    async fn line(&mut self, text: &str);
    async fn heartbeat(&self);
}

pub(super) struct Process {
    group: ProcessGroup,
    started: Instant,
    pub(super) pid: u32,
}

impl Process {
    pub(super) fn start(command: &ProcessCommand) -> Result<Self, LaunchError> {
        let group =
            ProcessGroup::start(command, Stdio::piped(), Stdio::null()).map_err(|_| LaunchError::SpawnFailed)?;
        let pid = group.pid().ok_or(LaunchError::SpawnFailed)?;
        Ok(Self {
            group,
            pid,
            started: Instant::now(),
        })
    }

    /// Write and drain concurrently. A client can fill its output before taking a single prompt byte.
    pub(super) async fn run(
        mut self,
        input: &str,
        limits: Limits,
        stop: &CancellationToken,
        lines: &mut impl Lines,
    ) -> End {
        let mut stdin = self.group.take_input();
        let mut stdout = self.group.take_output();
        let write = async move {
            if let Some(mut pipe) = stdin.take() {
                let _written = pipe.write_all(input.as_bytes()).await;
            }
        };
        tokio::pin!(write);
        let mut writing = true;
        let mut reading = true;
        let mut chunk = vec![0; 64 * 1024];
        let mut pending = Vec::new();
        let mut left = limits.output_bytes;
        let mut reason = None;
        let mut deadline = self.started + limits.timeout;
        let mut heartbeat = interval_at(self.started + limits.heartbeat, limits.heartbeat);
        let mut exited = None;
        loop {
            if exited.is_some() && !reading {
                break;
            }
            let read = async {
                match &mut stdout {
                    Some(pipe) => pipe.read(&mut chunk).await.unwrap_or_default(),
                    None => 0,
                }
            };
            let size = tokio::select! {
                biased;
                () = self.group.ended(), if exited.is_none() => {
                    // Hold the leader until the final signal. A descendant cannot hold the pipe open.
                    self.group.signal(Signal::KILL);
                    exited = Some(Instant::now());
                    deadline = Instant::now() + Duration::from_secs(2);
                    continue;
                }
                () = sleep_until(deadline) => {
                    if exited.is_some() || reason.is_some() { break; }
                    reason = Some(Stop::Deadline);
                    self.group.signal(Signal::TERM);
                    deadline = Instant::now() + limits.stop_grace;
                    continue;
                }
                () = stop.cancelled(), if reason.is_none() && exited.is_none() => {
                    reason = Some(Stop::Shutdown);
                    self.group.signal(Signal::TERM);
                    deadline = Instant::now() + limits.stop_grace;
                    continue;
                }
                () = &mut write, if writing => {
                    writing = false;
                    continue;
                }
                _ = heartbeat.tick(), if exited.is_none() && reason.is_none() => {
                    let _sent = stop.run_until_cancelled(timeout_at(deadline, lines.heartbeat())).await;
                    continue;
                }
                size = read, if reading => size,
            };
            if size == 0 {
                reading = false;
                if !pending.is_empty() {
                    lines.line(&String::from_utf8_lossy(&pending)).await;
                    pending.clear();
                }
                continue;
            }
            if size > left {
                if exited.is_none() {
                    reason.get_or_insert(Stop::Overflow);
                }
                break;
            }
            left -= size;
            if let Some(at) = exited {
                deadline = (at + Duration::from_secs(10)).min(Instant::now() + Duration::from_secs(2));
            }
            for part in chunk.get(..size).unwrap_or_default().split_inclusive(|b| *b == b'\n') {
                if let Some(last) = part.strip_suffix(b"\n") {
                    pending.extend_from_slice(last);
                    lines.line(&String::from_utf8_lossy(&pending)).await;
                    pending.clear();
                } else {
                    pending.extend_from_slice(part);
                }
            }
        }
        let status = self.group.kill().await;
        let exit_code = status.and_then(|s| s.code().or_else(|| s.signal().map(|n| 128 + n)));
        End {
            exit_code,
            stop: reason,
            wall_ms: milliseconds(self.started.elapsed()),
        }
    }
}
