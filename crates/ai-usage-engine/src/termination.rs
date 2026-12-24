//! How the engine is told to stop. The first signal stops it in order. The second one ends it at once, for an operator
//! who will not wait: the next start then recovers what was left.

use std::io;

use tokio::signal::unix::{SignalKind, signal};
use tokio_util::sync::CancellationToken;

use crate::report;

/// What a shell reports for a process that a signal ended.
const INTERRUPTED: u8 = 128 + 2;
const TERMINATED: u8 = 128 + 15;

/// The code of the second signal. This ends only when there was one.
pub(crate) async fn watch(stopping: CancellationToken) -> io::Result<u8> {
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut terminate = signal(SignalKind::terminate())?;
    let mut next = async || {
        tokio::select! {
            _ = interrupt.recv() => INTERRUPTED,
            _ = terminate.recv() => TERMINATED,
        }
    };
    next().await;
    stopping.cancel();
    let code = next().await;
    report::line("Usage engine forced shutdown before cleanup was confirmed.");
    Ok(code)
}
