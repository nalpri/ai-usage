//! The process a file of the lease belongs to, and whether it still runs.

use rustix::io::Errno;
use rustix::process::{Pid, test_kill_process};

/// The largest integer JavaScript reads exactly. A process id past it was not written by an engine.
pub(super) const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The process that made a file, as the name or the content of the file says.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Owner {
    pub(super) pid: u64,
    /// When the process started, in the unit of the host. `None` when it could not be read.
    pub(super) start: Option<String>,
}

impl Owner {
    pub(super) fn current() -> Self {
        let pid = u64::from(std::process::id());
        Self {
            pid,
            start: start_of(pid),
        }
    }

    /// Whether the owner may still run. It is dead when no process has its id, or when the one that has it started at
    /// another time. An owner that cannot be proven dead is taken for a live one, for as long as that lasts.
    pub(super) fn is_live(&self) -> bool {
        is_running(self.pid)
            && match (&self.start, start_of(self.pid)) {
                (Some(recorded), Some(current)) => *recorded == current,
                (None, _) | (_, None) => true,
            }
    }
}

fn is_running(pid: u64) -> bool {
    match i32::try_from(pid).ok().and_then(Pid::from_raw) {
        Some(pid) => test_kill_process(pid) != Err(Errno::SRCH),
        None => true,
    }
}

pub(super) fn is_start(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

/// Field 22 of `/proc/<pid>/stat`: clock ticks between the start of the host and that of the process.
#[cfg(target_os = "linux")]
fn start_of(pid: u64) -> Option<String> {
    let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
    start_in_stat(&String::from_utf8_lossy(&stat))
}

#[cfg(any(target_os = "linux", test))]
fn start_in_stat(stat: &str) -> Option<String> {
    // The name of the command comes before, in parentheses, and may hold anything.
    let (_, fields) = stat.rsplit_once(')')?;
    let start = fields.split_whitespace().nth(19)?;
    is_start(start).then(|| start.to_owned())
}

/// The start of the process to the second, as `YYYYMMDDHHMMSS`.
#[cfg(target_os = "macos")]
fn start_of(pid: u64) -> Option<String> {
    let output = std::process::Command::new("/bin/ps")
        .args(["-o", "lstart=", "-p", &pid.to_string()])
        .env("LC_ALL", "C")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()
        .filter(|output| output.status.success())?;
    start_in_ps(std::str::from_utf8(&output.stdout).ok()?)
}

/// Reads `Wed Jul 15 10:00:00 2026`.
#[cfg(any(target_os = "macos", test))]
fn start_in_ps(output: &str) -> Option<String> {
    let mut words = output.split_whitespace();
    let mut next = || words.next();
    let (_week_day, month, day, time, year) = (next()?, next()?, next()?, next()?, next()?);
    if next().is_some() || day.starts_with('0') {
        return None;
    }
    let started = jiff::civil::DateTime::strptime("%b %d %H:%M:%S %Y", format!("{month} {day} {time} {year}")).ok()?;
    Some(started.strftime("%Y%m%d%H%M%S").to_string())
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn start_of(_pid: u64) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_runs_and_started_once() {
        let owner = Owner::current();
        assert!(owner.start.is_some());
        assert!(owner.is_live());
        let reused = Owner {
            start: Some("1".to_owned()),
            ..owner.clone()
        };
        assert!(!reused.is_live());
        assert!(Owner { start: None, ..owner }.is_live());
    }

    #[test]
    fn an_id_that_no_process_has_is_dead_and_an_impossible_one_is_not_proven_so() {
        let dead = |pid| !Owner { pid, start: None }.is_live();
        assert!(dead(u64::try_from(i32::MAX).unwrap()));
        assert!(!dead(MAX_SAFE_INTEGER));
        assert!(!dead(0));
    }

    #[test]
    fn the_start_is_found_after_any_command_name() {
        let fields = "S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 987654 20 21";
        assert_eq!(
            start_in_stat(&format!("42 (a) b (c)) {fields}")).as_deref(),
            Some("987654")
        );
        assert_eq!(start_in_stat("42 (short) S 1 2"), None);
    }

    #[test]
    fn the_start_is_read_from_the_process_list_of_a_mac() {
        assert_eq!(
            start_in_ps("Wed Jul  5 09:08:07 2026    \n").as_deref(),
            Some("20260705090807")
        );
        assert_eq!(start_in_ps("mer. 15 juil. 10:00:00 2026"), None);
        assert_eq!(start_in_ps(""), None);
    }
}
