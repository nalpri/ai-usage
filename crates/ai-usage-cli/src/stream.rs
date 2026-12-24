//! A document on its way from the thread that reads the store to whoever reads the output.
//!
//! A reader that is slow, as a pager is, holds back the thread that writes the document, so that little of a long one is in
//! memory. But that thread keeps one state of the store open, and the engine cannot clean its journal up meanwhile. So it
//! waits for a few seconds in all, and then goes on: what nobody took yet is kept here, which is all the rest of the
//! document when nobody reads any more.

use std::io::{self, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::output::Output;

const CHUNK_BYTES: usize = 64 * 1024;
/// What may wait for the reader before the writer does.
const MAX_WAITING_BYTES: usize = 32 * CHUNK_BYTES;
/// How long the writer waits for the reader in all. Nothing bounds what is kept after that but the document.
const PATIENCE: Duration = Duration::from_secs(5);

enum Part {
    /// For standard error.
    Remark(String),
    Text(Vec<u8>),
}

/// Whoever leaves takes the document with it: the other end is told, and stops.
pub(crate) fn stream() -> (StreamWriter, StreamReader) {
    let (sender, parts) = unbounded_channel();
    let queue = Arc::new(Queue::default());
    let writer = StreamWriter {
        chunk: Vec::new(),
        patience: PATIENCE,
        queue: Arc::clone(&queue),
        sender,
    };
    let reader = StreamReader {
        first: None,
        parts,
        queue,
    };
    (writer, reader)
}

/// How much is on its way.
#[derive(Default)]
struct Queue {
    bytes: Mutex<usize>,
    has_begun: AtomicBool,
    has_room: Condvar,
}

impl Queue {
    fn bytes(&self) -> MutexGuard<'_, usize> {
        self.bytes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take(&self, bytes: usize) {
        *self.bytes() -= bytes;
        self.has_room.notify_one();
    }

    /// Waits until there is room, or for as long as `patience` lasts.
    fn wait(&self, patience: &mut Duration) {
        let began = Instant::now();
        let is_full = |bytes: &mut usize| *bytes >= MAX_WAITING_BYTES;
        let waited = self.has_room.wait_timeout_while(self.bytes(), *patience, is_full);
        drop(waited);
        *patience = patience.saturating_sub(began.elapsed());
    }
}

/// The end of the thread that reads the store. Nothing is told of what is not flushed.
pub(crate) struct StreamWriter {
    chunk: Vec<u8>,
    /// How long it still waits for room.
    patience: Duration,
    queue: Arc<Queue>,
    sender: UnboundedSender<Part>,
}

impl StreamWriter {
    /// Has a text written to standard error before what follows.
    pub(crate) fn remark(&self, text: String) -> io::Result<()> {
        self.send(Part::Remark(text))
    }

    fn send(&self, part: Part) -> io::Result<()> {
        self.queue.has_begun.store(true, Ordering::Release);
        self.sender.send(part).map_err(|_| io::ErrorKind::BrokenPipe.into())
    }
}

impl Write for StreamWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.chunk.extend_from_slice(bytes);
        if self.chunk.len() >= CHUNK_BYTES {
            self.flush()?;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if self.chunk.is_empty() {
            return Ok(());
        }
        self.queue.wait(&mut self.patience);
        *self.queue.bytes() += self.chunk.len();
        let chunk = std::mem::replace(&mut self.chunk, Vec::with_capacity(CHUNK_BYTES * 2));
        self.send(Part::Text(chunk))
    }
}

/// The end of the output.
pub(crate) struct StreamReader {
    first: Option<Part>,
    parts: UnboundedReceiver<Part>,
    queue: Arc<Queue>,
}

impl StreamReader {
    /// Whether anything was sent, which the other thread may ask.
    pub(crate) fn has_begun(&self) -> impl Fn() -> bool + Send + 'static {
        let queue = Arc::clone(&self.queue);
        move || queue.has_begun.load(Ordering::Acquire)
    }

    /// Waits for the first part, or for a writer that leaves without one.
    pub(crate) async fn begin(&mut self) {
        if self.first.is_none() {
            self.first = self.parts.recv().await;
        }
    }

    async fn next(&mut self) -> Option<Part> {
        match self.first.take() {
            Some(part) => Some(part),
            None => self.parts.recv().await,
        }
    }

    /// Writes everything that comes, in its order. A remark that nobody can be told fails it as well, but only after the
    /// rest was written.
    pub(crate) async fn copy_to(mut self, output: &Output, errors: &Output) -> io::Result<()> {
        let mut told = Ok(());
        while let Some(part) = self.next().await {
            match part {
                Part::Remark(text) => told = errors.deliver(text).await,
                Part::Text(chunk) => {
                    let bytes = chunk.len();
                    output.deliver(chunk).await?;
                    self.queue.take(bytes);
                }
            }
        }
        told
    }
}

impl Drop for StreamReader {
    fn drop(&mut self) {
        // Whoever waits for room finds it, and then that nobody is there.
        self.parts.close();
        *self.queue.bytes() = 0;
        self.queue.has_room.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_writer_waits_for_its_reader_only_so_long() {
        let (mut writer, reader) = stream();
        writer.patience = Duration::from_millis(50);
        let began = Instant::now();
        let chunk = vec![b'a'; CHUNK_BYTES];
        for _ in 0..MAX_WAITING_BYTES / CHUNK_BYTES * 3 {
            writer.write_all(&chunk).unwrap();
        }
        assert!(began.elapsed() >= Duration::from_millis(50));
        assert_eq!(writer.patience, Duration::ZERO);
        assert_eq!(*reader.queue.bytes(), 3 * MAX_WAITING_BYTES);
    }

    #[test]
    fn a_writer_is_told_that_its_reader_left() {
        let (mut writer, reader) = stream();
        let chunk = vec![b'a'; MAX_WAITING_BYTES];
        writer.write_all(&chunk).unwrap();
        let leaving = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            drop(reader);
        });
        let error = writer.write_all(&chunk).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
        assert!(writer.patience > Duration::ZERO);
        leaving.join().unwrap();
    }
}
