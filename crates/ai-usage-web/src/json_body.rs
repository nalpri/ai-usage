//! The JSON of a body, whoever sent it.

use std::borrow::Cow;

use ai_usage_domain::json_input;
use serde_json::Value;

/// Reads a body as `Response.json` does: without a byte order mark, and with U+FFFD in place of bytes that are no
/// character. An object keeps the last value that a member is given. [`json_input`] says what still differs.
pub(crate) fn read(body: &[u8]) -> Result<Value, serde_json::Error> {
    json_input::from_str(&text_of(body))
}

/// Whether a text in it is cut in the middle of a character. [`read`] gives U+FFFD for the half.
pub(crate) fn is_cut(body: &[u8]) -> bool {
    json_input::has_half(&text_of(body))
}

/// Whether there is nothing to read.
pub(crate) fn is_empty(body: &[u8]) -> bool {
    text_of(body).is_empty()
}

fn text_of(body: &[u8]) -> Cow<'_, str> {
    String::from_utf8_lossy(body.strip_prefix(b"\xef\xbb\xbf").unwrap_or(body))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_body_is_read_as_a_browser_reads_it() {
        assert_eq!(read(b"\xef\xbb\xbf{\"a\": 1}").unwrap(), json!({"a": 1}));
        assert_eq!(read(b"\"caf\xe9\"").unwrap(), json!("caf\u{fffd}"));
        assert_eq!(read(br#"{"a": 1e999, "a": 20}"#).unwrap(), json!({"a": 20}));
        assert_eq!(read(br#"["\ud83d"]"#).unwrap(), json!(["\u{fffd}"]));
        // Only the first mark is one.
        assert!(read(b"\xef\xbb\xbf\xef\xbb\xbf{}").is_err());
        assert!(is_empty(b"") && is_empty(b"\xef\xbb\xbf") && !is_empty(b" "));
    }
}
