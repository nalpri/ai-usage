//! What a `.zst` file holds. It has to be one whole frame, and to hold no more than it says and than it may.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek as _, SeekFrom};

use tokio_util::sync::CancellationToken;
use zstd::stream::read::Decoder;

use crate::input::HistoryFault;

const MAGIC: [u8; 4] = [0x28, 0xb5, 0x2f, 0xfd];

pub(super) struct Archive<'file> {
    decoder: Decoder<'static, BufReader<&'file File>>,
    /// The size that the frame says its content has.
    declared: Option<u64>,
    read: u64,
    failure: Option<String>,
}

impl<'file> Archive<'file> {
    /// Refuses an archive before any of it is decompressed, if its frame is not whole or says that it holds too much.
    pub(super) fn open(
        file: &'file File,
        size: u64,
        most_bytes: u64,
        cancellation: &CancellationToken,
    ) -> Result<Self, HistoryFault> {
        let mut reader = BufReader::with_capacity(64, file);
        let frame = Frame::read(&mut reader, size, cancellation).map_err(|error| {
            if error.kind() == io::ErrorKind::UnexpectedEof {
                damaged("the frame is not whole")
            } else {
                HistoryFault::Io(error)
            }
        })??;
        if frame.end != size {
            return Err(damaged("not one single whole frame"));
        }
        if frame.content.is_some_and(|content| content > most_bytes) {
            return Err(HistoryFault::TooLarge(most_bytes));
        }
        let mut start = file;
        start.seek(SeekFrom::Start(0))?;
        Ok(Self {
            decoder: Decoder::with_buffer(BufReader::new(file))?.single_frame(),
            declared: frame.content,
            read: 0,
            failure: None,
        })
    }

    /// Tells what became of the reading of its content.
    pub(super) fn finish<T>(self, outcome: Result<T, HistoryFault>) -> Result<T, HistoryFault> {
        if let Some(failure) = self.failure {
            return Err(HistoryFault::Archive(failure));
        }
        let read = outcome?;
        if self.declared.is_some_and(|declared| declared != self.read) {
            return Err(damaged("not as much content as it says"));
        }
        Ok(read)
    }
}

impl Read for Archive<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.decoder.read(buffer).inspect_err(|error| {
            self.failure = Some(error.to_string());
        })?;
        self.read = self.read.saturating_add(u64::try_from(count).unwrap_or(u64::MAX));
        if self.declared.is_some_and(|declared| self.read > declared) {
            self.failure = Some("more content than it says".to_owned());
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(count)
    }
}

fn damaged(why: &str) -> HistoryFault {
    HistoryFault::Archive(why.to_owned())
}

/// Where a frame ends and how much it says it holds, from the headers of its blocks (RFC 8878, 3.1.1).
struct Frame {
    content: Option<u64>,
    end: u64,
}

impl Frame {
    /// Reads no further than `size`, however much the file grows meanwhile.
    fn read(
        reader: &mut BufReader<&File>,
        size: u64,
        cancellation: &CancellationToken,
    ) -> io::Result<Result<Self, HistoryFault>> {
        if bytes::<4>(reader)? != MAGIC {
            return Ok(Err(damaged("no frame of zstd")));
        }
        let [descriptor] = bytes::<1>(reader)?;
        if descriptor & 0x08 != 0 {
            return Ok(Err(damaged("a reserved bit is set")));
        }
        let is_single_segment = descriptor & 0x20 != 0;
        let has_checksum = descriptor & 0x04 != 0;
        let window = i64::from(!is_single_segment);
        let dictionary = [0, 1, 2, 4].get(usize::from(descriptor & 0x03)).copied().unwrap_or(0);
        reader.seek_relative(window + dictionary)?;
        let content = match descriptor >> 6 {
            0 if is_single_segment => Some(u64::from(u8::from_le_bytes(bytes(reader)?))),
            0 => None,
            1 => Some(u64::from(u16::from_le_bytes(bytes(reader)?)) + 256),
            2 => Some(u64::from(u32::from_le_bytes(bytes(reader)?))),
            _ => Some(u64::from_le_bytes(bytes(reader)?)),
        };
        let mut end = reader.stream_position()?;
        let mut is_last = false;
        while !is_last {
            if cancellation.is_cancelled() {
                return Ok(Err(HistoryFault::Cancelled));
            }
            let [low, middle, high] = bytes::<3>(reader)?;
            let header = u32::from_le_bytes([low, middle, high, 0]);
            let block = match (header >> 1) & 0x03 {
                // One byte, that many times.
                1 => 1,
                3 => return Ok(Err(damaged("a reserved type of block"))),
                _ => header >> 3,
            };
            end += 3 + u64::from(block);
            if end > size {
                return Ok(Err(damaged("the frame is not whole")));
            }
            reader.seek_relative(i64::from(block))?;
            is_last = header & 1 != 0;
        }
        end += if has_checksum { 4 } else { 0 };
        Ok(Ok(Self { content, end }))
    }
}

fn bytes<const N: usize>(reader: &mut impl Read) -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    reader.read_exact(&mut bytes)?;
    Ok(bytes)
}
