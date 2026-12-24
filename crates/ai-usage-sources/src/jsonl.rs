//! Histories of one JSON record per line, plain or compressed. One line is in memory at a time.

mod archive;

use std::io::Read;
use std::path::Path;

use tokio_util::sync::CancellationToken;

use self::archive::Archive;
use crate::input::{HistoryError, HistoryFault, OpenFile};

const CHUNK_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug)]
pub(crate) struct ReadLimits {
    /// Of the file, compressed or not.
    pub(crate) file_bytes: u64,
    /// Of what an archive holds.
    pub(crate) archive_content_bytes: u64,
    /// Of one record, without the end of its line.
    pub(crate) record_bytes: usize,
}

/// Reads the records of a file, one after the other, and tells how many of them were too long to be read.
///
/// A file whose name ends in `.zst` is an archive. The last line need not end. When this fails, some records may have
/// been visited: whoever visits forgets them.
pub(crate) fn read_records(
    path: &Path,
    limits: ReadLimits,
    cancellation: &CancellationToken,
    visit: impl FnMut(&str),
) -> Result<u64, HistoryError> {
    let read = || -> Result<u64, HistoryFault> {
        let opened = OpenFile::open(path, limits.file_bytes)?;
        let records = Records::new(limits.record_bytes, visit);
        let is_archive = path.extension().is_some_and(|extension| extension == "zst");
        let oversized = if is_archive {
            let bound = limits.archive_content_bytes.min(limits.file_bytes);
            let mut archive = Archive::open(&opened.file, opened.size, bound)?;
            let read = records.read_all(&mut archive, bound, cancellation);
            // Why the archive is damaged says more than the end of its text.
            archive.finish(read)?
        } else {
            records.read_all(&mut &opened.file, limits.file_bytes, cancellation)?
        };
        opened.is_still_at(path)?;
        Ok(oversized)
    };
    read().map_err(|fault| fault.at(path))
}

/// Cuts a text that comes in pieces into its lines.
struct Records<Visit> {
    visit: Visit,
    most_bytes: usize,
    /// The start of a line whose end has not come yet.
    pending: String,
    /// The line is too long already, and the rest of it is dropped as it comes.
    is_too_long: bool,
    oversized: u64,
}

impl<Visit: FnMut(&str)> Records<Visit> {
    const fn new(most_bytes: usize, visit: Visit) -> Self {
        Self {
            visit,
            most_bytes,
            pending: String::new(),
            is_too_long: false,
            oversized: 0,
        }
    }

    fn read_all(
        mut self,
        source: &mut impl Read,
        most_bytes: u64,
        cancellation: &CancellationToken,
    ) -> Result<u64, HistoryFault> {
        let mut chunk = vec![0; CHUNK_BYTES];
        // The bytes at the start of the chunk that are the start of a character.
        let mut kept = 0;
        let mut read = 0_u64;
        let mut is_at_start = true;
        loop {
            if cancellation.is_cancelled() {
                return Err(HistoryFault::Cancelled);
            }
            let free = chunk.get_mut(kept..).unwrap_or_default();
            let count = match source.read(free) {
                Ok(count) => count,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error.into()),
            };
            if count == 0 {
                break;
            }
            read = read.saturating_add(u64::try_from(count).unwrap_or(u64::MAX));
            if read > most_bytes {
                return Err(HistoryFault::TooLarge(most_bytes));
            }
            let filled = kept + count;
            let bytes = chunk.get(..filled).unwrap_or_default();
            let (text, whole) = match std::str::from_utf8(bytes) {
                Ok(text) => (text, filled),
                Err(error) if error.error_len().is_none() => {
                    let whole = error.valid_up_to();
                    let start = bytes.get(..whole).unwrap_or_default();
                    (std::str::from_utf8(start).map_err(|_| HistoryFault::NotUtf8)?, whole)
                }
                Err(_) => return Err(HistoryFault::NotUtf8),
            };
            // A byte order mark says how the text is written, and is none of it.
            let marked = text.strip_prefix('\u{feff}').filter(|_| is_at_start);
            is_at_start &= text.is_empty();
            self.push(marked.unwrap_or(text));
            chunk.copy_within(whole..filled, 0);
            kept = filled - whole;
        }
        if kept > 0 {
            return Err(HistoryFault::NotUtf8);
        }
        if self.is_too_long || !self.pending.is_empty() {
            self.end_line("");
        }
        Ok(self.oversized)
    }

    fn push(&mut self, text: &str) {
        let mut rest = text;
        while let Some((end, next)) = rest.split_once('\n') {
            self.end_line(end);
            rest = next;
        }
        if !self.is_too_long {
            self.pending.push_str(rest);
            // The carriage return is of the line only if something follows it.
            let content = self.pending.strip_suffix('\r').unwrap_or(&self.pending);
            if content.len() > self.most_bytes {
                self.is_too_long = true;
                self.pending = String::new();
            }
        }
    }

    fn end_line(&mut self, end: &str) {
        if self.is_too_long {
            self.is_too_long = false;
            self.oversized += 1;
            return;
        }
        let line = if self.pending.is_empty() {
            end
        } else {
            self.pending.push_str(end);
            &self.pending
        };
        let line = line.strip_suffix('\r').unwrap_or(line);
        if line.len() > self.most_bytes {
            self.oversized += 1;
        } else {
            (self.visit)(line);
        }
        self.pending.clear();
    }
}
