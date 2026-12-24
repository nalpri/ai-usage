//! What is written, and what happens when nobody reads it, or not yet.

use std::fs::File;
use std::io::{self, Write};
use std::os::fd::AsFd;
use std::sync::Arc;

use rustix::event::{PollFd, PollFlags, poll};
use rustix::io::Errno;

use serde::Serialize;
use serde_json::Serializer;
use serde_json::ser::{Formatter, PrettyFormatter};
use tokio_util::sync::CancellationToken;

/// One of the outputs of this program. A full pipe is waited for on another thread, so that the program goes on listening
/// to signals.
#[derive(Clone)]
pub(crate) struct Output {
    file: Arc<File>,
    /// The terminal was closed: whoever asked is gone, and a reader that did not read until now may never do it.
    hung_up: CancellationToken,
}

impl Output {
    pub(crate) fn of(output: impl AsFd, hung_up: CancellationToken) -> io::Result<Self> {
        let own = output.as_fd().try_clone_to_owned()?;
        Ok(Self {
            file: Arc::new(own.into()),
            hung_up,
        })
    }

    /// Writes a text for a person. A reader that left early, as `head` does, is no failure and is told nothing.
    pub(crate) async fn tell(&self, text: String) {
        let _is_read = self.deliver(text).await;
    }

    /// Writes what must be read whole, or not be taken for it. Fails at once when the terminal is closed.
    pub(crate) async fn deliver(&self, text: impl Into<Vec<u8>>) -> io::Result<()> {
        let (output, text) = (Arc::clone(&self.file), text.into());
        let writing = async {
            // It only begins when it is first waited for, which is never when the terminal was closed before.
            let written = tokio::task::spawn_blocking(move || write_whole(&output, &text));
            written.await.map_err(io::Error::other)?
        };
        tokio::select! {
            biased;
            () = self.hung_up.cancelled() => Err(io::ErrorKind::Interrupted.into()),
            written = writing => written,
        }
    }
}

/// Writes all of it, also where the descriptor does not wait by itself. Whoever shares it may have asked that of it.
fn write_whole(mut output: &File, mut text: &[u8]) -> io::Result<()> {
    while !text.is_empty() {
        match output.write(text) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(written) => text = text.get(written..).unwrap_or_default(),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => wait_for_room(output)?,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// Also ends when the reader left. The next write tells.
fn wait_for_room(output: &File) -> io::Result<()> {
    match poll(&mut [PollFd::new(output, PollFlags::OUT)], None) {
        Ok(_) | Err(Errno::INTR) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

/// The text of `JSON.stringify(value, null, 2)`.
pub(crate) fn json(value: &impl Serialize) -> serde_json::Result<String> {
    let mut text = Vec::new();
    value.serialize(&mut Serializer::with_formatter(&mut text, JavaScript::default()))?;
    Ok(String::from_utf8_lossy(&text).into_owned())
}

/// Numbers as JavaScript writes them, in the indented form of `serde_json`.
#[derive(Default)]
struct JavaScript(PrettyFormatter<'static>);

impl Formatter for JavaScript {
    fn write_f64<W: ?Sized + Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        writer.write_all(ryu_js::Buffer::new().format_finite(value).as_bytes())
    }

    fn begin_array<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.begin_array(writer)
    }

    fn end_array<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.end_array(writer)
    }

    fn begin_array_value<W: ?Sized + Write>(&mut self, writer: &mut W, first: bool) -> io::Result<()> {
        self.0.begin_array_value(writer, first)
    }

    fn end_array_value<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.end_array_value(writer)
    }

    fn begin_object<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.begin_object(writer)
    }

    fn end_object<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.end_object(writer)
    }

    fn begin_object_key<W: ?Sized + Write>(&mut self, writer: &mut W, first: bool) -> io::Result<()> {
        self.0.begin_object_key(writer, first)
    }

    fn begin_object_value<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.begin_object_value(writer)
    }

    fn end_object_value<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.0.end_object_value(writer)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// The text is what `JSON.stringify(value, null, 2)` gives.
    #[test]
    fn json_is_written_as_javascript_writes_it() {
        let value =
            json!({ "small": 0.000_001, "large": 1e21, "text": "é\"\n\u{1}\u{7f}🦀", "none": [], "of": [1, 2.5] });
        let expected = "{\n  \"small\": 0.000001,\n  \"large\": 1e+21,\n  \"text\": \"é\\\"\\n\\u0001\u{7f}🦀\",\n  \
                        \"none\": [],\n  \"of\": [\n    1,\n    2.5\n  ]\n}";
        assert_eq!(json(&value).unwrap(), expected);
    }
}
