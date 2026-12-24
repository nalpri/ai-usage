//! How the engine is told to stop. The first signal stops it in order. The second one ends it at once, for an operator
//! who will not wait: the next start then recovers what was left.

use std::io;

use tokio::signal::unix::{Signal, SignalKind, signal};
use tokio_util::sync::CancellationToken;

use crate::report;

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

    /// Cancels `stopping` at the first signal, and gives the code to end with at the second one.
    pub(crate) async fn watch(mut self, stopping: CancellationToken) -> u8 {
        self.next().await;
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
