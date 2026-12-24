//! How the engine is told to stop. The first signal stops it in order. The second one ends it at once, for an operator
//! who will not wait: the next start then recovers what was left.
//!
//! The end of the program that started it stops it too, but it is no second signal. A Ctrl-C in a terminal reaches both of
//! them, and one of them ends first.

use std::cell::Cell;
use std::io;

use rustix::process::{Pid, getppid};
use tokio::signal::unix::{Signal, SignalKind, signal};
use tokio_util::sync::CancellationToken;

use crate::report;

/// The program that started this one.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Parent(Option<Pid>);

impl Parent {
    /// The host gives this process another parent then.
    fn has_ended(self) -> bool {
        getppid() != self.0
    }
}

/// Has this process told to stop when the one that started it ends, so that nothing goes on for nobody. `None` when that
/// one ended meanwhile. Only Linux has such a signal.
pub(crate) fn end_with_parent() -> io::Result<Option<Parent>> {
    let parent = Parent(getppid());
    // One that hardly anybody else sends. Until it is listened to, it ends this process like the others.
    #[cfg(target_os = "linux")]
    rustix::process::set_parent_process_death_signal(Some(rustix::process::Signal::USR2))?;
    Ok((!parent.has_ended()).then_some(parent))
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
    /// From here on a signal ends the process only as `watch` says. A write past the largest file that the process may
    /// have fails like any other write.
    pub(crate) fn listen() -> io::Result<Self> {
        drop(signal(SignalKind::from_raw(rustix::process::Signal::XFSZ.as_raw()))?);
        Ok(Self {
            interrupt: signal(SignalKind::interrupt())?,
            orphaned: signal(SignalKind::user_defined2())?,
            terminate: signal(SignalKind::terminate())?,
        })
    }

    /// Cancels `stopping` at the first signal and keeps its code. Returns the code of the second one that somebody sent.
    /// `parent` is the program that this one ends with, when it does.
    pub(crate) async fn watch(
        mut self,
        parent: Option<Parent>,
        stopping: CancellationToken,
        first: &Cell<Option<u8>>,
    ) -> u8 {
        let mut was_asked = false;
        loop {
            let (code, is_asked) = tokio::select! {
                _ = self.interrupt.recv() => (INTERRUPTED, true),
                _ = self.terminate.recv() => (TERMINATED, true),
                _ = self.orphaned.recv() => (TERMINATED, false),
            };
            // The host also tells the end of the thread that started this process, and anybody can send the signal.
            if !is_asked && !parent.is_some_and(Parent::has_ended) {
                continue;
            }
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
