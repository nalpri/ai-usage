//! How the engine is told to stop. The first signal stops it in order. The second one is for an operator who will not
//! wait: the clients are killed, the engine ends, and the next start recovers what was left.
//!
//! The end of the program that started it stops it too, and so does the end of its terminal, but neither is somebody who
//! insists. A Ctrl-C in a terminal reaches both programs, and one of them ends first. A terminal that is closed is often
//! told of twice, by the host and by the shell, and whoever started the engine there can then ask it to stop as well. So
//! what somebody sends after that is a first signal: the engine goes on to stop in order, and only the next one ends it.

use std::cell::Cell;
use std::io;

use ai_usage_platform::process::session;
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
const HUNG_UP: u8 = 128 + 1;
const INTERRUPTED: u8 = 128 + 2;
const TERMINATED: u8 = 128 + 15;

pub(crate) struct Signals {
    /// The terminal was closed. `None` when whoever started this program had it ignored, as `nohup` does.
    hang_up: Option<Signal>,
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
            hang_up: (!session::is_hang_up_ignored())
                .then(|| signal(SignalKind::hangup()))
                .transpose()?,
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
            let hang_up = async {
                match &mut self.hang_up {
                    Some(hang_up) => hang_up.recv().await,
                    None => std::future::pending().await,
                }
            };
            let (code, is_asked) = tokio::select! {
                _ = hang_up => (HUNG_UP, false),
                _ = self.interrupt.recv() => (INTERRUPTED, true),
                _ = self.terminate.recv() => (TERMINATED, true),
                _ = self.orphaned.recv() => {
                    // The host also tells the end of the thread that started this process, and anybody can send the signal.
                    if !parent.is_some_and(Parent::has_ended) {
                        continue;
                    }
                    (TERMINATED, false)
                }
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
