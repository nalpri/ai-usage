//! A child and its descendants, ended together.

use std::io;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use rustix::io::Errno;
use rustix::process::{Pid, Signal, WaitId, WaitIdOptions, kill_process, kill_process_group, waitid};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::signal::unix::{Signal as SignalStream, SignalKind, signal};
use tokio::time::timeout;

use super::{ProcessCommand, ProcessError, session};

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
        Self::start_with_os_error(command, input, errors).map_err(|error| why_not_started(&error))
    }

    /// Like start, retaining the OS error for callers that report a symbolic error code.
    /// Never forward the OS message, which might contain private arguments.
    pub fn start_with_os_error(command: &ProcessCommand, input: Stdio, errors: Stdio) -> io::Result<Self> {
        let mut process = Command::new(&command.program);
        process.process_group(0);
        Self::spawn(process, command, input, errors)
    }

    /// The same without the terminal of this process: the group is alone in a session of its own. This program has to begin
    /// with [`session::enter`]. When the child cannot be started, its end says so: [`session::is_not_started`].
    pub fn start_session(command: &ProcessCommand, input: Stdio, errors: Stdio) -> Result<Self, ProcessError> {
        let process = session::first_step(&command.program).map_err(|_| ProcessError::Unavailable)?;
        Self::spawn(process, command, input, errors).map_err(|error| why_not_started(&error))
    }

    fn spawn(mut process: Command, command: &ProcessCommand, input: Stdio, errors: Stdio) -> io::Result<Self> {
        process
            .args(&command.arguments)
            .env_clear()
            .envs(command.environment.variables())
            .stdin(input)
            .stdout(Stdio::piped())
            .stderr(errors)
            .kill_on_drop(true);
        if let Some(directory) = &command.directory {
            process.current_dir(directory);
        }
        // Before the child exists, so that its end cannot be missed.
        // A missing signal handler is an unavailable supervisor, never a refused executable.
        let child_ends = signal(SignalKind::child()).map_err(|_| io::Error::from(io::ErrorKind::Other))?;
        let child = process.spawn()?;
        let leader = child.id().and_then(|id| i32::try_from(id).ok()).and_then(Pid::from_raw);
        Ok(Self {
            child,
            leader,
            child_ends,
        })
    }

    /// The group leader, until reaped.
    pub fn pid(&self) -> Option<u32> {
        self.child.id()
    }

    pub fn take_input(&mut self) -> Option<ChildStdin> {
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
    pub(super) async fn end(mut self, leaves_within: Duration, terminates_within: Duration) -> bool {
        if timeout(leaves_within, self.ended()).await.is_err() {
            self.signal(Signal::TERM);
            // Killed below, whether or not it took the hint.
            let _is_on_time = timeout(terminates_within, self.ended()).await.is_ok();
        }
        self.kill().await.is_some()
    }

    /// Kills the group, reaps the child and tells how it ended. `None` when somebody else reaped it.
    pub async fn kill(mut self) -> Option<ExitStatus> {
        self.signal(Signal::KILL);
        let status = self.child.wait().await;
        self.leader = None;
        status.ok()
    }

    pub(super) fn has_ended(&self) -> bool {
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
        let Some(leader) = self.leader else {
            return;
        };
        if kill_process_group(leader, signal).is_err() {
            // The first step of a session leads no group yet, and is alone. It can still make one and start others until
            // the signal is there, so they get it as well.
            self.tell(signal);
            let _delivered = kill_process_group(leader, signal);
        }
    }
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        self.signal(Signal::KILL);
    }
}

/// A program that is not there, that this user may not run, or that the system has no process for now is unavailable.
/// After every other error the program is there, and was not started.
fn why_not_started(error: &io::Error) -> ProcessError {
    match Errno::from_io_error(error) {
        None | Some(Errno::ACCESS | Errno::AGAIN | Errno::NOENT) => ProcessError::Unavailable,
        Some(_) => ProcessError::Refused,
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a child that cannot be started fails the test")]
mod tests {
    use std::os::unix::process::ExitStatusExt as _;

    use super::super::environment::Environment;
    use super::*;

    /// An installed client must not be called missing because this program has too many files open.
    #[test]
    fn a_program_is_unavailable_only_when_its_file_or_a_process_is_missing() {
        let why = |error: Errno| why_not_started(&error.into());
        for error in [Errno::ACCESS, Errno::AGAIN, Errno::NOENT] {
            assert_eq!(why(error), ProcessError::Unavailable, "{error}");
        }
        for error in [Errno::MFILE, Errno::NFILE, Errno::NOEXEC, Errno::TXTBSY] {
            assert_eq!(why(error), ProcessError::Refused, "{error}");
        }
    }

    /// The first step of a session is like this for a moment.
    #[tokio::test]
    async fn a_child_that_leads_no_group_yet_is_killed_too() {
        let command = ProcessCommand {
            program: "/bin/sh".into(),
            arguments: vec!["-c".to_owned(), "read -r _".to_owned()],
            directory: None,
            environment: Environment::of_this_process(),
        };
        let process = Command::new(&command.program);
        let group = ProcessGroup::spawn(process, &command, Stdio::piped(), Stdio::null()).unwrap();
        let ended = timeout(Duration::from_secs(10), group.kill()).await.unwrap();
        assert_eq!(ended.unwrap().signal(), Some(Signal::KILL.as_raw()));
    }
}
