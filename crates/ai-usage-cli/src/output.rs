//! What is written, and what happens when nobody reads it any more.

use std::io::{self, Write};

use serde::Serialize;
use serde_json::Serializer;
use serde_json::ser::{Formatter, PrettyFormatter};

/// Writes a text for a person. A reader that left early, as `head` does, is no failure and is told nothing.
pub(crate) fn tell(mut output: impl Write, text: &str) {
    let _is_read = output.write_all(text.as_bytes()).and_then(|()| output.flush());
}

/// Writes a document for another program, which must not take a part of it for the whole.
pub(crate) fn deliver(mut output: impl Write, text: &str) -> io::Result<()> {
    output.write_all(text.as_bytes())?;
    output.flush()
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
