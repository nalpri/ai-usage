//! How the engine is told to stop. The first signal stops it in order. The second one ends it at once, for an operator
//! who will not wait: the next start then recovers what was left.
//!
//! The end of the program that started it stops it too, but it is no second signal. A Ctrl-C in a terminal reaches both of
//! them, and one of them ends first.

use std::cell::Cell;
use std::io;

use tokio::signal::unix::{Signal, SignalKind, signal};
use tokio_util::sync::CancellationToken;

use crate::report;

/// Has this process told to stop when the one that started it ends, so that nothing goes on for nobody. `false` when that
/// one ended meanwhile.
///
/// The host watches the thread that started this process, not only the process of that thread.
#[cfg(target_os = "linux")]
pub(crate) fn end_with_parent() -> io::Result<bool> {
    use rustix::process::{Signal, getppid, set_parent_process_death_signal};

    let parent = getppid();
    // One that nobody else sends. Until it is listened to, it ends this process like the others.
    set_parent_process_death_signal(Some(Signal::USR2))?;
    Ok(getppid() == parent)
}

/// Elsewhere the host has no such signal.
#[cfg(not(target_os = "linux"))]
pub(crate) fn end_with_parent() -> io::Result<bool> {
    Ok(true)
}

/// What a shell reports for a process that a signal ended.
const INTERRUPTED: u8 = 128 + 2;
const TERMINATED: u8 = 128 + 15;

pub(crate) struct Signals {
    interrupt: Signal,
    orphaned: Signal,
    terminate: Signal,
}

impl Signals {
    /// From here on a signal ends the process only as `watch` says.
    pub(crate) fn listen() -> io::Result<Self> {
        Ok(Self {
            interrupt: signal(SignalKind::interrupt())?,
            orphaned: signal(SignalKind::user_defined2())?,
            terminate: signal(SignalKind::terminate())?,
        })
    }

    /// Cancels `stopping` at the first signal and keeps its code. Returns the code of the second one that somebody sent.
    pub(crate) async fn watch(mut self, stopping: CancellationToken, first: &Cell<Option<u8>>) -> u8 {
        let mut was_asked = false;
        loop {
            let (code, is_asked) = tokio::select! {
                _ = self.interrupt.recv() => (INTERRUPTED, true),
                _ = self.terminate.recv() => (TERMINATED, true),
                _ = self.orphaned.recv() => (TERMINATED, false),
            };
            if first.get().is_none() {
                first.set(Some(code));
                stopping.cancel();
            }
            if is_asked && std::mem::replace(&mut was_asked, true) {
                report::line("Usage engine forced shutdown before cleanup was confirmed.");
                return code;
            }
        }
    }
}
