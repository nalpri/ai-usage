//! How the engine is told to stop. The first signal stops it in order. The second one ends it at once, for an operator
//! who will not wait: the next start then recovers what was left.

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
    set_parent_process_death_signal(Some(Signal::TERM))?;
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
    terminate: Signal,
}

impl Signals {
    /// From here on a signal ends the process only as `watch` says.
    pub(crate) fn listen() -> io::Result<Self> {
        Ok(Self {
            interrupt: signal(SignalKind::interrupt())?,
            terminate: signal(SignalKind::terminate())?,
        })
    }

    /// Cancels `stopping` at the first signal and keeps its code. Returns the code of the second one.
    pub(crate) async fn watch(mut self, stopping: CancellationToken, first: &Cell<Option<u8>>) -> u8 {
        first.set(Some(self.next().await));
        stopping.cancel();
        let code = self.next().await;
        report::line("Usage engine forced shutdown before cleanup was confirmed.");
        code
    }

    async fn next(&mut self) -> u8 {
        tokio::select! {
            _ = self.interrupt.recv() => INTERRUPTED,
            _ = self.terminate.recv() => TERMINATED,
        }
    }
}
