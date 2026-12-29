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
use std::{
    ffi::OsStr, os::unix::process::ExitStatusExt as _, pin::pin, process::Stdio, sync::LazyLock, time::Duration,
};
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    time::{Instant, interval_at, sleep_until},
};
use tokio_util::sync::CancellationToken;

use super::{LaunchError, Limits, ProbeFailure, milliseconds};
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
        return Err(if codex {
            LaunchError::AppServer
        } else {
            LaunchError::ExecutableInvalid(named.to_string_lossy().into_owned())
        });
    }
    let program = if !codex && std::path::Path::new(named).is_absolute() {
        named.into()
    } else {
        env.find(named).ok_or_else(|| {
            if codex {
                LaunchError::AppServer
            } else {
                LaunchError::ExecutableMissing(named.to_string_lossy().into_owned())
            }
        })?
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
    static VERSION: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(\d+\.\d+\.\d+)(?-u:\b)"));
    VERSION.captures(text).and_then(|c| c.get(1)).map(|m| m.as_str())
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
}

/// Tells a line while a beat is being recorded. The two may wait for the same writer, so neither can hold the other up.
async fn tell(lines: &mut impl Lines, line: &[u8], beats: &mut FuturesUnordered<impl Future<Output = bool>>) {
    let text = String::from_utf8_lossy(line);
    let mut told = pin!(lines.line(&text));
    loop {
        tokio::select! {
            biased;
            () = &mut told => return,
            Some(_) = beats.next(), if !beats.is_empty() => {}
        }
    }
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
        let mut beats = FuturesUnordered::new();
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
                Some(_) = beats.next(), if !beats.is_empty() => continue,
                _ = heartbeat.tick(), if beats.is_empty() && exited.is_none() && reason.is_none() => {
                    beats.push(events.record(super::Event::Heartbeat));
                    continue;
                }
                size = read, if reading => size,
            };
            if size == 0 {
                if !pending.is_empty() {
                    tell(lines, &pending, &mut beats).await;
                    pending.clear();
                }
                reading = false;
                continue;
            }
            if size > left {
                pending.clear();
                if exited.is_none() {
                    reason.get_or_insert(Stop::Overflow);
                }
                break;
            }
            left -= size;
            for part in chunk.get(..size).unwrap_or_default().split_inclusive(|b| *b == b'\n') {
                if let Some(last) = part.strip_suffix(b"\n") {
                    pending.extend_from_slice(last);
                    tell(lines, &pending, &mut beats).await;
                    pending.clear();
                } else {
                    pending.extend_from_slice(part);
                }
            }
            if let Some(at) = exited {
                deadline = (at + Duration::from_secs(10)).min(Instant::now() + Duration::from_secs(2));
            }
        }
        let status = self.group.kill().await;
        let exit_code = status.and_then(|s| s.code().or_else(|| s.signal().map(|n| 128 + n)));
        // The idle limit only bounds a read. An unterminated line already received is still owed.
        if !pending.is_empty() {
            tell(lines, &pending, &mut beats).await;
        }
        End {
            exit_code,
            stop: reason,
            wall_ms: milliseconds(self.started.elapsed()),
        }
    }
}
