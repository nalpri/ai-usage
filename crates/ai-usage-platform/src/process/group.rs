//! A child and its descendants, ended together.

use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use rustix::io::Errno;
use rustix::process::{Pid, Signal, WaitId, WaitIdOptions, kill_process, kill_process_group, waitid};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::signal::unix::{Signal as SignalStream, SignalKind, signal};
use tokio::time::timeout;

use super::{ProcessCommand, ProcessError};

/// A child that leads its own process group. Dropped before its end, it takes the group with it.
///
/// The number of a group is the one of its leader, and the system may give it to another process once the leader is
/// reaped and nobody else is left. So the child is only reaped after the last signal: [`ProcessGroup::ended`] leaves it
/// as it is, and [`ProcessGroup::kill`] reaps it.
pub struct ProcessGroup {
    child: Child,
    /// `None` once the child is reaped.
    leader: Option<Pid>,
    /// Tells that some child of this process ended, not which one.
    child_ends: SignalStream,
}

impl ProcessGroup {
    /// Starts the program with its output open. The other two are up to the caller.
    pub fn start(command: &ProcessCommand, input: Stdio, errors: Stdio) -> Result<Self, ProcessError> {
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
        // Before the child exists, so that its end cannot be missed.
        let child_ends = signal(SignalKind::child()).map_err(|_| ProcessError::Unavailable)?;
        let child = process.spawn().map_err(|_| ProcessError::Unavailable)?;
        let leader = child.id().and_then(|id| i32::try_from(id).ok()).and_then(Pid::from_raw);
        Ok(Self {
            child,
            leader,
            child_ends,
        })
    }

    pub(super) fn take_input(&mut self) -> Option<ChildStdin> {
        self.child.stdin.take()
    }

    pub fn take_output(&mut self) -> Option<ChildStdout> {
        self.child.stdout.take()
    }

    pub fn take_errors(&mut self) -> Option<ChildStderr> {
        self.child.stderr.take()
    }

    /// Waits until the child itself ended, and does not reap it. It may be asked again, and a wait that is dropped loses
    /// nothing.
    pub async fn ended(&mut self) {
        while !self.has_ended() {
            self.child_ends.recv().await;
        }
    }

    /// Waits this long for the child to end by itself, asks the group to end and waits this long again, then kills what
    /// is left of it and reaps the child.
    pub(super) async fn end(mut self, leaves_within: Duration, terminates_within: Duration) {
        if timeout(leaves_within, self.ended()).await.is_err() {
            self.signal(Signal::TERM);
            // Killed below, whether or not it took the hint.
            let _is_on_time = timeout(terminates_within, self.ended()).await.is_ok();
        }
        self.kill().await;
    }

    /// Kills the group, reaps the child and tells how it ended. `None` when somebody else reaped it.
    pub async fn kill(mut self) -> Option<ExitStatus> {
        self.signal(Signal::KILL);
        let status = self.child.wait().await;
        self.leader = None;
        status.ok()
    }

    fn has_ended(&self) -> bool {
        let Some(leader) = self.leader else {
            return true;
        };
        let options = WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT;
        loop {
            match waitid(WaitId::Pid(leader), options) {
                Ok(status) => return status.is_some(),
                Err(Errno::INTR) => {}
                // There is no such child to wait for any more.
                Err(_) => return true,
            }
        }
    }

    /// Signals the child alone, which then has what it started end in order.
    pub fn tell(&self, signal: Signal) {
        if let Some(leader) = self.leader {
            // The one failure is that it is gone.
            let _delivered = kill_process(leader, signal);
        }
    }

    /// Signals the child and all that it started.
    pub fn signal(&self, signal: Signal) {
        if let Some(leader) = self.leader {
            // The one failure is that nobody is left to take it.
            let _delivered = kill_process_group(leader, signal);
        }
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        self.signal(Signal::KILL);
    }
}
