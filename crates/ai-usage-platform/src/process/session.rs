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
use std::process::ExitCode;

/// What this program is called when it is only the first step of another one. Its arguments are the other one's, after
/// the file.
const FIRST_STEP: &str = "ai-usage-session";
/// How the first step ends when it cannot become the other program. `env` and `timeout` use the same.
const NOT_STARTED: u8 = 125;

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
    Err(std::process::Command::new(program).args(command).exec())
}

/// Whether this is the end of a first step that could not become the other program.
pub fn is_not_started(status: std::process::ExitStatus) -> bool {
    status.code() == Some(i32::from(NOT_STARTED))
}

/// Whether this process was started with `SIGHUP` ignored, as `nohup` does: it goes on once its terminal is closed. Only
/// Linux tells.
pub fn is_hang_up_ignored() -> bool {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let ignored = status.lines().find_map(|line| line.strip_prefix("SigIgn:"));
    // One bit for each signal, from the first one, in hexadecimal.
    ignored
        .and_then(|signals| u64::from_str_radix(signals.trim(), 16).ok())
        .is_some_and(|signals| signals & 1 == 1)
}

/// The first step of the program. The arguments of that one follow.
pub(super) fn first_step(program: &Path) -> io::Result<tokio::process::Command> {
    let mut command = tokio::process::Command::new(std::env::current_exe()?);
    command.arg0(FIRST_STEP).arg(program);
    Ok(command)
}
