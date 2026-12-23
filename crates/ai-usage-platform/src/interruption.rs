//! Moments at which the verification harness kills the process, to see what an interrupted write leaves behind.

/// A moment that matters to recovery. The harness names them in `tools/verification/replay/adapter.ts`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InterruptionPoint {
    /// In the transaction that imports quota observations, once their checkpoints are written.
    QuotaImport,
    /// In the transaction that publishes a report, once the current pointer has moved.
    Publication,
}

/// Marks a moment. A verification build that was told to stop there says so on standard error and ends itself with
/// SIGKILL, so no destructor, handler or flush runs. A production build does nothing.
#[cfg(not(feature = "verification"))]
#[inline]
pub fn interruption_point(_point: InterruptionPoint, _is_transaction_open: impl FnOnce() -> bool) {}

/// Marks a moment. A verification build that was told to stop there says so on standard error and ends itself with
/// SIGKILL, so no destructor, handler or flush runs. A production build does nothing.
#[cfg(feature = "verification")]
pub fn interruption_point(point: InterruptionPoint, is_transaction_open: impl FnOnce() -> bool) {
    use std::io::Write as _;

    use rustix::process::{Signal, getpid, kill_process};

    const VARIABLE: &str = "VERIFICATION_INTERRUPTION";
    let name = match point {
        InterruptionPoint::QuotaImport => "quota-import",
        InterruptionPoint::Publication => "publication",
    };
    if std::env::var_os(VARIABLE).is_none_or(|requested| requested != name) {
        return;
    }
    let line = format!("interrupted at {name}, transaction open: {}\n", is_transaction_open());
    let written = std::io::stderr().write_all(line.as_bytes());
    if written.is_err() || kill_process(getpid(), Signal::KILL).is_err() {
        // The harness must not take the rest of the write for an interrupted one.
        std::process::abort();
    }
    // The signal ends every thread. This one only has to do nothing more until then.
    loop {
        std::thread::park();
    }
}
