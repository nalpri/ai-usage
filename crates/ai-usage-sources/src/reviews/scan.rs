//! Evidence only. Never signal or adopt a process found in a listing.

use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_platform::process::{
    ProcessCommand,
    bounded::{ProcessLimits, run},
    environment::Environment,
};
use serde::Serialize;
use std::{path::Path, time::Duration};
use tokio::io::AsyncReadExt as _;
use tokio_util::sync::CancellationToken;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ProcessScan {
    Found { pids: Vec<u32> },
    Absent,
    Unavailable { reason: String },
}

struct Listing<'a> {
    marker: &'a str,
    token: String,
    self_pid: u32,
    saw_self: bool,
    pids: Vec<u32>,
}
impl<'a> Listing<'a> {
    fn new(marker: &'a str, self_pid: u32) -> Self {
        Self {
            marker,
            token: delegation_token(marker),
            self_pid,
            saw_self: false,
            pids: Vec::new(),
        }
    }
    fn row<'s>(&mut self, pid: u32, args: impl Iterator<Item = &'s str>) {
        self.saw_self |= pid == self.self_pid;
        let mut flag = false;
        for arg in args {
            if (flag && arg == self.marker) || arg.contains(&self.token) {
                self.pids.push(pid);
                break;
            }
            flag = arg == "--session-id";
        }
    }
    fn conclude(self, source: &str) -> ProcessScan {
        if !self.pids.is_empty() {
            ProcessScan::Found { pids: self.pids }
        } else if self.saw_self {
            ProcessScan::Absent
        } else {
            ProcessScan::Unavailable {
                reason: format!("{source} does not show this engine's own process, so it cannot prove an absence"),
            }
        }
    }
}

const BYTES: usize = 16 * 1024 * 1024;
pub(super) async fn proc_table(root: &Path, marker: &str, self_pid: u32) -> Option<ProcessScan> {
    let mut entries = tokio::fs::read_dir(root).await.ok()?;
    let mut listing = Listing::new(marker, self_pid);
    let mut remaining = BYTES;
    while let Some(entry) = entries.next_entry().await.ok()? {
        let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Ok(file) = tokio::fs::File::open(entry.path().join("cmdline")).await else {
            continue;
        };
        let mut bytes = Vec::new();
        if file
            .take(u64::try_from(remaining + 1).ok()?)
            .read_to_end(&mut bytes)
            .await
            .is_err()
        {
            continue;
        }
        remaining = remaining.checked_sub(bytes.len())?;
        listing.row(pid, String::from_utf8_lossy(&bytes).split('\0'));
    }
    Some(listing.conclude("/proc"))
}

pub(super) async fn ps(env: &Environment, marker: &str, self_pid: u32) -> ProcessScan {
    let unavailable = || {
        let platform = if cfg!(target_os = "macos") {
            "darwin"
        } else {
            std::env::consts::OS
        };
        ProcessScan::Unavailable {
            reason: format!("no readable process table on {platform} (ps: BoundedProcessError)"),
        }
    };
    let Some(program) = env.find("ps") else {
        return unavailable();
    };
    let command = ProcessCommand {
        program,
        arguments: ["-axww", "-o", "pid=,command="].map(str::to_owned).to_vec(),
        directory: None,
        environment: env.bounded(),
    };
    let limits = ProcessLimits {
        output_bytes: BYTES,
        time: Duration::from_secs(5),
    };
    let Ok(answer) = run(&command, limits, &CancellationToken::new(), |_| None::<()>).await else {
        return unavailable();
    };
    let mut listing = Listing::new(marker, self_pid);
    for line in answer.output.lines() {
        if let Some((pid, args)) = line.trim_start().split_once(char::is_whitespace)
            && let Ok(pid) = pid.parse()
        {
            listing.row(pid, args.split_whitespace());
        }
    }
    listing.conclude("ps")
}

/// Only a Claude review carries its marker in argv. A Codex app-server never does.
pub async fn find_processes(harness: ExecutorHarness, marker: &str, env: &Environment) -> ProcessScan {
    if harness == ExecutorHarness::Codex || marker.is_empty() {
        return ProcessScan::Unavailable {
            reason:
                "no independently verifiable process marker is available for this harness; the target stays reserved"
                    .into(),
        };
    }
    marked_processes(marker, env).await
}

pub(super) fn delegation_token(marker: &str) -> String {
    format!("ai-usage-delegation-{marker}")
}

pub(super) async fn marked_processes(marker: &str, env: &Environment) -> ProcessScan {
    let pid = std::process::id();
    if cfg!(target_os = "linux")
        && let Ok(Some(found)) =
            tokio::time::timeout(Duration::from_secs(5), proc_table(Path::new("/proc"), marker, pid)).await
    {
        return found;
    }
    ps(env, marker, pid).await
}
