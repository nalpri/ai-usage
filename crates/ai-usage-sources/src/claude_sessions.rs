//! The Sessions that Claude Code left on this machine. The Rust counterpart of
//! `packages/local-collectors/src/collectors/claude.ts` and of what it reads with.
//!
//! Claude Code writes one file for each Session, its transcript, and never waits for a reader.

mod fields;
mod graph;
pub mod launch_evidence;
mod launches;
mod names;
mod record;
mod rounds;
mod shell;
mod sidecars;
mod small_files;
pub mod transcript;
pub mod workplace;

use std::path::Path;

use ai_usage_domain::text_order::TextOrder;
use jiff::tz::TimeZone;
use tokio_util::sync::CancellationToken;

use self::sidecars::{SidecarFiles, is_agent};
use self::transcript::{Transcript, TranscriptReader};
use crate::input::HistoryError;
use crate::jsonl::{ReadLimits, read_records};

/// How much is read at most.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Budget {
    pub file_bytes: u64,
    pub record_bytes: usize,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            file_bytes: 1024 * 1024 * 1024,
            record_bytes: 32 * 1024 * 1024,
        }
    }
}

/// Reads one transcript and the files beside it. It works for as long as it takes, so it belongs on a thread that may
/// wait.
///
/// It fails when the transcript cannot be read to its end. A file beside it that cannot be read only leaves less to know.
pub fn read_transcript(
    path: &Path,
    budget: &Budget,
    zone: &TimeZone,
    order: &TextOrder,
    cancellation: &CancellationToken,
) -> Result<Transcript, HistoryError> {
    let limits = ReadLimits {
        file_bytes: budget.file_bytes,
        // Claude Code compresses nothing.
        archive_content_bytes: 0,
        record_bytes: budget.record_bytes,
    };
    let session_id = path.file_stem().unwrap_or_default().to_string_lossy();
    let mut reader = TranscriptReader::new(&session_id, zone);
    // Listed before the transcript is read, for Claude Code may add some meanwhile.
    let files = if is_agent(&session_id) {
        SidecarFiles::default()
    } else {
        SidecarFiles::beside(path, order)
    };
    let oversized = read_records(path, limits, cancellation, |line| reader.visit(line))?;
    Ok(reader.finish(oversized, &files.read(), order))
}
