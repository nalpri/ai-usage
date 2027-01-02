//! Histories of one JSON record per line, plain or compressed. One line is in memory at a time.

mod archive;
pub(crate) mod snapshot;

use std::io::Read;
use std::path::Path;

use sha2::{Digest as _, Sha256};
use tokio_util::sync::CancellationToken;

use self::archive::Archive;
use crate::input::{HistoryError, HistoryFault, OpenFile, go_on};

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

/// What is known of a text once all of it was read.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct WholeText {
    /// The records that were too long to be read.
    pub(crate) oversized: u64,
    /// Of an archive, the ones that it holds.
    pub(crate) bytes: u64,
    /// The records that were given without the carriage return at their end.
    pub(crate) carriage_returns: u64,
}

/// Reads the records of a file, one after the other.
///
/// A file whose name ends in `.zst` is an archive. The last line need not end. When this fails, some records may have
/// been visited: whoever visits forgets them.
pub(crate) fn read_records(
    path: &Path,
    limits: ReadLimits,
    cancellation: &CancellationToken,
    visit: impl FnMut(&str),
) -> Result<WholeText, HistoryError> {
    let read = || -> Result<WholeText, HistoryFault> {
        let opened = OpenFile::open(path, limits.file_bytes)?;
        let records = Records::new(limits.record_bytes, visit);
        let is_archive = path.extension().is_some_and(|extension| extension == "zst");
        let text = if is_archive {
            let bound = limits.archive_content_bytes.min(limits.file_bytes);
            let mut archive = Archive::open(&opened.file, opened.size, bound, cancellation)?;
            let read = records.read_all(&mut archive, bound, cancellation);
            // Why the archive is damaged says more than the end of its text.
            archive.finish(read)?
        } else {
            records.read_all(&mut &opened.file, limits.file_bytes, cancellation)?
        };
        opened.is_still_at(path)?;
        Ok(text)
    };
    read().map_err(|fault| fault.at(path))
}

/// Cuts a text that comes in pieces into its lines.
struct Records<'a, Visit> {
    digest: Option<&'a mut Sha256>,
    visit: Visit,
    most_bytes: usize,
    /// The start of a line whose end has not come yet.
    pending: String,
    /// The line is too long already, and the rest of it is dropped as it comes.
    is_too_long: bool,
    text: WholeText,
}

impl<Visit: FnMut(&str)> Records<'_, Visit> {
    fn new(most_bytes: usize, visit: Visit) -> Self {
        Self {
            digest: None,
            visit,
            most_bytes,
            pending: String::new(),
            is_too_long: false,
            text: WholeText::default(),
        }
    }

    fn read_all(
        mut self,
        source: &mut impl Read,
        most_bytes: u64,
        cancellation: &CancellationToken,
    ) -> Result<WholeText, HistoryFault> {
        let mut chunk = vec![0; CHUNK_BYTES];
        // The bytes at the start of the chunk that are the start of a character.
        let mut kept = 0;
        let mut is_at_start = true;
        loop {
            go_on(cancellation)?;
            let free = chunk.get_mut(kept..).unwrap_or_default();
            let count = match source.read(free) {
                Ok(count) => count,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error.into()),
            };
            if count == 0 {
                break;
            }
            self.text.bytes = self.text.bytes.saturating_add(u64::try_from(count).unwrap_or(u64::MAX));
            if self.text.bytes > most_bytes {
                return Err(HistoryFault::TooLarge(most_bytes));
            }
            let filled = kept + count;
            let bytes = chunk.get(..filled).unwrap_or_default();
            if let Some(hash) = &mut self.digest {
                hash.update(bytes.get(kept..).unwrap_or_default());
            }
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
        Ok(self.text)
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
            self.text.oversized += 1;
            return;
        }
        let line = if self.pending.is_empty() {
            end
        } else {
            self.pending.push_str(end);
            &self.pending
        };
        let (line, has_return) = line.strip_suffix('\r').map_or((line, false), |line| (line, true));
        if line.len() > self.most_bytes {
            self.text.oversized += 1;
        } else {
            self.text.carriage_returns += u64::from(has_return);
            (self.visit)(line);
        }
        self.pending.clear();
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::io::{self, Seek as _};

    use tempfile::TempDir;

    use super::*;

    const LIMITS: ReadLimits = ReadLimits {
        file_bytes: 1_000_000,
        archive_content_bytes: 1_000_000,
        record_bytes: 8,
    };

    /// Gives a text in pieces of a few bytes, as a slow disk could.
    struct Pieces<'a> {
        rest: &'a [u8],
        size: usize,
    }

    impl Read for Pieces<'_> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let (piece, rest) = self.rest.split_at(self.size.min(self.rest.len()));
            buffer.get_mut(..piece.len()).unwrap().copy_from_slice(piece);
            self.rest = rest;
            Ok(piece.len())
        }
    }

    fn read_in_pieces(text: &[u8], size: usize) -> Result<(Vec<String>, WholeText), HistoryFault> {
        let mut lines = Vec::new();
        let records = Records::new(LIMITS.record_bytes, |line: &str| lines.push(line.to_owned()));
        let whole = records.read_all(&mut Pieces { rest: text, size }, 1000, &CancellationToken::new())?;
        Ok((lines, whole))
    }

    #[test]
    fn a_record_is_the_same_wherever_the_pieces_are_cut() {
        // Eight bytes are a record, and nine are none. The end of a line counts for neither.
        let text = "\u{feff}12345678\r\n123456789\r\n1234567é\n123456é\r\n\r\n\n1234567\r\r\nlast é";
        let lines = ["12345678", "123456é", "", "", "1234567\r", "last é"];
        for size in 1..=text.len() {
            let (found, whole) = read_in_pieces(text.as_bytes(), size).unwrap();
            assert_eq!(found, lines, "in pieces of {size}");
            let expected = WholeText {
                oversized: 2,
                bytes: u64::try_from(text.len()).unwrap(),
                carriage_returns: 4,
            };
            assert_eq!(whole, expected, "in pieces of {size}");
        }
    }

    #[test]
    fn a_line_that_never_ends_is_dropped_as_it_comes() {
        let text = "x".repeat(900);
        let (lines, whole) = read_in_pieces(text.as_bytes(), 7).unwrap();
        assert_eq!((lines, whole.oversized), (Vec::new(), 1));
        let mut records = Records::new(LIMITS.record_bytes, |_: &str| {});
        records.push(&text);
        assert_eq!(records.pending.capacity(), 0);
    }

    #[test]
    fn a_text_that_is_no_utf8_is_refused() {
        for text in [&b"ab\xffcd\n"[..], b"abc\xc3"] {
            for size in 1..=text.len() {
                assert!(matches!(read_in_pieces(text, size), Err(HistoryFault::NotUtf8)));
            }
        }
    }

    fn read_file(path: &Path, limits: ReadLimits) -> Result<Vec<String>, HistoryFault> {
        let mut lines = Vec::new();
        let read = read_records(path, limits, &CancellationToken::new(), |line| {
            lines.push(line.to_owned());
        });
        read.map_err(|error| error.fault)?;
        Ok(lines)
    }

    #[test]
    fn an_archive_holds_the_same_records() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("history.jsonl.zst");
        let archive = zstd::encode_all(&b"one\ntwo\n"[..], 3).unwrap();
        fs::write(&path, &archive).unwrap();
        assert_eq!(read_file(&path, LIMITS).unwrap(), ["one", "two"]);

        // The end of a frame is missing while the harness still writes it.
        for size in 0..archive.len() {
            fs::write(&path, archive.get(..size).unwrap()).unwrap();
            assert!(
                matches!(read_file(&path, LIMITS), Err(HistoryFault::Archive(_))),
                "{size} bytes"
            );
        }
        fs::write(&path, [&archive[..], &archive].concat()).unwrap();
        assert!(matches!(read_file(&path, LIMITS), Err(HistoryFault::Archive(_))));
    }

    /// The header of a block: its size, its kind and whether another one follows.
    fn block(size: usize, kind: usize, is_last: bool) -> [u8; 3] {
        let [low, middle, high, ..] = (size << 3 | kind << 1 | usize::from(is_last)).to_le_bytes();
        [low, middle, high]
    }

    /// Lines are given before the end of the archive was looked at. They are nothing when the end is damaged.
    #[test]
    fn an_archive_that_is_damaged_late_fails_after_its_first_lines() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("history.jsonl.zst");
        let text = b"1234567\n".repeat(12_800);
        let declared = u32::try_from(2 * text.len() + 16).unwrap();
        let archive = [
            // A single segment with the size of its content in four bytes.
            &[0x28, 0xb5, 0x2f, 0xfd, 0xa0][..],
            &declared.to_le_bytes(),
            &block(text.len(), 0, false),
            &text,
            &block(text.len(), 0, false),
            &text,
            &block(8, 2, true),
            &[0xff; 8],
        ];
        fs::write(&path, archive.concat()).unwrap();
        let mut lines = 0;
        let read = read_records(&path, LIMITS, &CancellationToken::new(), |_| lines += 1);
        assert!(matches!(read.unwrap_err().fault, HistoryFault::Archive(_)));
        assert!((1..=25_600).contains(&lines), "{lines}");
    }

    /// Eight kilobytes that would become 256 megabytes. What it says it holds is believed, so no more than that is read.
    #[test]
    fn an_archive_that_holds_more_than_it_says_is_refused_at_once() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("history.jsonl.zst");
        // One byte, 131,072 times.
        let blocks = (0..2000).flat_map(|index| {
            let [low, middle, high] = block(128 * 1024, 1, index == 1999);
            [low, middle, high, b'A']
        });
        let blocks: Vec<u8> = blocks.collect();
        // One that says seven bytes, and one that says 256 in a window where each block has room.
        for header in [&[0x20, 7][..], &[0x40, 0x38, 0, 0]] {
            let archive = [&[0x28, 0xb5, 0x2f, 0xfd], header, &blocks].concat();
            fs::write(&path, &archive).unwrap();
            // Whoever went on would come to the limit and say that it is too large.
            let refused = read_file(&path, LIMITS).unwrap_err();
            assert!(matches!(refused, HistoryFault::Archive(_)), "{refused}");
        }
    }

    #[test]
    fn a_history_that_is_too_large_is_not_read() {
        let directory = TempDir::new().unwrap();
        let plain = directory.path().join("history.jsonl");
        fs::write(&plain, "a\n".repeat(50)).unwrap();
        let small = |file_bytes, archive_content_bytes| ReadLimits {
            file_bytes,
            archive_content_bytes,
            ..LIMITS
        };
        assert_eq!(read_file(&plain, small(100, 1)).unwrap().len(), 50);
        assert!(matches!(
            read_file(&plain, small(99, 1000)),
            Err(HistoryFault::TooLarge(99))
        ));

        // With the size of its content in the frame, then without.
        let archive = directory.path().join("history.jsonl.zst");
        let text = b"a\n".repeat(50_000);
        let mut streamed = zstd::Encoder::new(Vec::new(), 3).unwrap();
        io::copy(&mut &text[..], &mut streamed).unwrap();
        for content in [zstd::bulk::compress(&text, 3).unwrap(), streamed.finish().unwrap()] {
            assert!(content.len() < 1000);
            fs::write(&archive, content).unwrap();
            assert_eq!(read_file(&archive, small(200_000, 100_000)).unwrap().len(), 50_000);
            assert!(matches!(
                read_file(&archive, small(200_000, 99_999)),
                Err(HistoryFault::TooLarge(99_999))
            ));
        }
    }

    #[test]
    fn an_archive_is_looked_at_no_further_than_its_size() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("history.jsonl.zst");
        // Blocks that hold nothing, one after the other, which somebody goes on writing.
        let mut blocks = zstd::encode_all(&b""[..], 3).unwrap();
        blocks.truncate(6);
        blocks.extend([0; 30_000]);
        fs::write(&path, &blocks).unwrap();
        let mut file = fs::File::open(&path).unwrap();
        let running = CancellationToken::new();
        let refused = Archive::open(&file, 1000, 1000, &running).err().unwrap();
        assert!(matches!(refused, HistoryFault::Archive(_)));
        assert!(file.stream_position().unwrap() < 2000);

        running.cancel();
        let failure = read_records(&path, LIMITS, &running, |_| {}).unwrap_err();
        assert!(failure.is_cancelled());
    }

    #[test]
    fn a_reading_stops_when_it_is_cancelled() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("history.jsonl");
        // More than one chunk.
        fs::write(&path, "a\n".repeat(CHUNK_BYTES)).unwrap();
        let cancellation = CancellationToken::new();
        let mut visited = 0;
        let read = read_records(&path, LIMITS, &cancellation, |_| {
            visited += 1;
            cancellation.cancel();
        });
        assert!(read.unwrap_err().is_cancelled());
        assert_eq!(visited, CHUNK_BYTES / 2);
    }

    #[test]
    fn a_file_that_another_one_replaced_was_not_read() {
        let directory = TempDir::new().unwrap();
        let path = directory.path().join("history.jsonl");
        let other = directory.path().join("other");
        fs::write(&path, "a\n").unwrap();
        fs::write(&other, "b\n").unwrap();
        let read = read_records(&path, LIMITS, &CancellationToken::new(), |_| {
            fs::rename(&other, &path).unwrap();
        });
        assert!(matches!(read.unwrap_err().fault, HistoryFault::Changed));
    }
}
