//! A program in a session of its own, which has no terminal: one that asks for it is told so at once. In a session with a
//! terminal, a process of another group than the one in front is stopped when it touches it, and nobody has it go on.
//!
//! Only a process that leads no group can make a session, and the standard library does not offer it for a child yet. So
//! this program starts itself under another name, and that process makes the session before it becomes the program that
//! was asked for. Its number stays the same.

use std::convert::Infallible;
use std::io;
use std::os::unix::process::CommandExt as _;
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

/// What this program is called when it is only the first step of another one. Its arguments are the other one's, after
/// the file.
const FIRST_STEP: &str = "ai-usage-session";
/// How the first step ends when it cannot become the other program. `env` and `timeout` use the same.
const NOT_STARTED: u8 = 125;

/// Has a shell hang itself up: `$$` is its own number. What a program ignores when it starts is ignored by what it starts
/// too, so the shell only comes to its second command when this process was started with the signal ignored.
const HANG_UP: &str = "kill -s HUP $$; exit 0";
/// Far longer than a shell takes for that.
const LONGEST_HANG_UP: Duration = Duration::from_secs(5);
/// How long until it is looked at again.
const LOOK_AGAIN: Duration = Duration::from_millis(2);

/// Belongs at the very beginning of a program that calls [`super::group::ProcessGroup::start_session`]. Does not return
/// in the first step of another program, unless that one cannot be started.
pub fn enter() -> Option<ExitCode> {
    let mut arguments = std::env::args_os();
    if arguments.next()? != FIRST_STEP {
        return None;
    }
    // Whoever started it knows the program, and is told by this code alone.
    let Err(_reason) = become_program(arguments);
    Some(ExitCode::from(NOT_STARTED))
}

fn become_program(mut command: std::env::ArgsOs) -> io::Result<Infallible> {
    let program = command.next().ok_or(io::ErrorKind::InvalidInput)?;
    rustix::process::setsid()?;
    Err(Command::new(program).args(command).exec())
}

/// Whether this is the end of a first step that could not become the other program.
pub fn is_not_started(status: std::process::ExitStatus) -> bool {
    status.code() == Some(i32::from(NOT_STARTED))
}

/// Whether this process was started with `SIGHUP` ignored, as `nohup` does: it goes on once its terminal is closed. Has to
/// be asked before the signal gets a handler, which takes the place of that.
pub fn is_hang_up_ignored() -> bool {
    // Only Linux tells. Elsewhere it has to be tried.
    ignored_signals().map_or_else(|| is_shell_done(HANG_UP, LONGEST_HANG_UP), |signals| signals & 1 == 1)
}

/// One bit for each signal, from the first one. `None` where the system does not tell.
fn ignored_signals() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let signals = status.lines().find_map(|line| line.strip_prefix("SigIgn:"))?;
    u64::from_str_radix(signals.trim(), 16).ok()
}

/// Whether a shell ends this script in time, and says that all went well.
fn is_shell_done(script: &str, within: Duration) -> bool {
    let mut shell = Command::new("/bin/sh");
    shell.args(["-c", script]).env_clear();
    shell.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let Ok(mut shell) = shell.spawn() else {
        return false;
    };
    let given_up_at = Instant::now() + within;
    loop {
        match shell.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < given_up_at => sleep(LOOK_AGAIN),
            Ok(None) => break,
            // Somebody else has its end, so its number may be the one of another process by now.
            Err(_) => return false,
        }
    }
    // It was not reaped, so this is still the one that was started.
    drop(shell.kill());
    drop(shell.wait());
    false
}

/// The first step of the program. The arguments of that one follow.
pub(super) fn first_step(program: &Path) -> io::Result<tokio::process::Command> {
    let mut command = tokio::process::Command::new(std::env::current_exe()?);
    command.arg0(FIRST_STEP).arg(program);
    Ok(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tells this test that it was started by itself, and what it has to find.
    const EXPECTED: &str = "AI_USAGE_TEST_IS_HANG_UP_IGNORED";

    /// What a process ignores when it starts is decided by whoever starts it, so this test starts itself again.
    #[test]
    fn a_shell_finds_out_whether_a_hang_up_is_ignored() {
        if let Some(expected) = std::env::var_os(EXPECTED) {
            let expected = expected == "true";
            assert_eq!(is_shell_done(HANG_UP, LONGEST_HANG_UP), expected);
            assert_eq!(is_hang_up_ignored(), expected);
            return;
        }
        for (ignore, expected) in [("trap '' HUP; ", "true"), ("", "false")] {
            let mut again = Command::new("/bin/sh");
            again.args(["-c", &format!("{ignore}exec \"$0\" \"$@\"")]);
            again.arg(std::env::current_exe().unwrap());
            again.args([
                "--exact",
                "process::session::tests::a_shell_finds_out_whether_a_hang_up_is_ignored",
            ]);
            let output = again.env(EXPECTED, expected).output().unwrap();
            let said = String::from_utf8_lossy(&output.stdout);
            assert!(output.status.success() && said.contains("1 passed"), "{said}");
        }
    }

    #[test]
    fn a_shell_that_does_something_else_is_not_done() {
        for script in ["exit 3", "kill -s KILL $$", "exit 0 0 0 (", "kill -s STOP $$"] {
            let begun = Instant::now();
            assert!(!is_shell_done(script, Duration::from_millis(300)), "{script}");
            assert!(begun.elapsed() < LONGEST_HANG_UP, "{script}");
        }
        assert!(is_shell_done("exit 0", LONGEST_HANG_UP));
    }
}
