//! What the server says on its output. Whoever started it may leave that unread, and a full pipe holds the thread that
//! writes to it. So no thread that answers requests does.

use std::io::{self, Write as _};
use std::path::Path;
use std::sync::{Arc, LazyLock};
use std::thread;
use std::time::Instant;

use ai_usage_platform::event_log::{Console, Losses, Outcome};
use ai_usage_platform::journal::Journal;

static OUTPUT: LazyLock<Arc<Journal>> = LazyLock::new(|| Journal::writing_to(io::stdout()));
static ERRORS: LazyLock<Arc<Journal>> = LazyLock::new(|| Journal::writing_to(io::stderr()));

/// Says where the server listens. Whoever starts it waits for this line.
pub(crate) fn tell_listening(port: u16) -> io::Result<()> {
    thread::Builder::new().spawn(move || {
        let _is_written = writeln!(io::stdout(), "Listening on http://127.0.0.1:{port}/");
    })?;
    Ok(())
}

/// Says that there is only the API, and where the pages were looked for.
pub(crate) fn tell_no_pages(directory: &Path) {
    ERRORS.line(format_args!(
        "There are no pages in {}: only the API answers.",
        directory.display()
    ));
}

/// Says why an operation failed in a way that nobody expects: its answer says no more than a code. What the contract knows
/// is told by the log of events.
pub(crate) fn tell_failure(operation: &str, cause: &str) {
    ERRORS.line(format_args!("Operation {operation} failed: {cause}"));
}

/// Says where the read of a history met a defect. What it met there is private.
pub(crate) fn tell_defect(place: &str) {
    ERRORS.line(format_args!("The read of a local history failed at {place}"));
}

/// Waits a moment for what was said to be written, before the process ends. The log of events has waited for its copies.
pub(crate) fn finish() {
    ERRORS.finish();
}

/// Where the log of events is copied: what went well on the output, and the rest beside it.
pub(crate) struct Outputs;

impl Console for Outputs {
    fn copy(&self, lines: &str, outcome: Outcome) -> bool {
        let journal = if outcome == Outcome::Success { &OUTPUT } else { &ERRORS };
        journal.copy(lines, outcome)
    }

    fn say(&self, line: &str) {
        ERRORS.line(line);
    }

    fn lost(&self, until: Instant) -> Losses {
        let [output, errors] = [&OUTPUT, &ERRORS].map(|journal| journal.lost(until));
        Losses {
            dropped: output.dropped + errors.dropped,
            failed: output.failed + errors.failed,
        }
    }
}
