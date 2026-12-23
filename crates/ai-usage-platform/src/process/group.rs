//! A child and its descendants, ended together.

use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use rustix::process::{Pid, Signal, kill_process_group};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

use super::{ProcessCommand, ProcessError};

/// A child that leads its own process group. Dropped before its end, it takes the group with it.
pub(super) struct ProcessGroup {
    child: Child,
    /// `None` once the group is known to be gone.
    leader: Option<Pid>,
}

impl ProcessGroup {
    /// Starts the program with its output open. The other two are up to the caller.
    pub(super) fn start(command: &ProcessCommand, input: Stdio, errors: Stdio) -> Result<Self, ProcessError> {
        let mut process = Command::new(&command.program);
        process
            .args(&command.arguments)
            .env_clear()
            .envs(command.environment.variables())
            .stdin(input)
            .stdout(Stdio::piped())
            .stderr(errors)
            .process_group(0)
            .kill_on_drop(true);
        if let Some(directory) = &command.directory {
            process.current_dir(directory);
        }
        let child = process.spawn().map_err(|_| ProcessError::Unavailable)?;
        let leader = child.id().and_then(|id| i32::try_from(id).ok()).and_then(Pid::from_raw);
        Ok(Self { child, leader })
    }

    pub(super) fn take_input(&mut self) -> Option<ChildStdin> {
        self.child.stdin.take()
    }

    pub(super) fn take_output(&mut self) -> Option<ChildStdout> {
        self.child.stdout.take()
    }

    pub(super) fn take_errors(&mut self) -> Option<ChildStderr> {
        self.child.stderr.take()
    }

    /// Waits for the child itself. It may be asked again, and a wait that is dropped loses nothing.
    pub(super) async fn wait(&mut self) -> Result<ExitStatus, ProcessError> {
        self.child.wait().await.map_err(|_| ProcessError::Closed)
    }

    /// Waits this long for the child to end by itself, asks the group to end and waits this long again, then kills what
    /// is left of it and reaps the child.
    pub(super) async fn end(mut self, leaves_within: Duration, terminates_within: Duration) {
        let has_left = timeout(leaves_within, self.child.wait()).await.is_ok();
        if !has_left {
            self.signal(Signal::TERM);
            // Killed below, whether or not it took the hint.
            let _is_on_time = timeout(terminates_within, self.child.wait()).await.is_ok();
        }
        self.kill().await;
    }

    /// Kills the group and reaps the child.
    pub(super) async fn kill(mut self) {
        self.signal(Signal::KILL);
        // An error says that somebody else reaped it.
        let _reaped = self.child.wait().await;
        self.leader = None;
    }

    /// The number of the leader is not given to another process as long as the group has a member. When nobody is left,
    /// the child was reaped just before and the number is free again, but the system gives out all the others first.
    fn signal(&self, signal: Signal) {
        if let Some(leader) = self.leader {
            // The one failure is that nobody is left.
            let _delivered = kill_process_group(leader, signal);
        }
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        self.signal(Signal::KILL);
    }
}
