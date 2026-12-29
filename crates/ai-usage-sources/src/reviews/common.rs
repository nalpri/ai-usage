//! Client resolution, qualification and the finite-input JSONL runner shared with delegation.

use ai_usage_platform::process::{
    ProcessCommand, ProcessError,
    bounded::{ProcessLimits, run},
    environment::Environment,
    group::ProcessGroup,
};
use futures_util::stream::{FuturesUnordered, StreamExt as _};
use regex::Regex;
use rustix::process::Signal;
use std::{ffi::OsStr, os::unix::process::ExitStatusExt as _, process::Stdio, sync::LazyLock, time::Duration};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    sync::oneshot,
    time::{Instant, interval_at, sleep_until},
};
use tokio_util::sync::CancellationToken;

use super::{LaunchError, Limits, ProbeFailure, milliseconds};
use crate::{codex_app_server, pattern::pattern, quota::claude};

pub(super) fn command(env: &Environment, codex: bool) -> Result<ProcessCommand, LaunchError> {
    resolve(env, codex, codex).map_err(|error| if codex { LaunchError::AppServer } else { error })
}

/// Only the app-server checks an absolute executable before the version probe.
pub(super) fn resolve(env: &Environment, codex: bool, check_absolute: bool) -> Result<ProcessCommand, LaunchError> {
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
        return Err(LaunchError::ExecutableInvalid(named.to_string_lossy().into_owned()));
    }
    let program = if !check_absolute && std::path::Path::new(named).is_absolute() {
        named.into()
    } else {
        env.find(named)
            .ok_or_else(|| LaunchError::ExecutableMissing(named.to_string_lossy().into_owned()))?
    };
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
) -> Result<String, ProbeFailure> {
    probe_args(command, &[flag], bytes, time).await
}

pub(super) async fn probe_args(
    command: &mut ProcessCommand,
    args: &[&str],
    bytes: usize,
    time: Duration,
) -> Result<String, ProbeFailure> {
    command.arguments = args.iter().map(|arg| (*arg).to_owned()).collect();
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
    .map_err(|error| match error {
        ProcessError::Unavailable | ProcessError::Refused => ProbeFailure::Unavailable,
        ProcessError::TimedOut => ProbeFailure::TimedOut,
        ProcessError::OutputLimit => ProbeFailure::OutputLimit,
        ProcessError::Closed
        | ProcessError::Cancelled
        | ProcessError::Undecodable
        | ProcessError::Signalled
        | ProcessError::OutputHeld => ProbeFailure::Failed,
    })?;
    if result.exit_code != 0 {
        return Err(ProbeFailure::Exit(result.exit_code));
    }
    Ok(result.output)
}

pub(super) fn version(text: &str) -> Option<&str> {
    version_match(text).filter(|m| m.start() == 0).map(|m| m.as_str())
}

pub(super) fn version_match(text: &str) -> Option<regex::Match<'_>> {
    static VERSION: LazyLock<Regex> = LazyLock::new(|| pattern(r"(\d+\.\d+\.\d+)(?-u:\b)"));
    VERSION.find(text)
}

pub(super) fn flags(help: &str) -> impl Iterator<Item = &str> {
    static FLAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?:^|[^A-Za-z0-9_-])(--[A-Za-z][A-Za-z0-9_-]*)"));
    FLAG.captures_iter(help).filter_map(|c| c.get(1).map(|m| m.as_str()))
}

pub(super) fn missing(help: &str, required: &[&'static str]) -> Vec<&'static str> {
    let offered: std::collections::HashSet<_> = flags(help).collect();
    required
        .iter()
        .copied()
        .filter(|flag| !offered.contains(flag))
        .collect()
}

pub(super) fn valid_marker(marker: &str) -> bool {
    uuid::Uuid::parse_str(marker).is_ok_and(|id| id.to_string() == marker)
}

#[derive(Clone, Copy)]
pub(super) enum Stop {
    Deadline,
    Overflow,
    Shutdown,
}
impl Stop {
    pub(super) fn description(self, limits: Limits) -> String {
        match self {
            Self::Deadline => format!(
                "timed out after {} s; the process was terminated",
                (limits.timeout.as_millis() + 500) / 1000
            ),
            Self::Overflow => format!(
                "stdout exceeded {} bytes; the process was terminated",
                limits.output_bytes
            ),
            Self::Shutdown => "terminated by the engine".into(),
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct End {
    pub(super) exit_code: Option<i32>,
    pub(super) stop: Option<Stop>,
    pub(super) wall_ms: u64,
}

pub(super) trait Lines {
    async fn line(&mut self, text: &str);
}

pub(super) struct Process {
    group: ProcessGroup,
    started: Instant,
    pub(super) pid: u32,
}

impl Process {
    pub(super) fn start(command: &ProcessCommand) -> Result<Self, LaunchError> {
        let group = ProcessGroup::start_with_os_error(command, Stdio::piped(), Stdio::null())
            .map_err(|error| LaunchError::SpawnFailed(super::SpawnFailure(rustix::io::Errno::from_io_error(&error))))?;
        let pid = group.pid().ok_or(LaunchError::SpawnFailed(super::SpawnFailure(None)))?;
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
        events: &impl super::Events,
    ) -> End {
        // Keep the pipe open until KILL on overflow. Closing it first could cause SIGPIPE.
        let mut stdout = self.group.take_output();
        let (exit, exited) = oneshot::channel();
        let (done, delivered) = oneshot::channel();
        let delivery = async {
            let overflow = deliver(stdout.as_mut(), limits.output_bytes, lines, exited).await;
            let _sent = done.send(overflow);
        };
        let watch = self.watch(input, limits, stop, events, exit, delivered);
        let (reason, ()) = tokio::join!(biased; watch, delivery);
        // Keep the leader unreaped until delivery ends, so its group number cannot be reused.
        let status = self.group.kill().await;
        let exit_code = status.and_then(|s| s.code().or_else(|| s.signal().map(|n| 128 + n)));
        End {
            exit_code,
            stop: reason,
            wall_ms: milliseconds(self.started.elapsed()),
        }
    }

    async fn watch(
        &mut self,
        input: &str,
        limits: Limits,
        stop: &CancellationToken,
        events: &impl super::Events,
        exit: oneshot::Sender<Instant>,
        mut delivered: oneshot::Receiver<bool>,
    ) -> Option<Stop> {
        let stdin = self.group.take_input();
        let write = async move {
            if let Some(mut pipe) = stdin {
                let _written = pipe.write_all(input.as_bytes()).await;
            }
        };
        tokio::pin!(write);
        let mut writing = true;
        let mut reading = true;
        let mut exit = Some(exit);
        let mut reason = None;
        let mut deadline = Some(self.started + limits.timeout);
        let mut heartbeat = interval_at(self.started + limits.heartbeat, limits.heartbeat);
        heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut beats = FuturesUnordered::new();
        while exit.is_some() || reading {
            tokio::select! {
                biased;
                () = self.group.ended(), if exit.is_some() => {
                    let at = Instant::now();
                    self.group.signal(Signal::KILL);
                    if let Some(sender) = exit.take() {
                        let _sent = sender.send(at);
                    }
                }
                overflow = &mut delivered, if reading => {
                    reading = false;
                    if overflow == Ok(true) && exit.is_some() {
                        reason.get_or_insert(Stop::Overflow);
                        self.group.signal(Signal::KILL);
                        deadline = None;
                    }
                }
                () = sleep_until(deadline.unwrap_or(self.started)), if exit.is_some() && deadline.is_some() => {
                    if reason.is_some() {
                        self.group.signal(Signal::KILL);
                        deadline = None;
                    } else {
                        reason = Some(Stop::Deadline);
                        self.group.signal(Signal::TERM);
                        deadline = Some(Instant::now() + limits.stop_grace);
                    }
                }
                () = stop.cancelled(), if reason.is_none() && exit.is_some() => {
                    reason = Some(Stop::Shutdown);
                    self.group.signal(Signal::TERM);
                    deadline = Some(Instant::now() + limits.stop_grace);
                }
                () = &mut write, if writing && exit.is_some() => writing = false,
                Some(_) = beats.next(), if !beats.is_empty() => {}
                _ = heartbeat.tick(), if beats.is_empty() => beats.push(events.record(super::Event::Heartbeat)),
            }
        }
        reason
    }
}

/// Returns true on overflow. Only a read may time out. Once handed off, a line is always finished.
async fn deliver(
    stdout: Option<&mut tokio::process::ChildStdout>,
    mut left: usize,
    lines: &mut impl Lines,
    mut exited: oneshot::Receiver<Instant>,
) -> bool {
    let Some(stdout) = stdout else {
        return false;
    };
    let mut chunk = vec![0; 64 * 1024];
    let mut pending = Vec::new();
    let mut ceiling: Option<Instant> = None;
    loop {
        let size = if let Some(end) = ceiling {
            let now = Instant::now();
            if now >= end {
                break;
            }
            tokio::select! {
                biased;
                () = sleep_until(end.min(now + Duration::from_secs(2))) => break,
                size = stdout.read(&mut chunk) => size,
            }
        } else {
            tokio::select! {
                biased;
                at = &mut exited => {
                    let Ok(at) = at else { break };
                    ceiling = Some(at + Duration::from_secs(10));
                    continue;
                }
                size = stdout.read(&mut chunk) => size,
            }
        };
        let size = size.unwrap_or_default();
        if size == 0 {
            break;
        }
        if size > left {
            return true;
        }
        left -= size;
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
    if !pending.is_empty() {
        lines.line(&String::from_utf8_lossy(&pending)).await;
    }
    false
}
