//! What the server says on its output. Whoever started it may leave that unread, and a full pipe holds the thread that
//! writes to it. So no thread that answers requests does.

use std::io::{self, Write as _};
use std::path::Path;
use std::sync::LazyLock;
use std::sync::mpsc::{SyncSender, sync_channel};
use std::thread;

/// How many failures wait while the output is held. Those that find no room are never told.
const MAX_WAITING: usize = 256;

static FAILURES: LazyLock<SyncSender<String>> = LazyLock::new(|| {
    let (sender, failures) = sync_channel::<String>(MAX_WAITING);
    // Without its thread nothing is told, and the server still answers.
    let _is_started = thread::Builder::new().spawn(move || {
        for failure in failures {
            let _is_written = writeln!(io::stderr(), "{failure}");
        }
    });
    sender
});

/// Says where the server listens. Whoever starts it waits for this line.
pub(crate) fn tell_listening(port: u16) -> io::Result<()> {
    thread::Builder::new().spawn(move || {
        let _is_written = writeln!(io::stdout(), "Listening on http://127.0.0.1:{port}/");
    })?;
    Ok(())
}

/// Says that there is only the API, and where the pages were looked for.
pub(crate) fn tell_no_pages(directory: &Path) {
    let _is_kept = FAILURES.try_send(format!(
        "There are no pages in {}: only the API answers.",
        directory.display()
    ));
}

/// Says why an operation failed: its answer says no more than a code.
pub(crate) fn tell_failure(operation: &str, cause: &str) {
    let _is_kept = FAILURES.try_send(format!("Operation {operation} failed: {cause}"));
}
