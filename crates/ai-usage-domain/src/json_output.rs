//! JSON as `JSON.stringify` writes it: `20` and `0.000001` where serde writes `20.0` and `1e-6`.
//!
//! The TypeScript application measures its limits in bytes and makes its digests of such texts, so another spelling of the
//! same value is another size and another digest.

use std::io;

use serde::Serialize;
use serde::ser::Error as _;
use serde_json::ser::Formatter;
use serde_json::{Map, Number, Serializer, Value};
use sha2::{Digest as _, Sha256};

use crate::json_input::is_out_of_range;
use crate::text::utf16_order;
use crate::text_order::TextOrder;

/// The text of a value that came from outside: what `JSON.stringify` makes of what `JSON.parse` read. Integer keys come
/// first and ascending, a whole number that no double holds becomes the nearest one, and a number out of range is
/// `null`.
pub fn stringify(value: &Value) -> String {
    let mut text = String::new();
    push_value(&mut text, value, Layout::Dense);
    text
}

/// The text of a file that people also edit, which is `JSON.stringify(document, null, 2)`.
pub fn pretty(document: &Map<String, Value>) -> String {
    pretty_within(document, 0)
}

/// The text of a part of such a file that stands `depth` levels deep in it.
pub fn pretty_within(part: &Map<String, Value>, depth: usize) -> String {
    let mut text = String::new();
    push_members(&mut text, part, Layout::Lines { depth });
    text
}

/// The bytes of a document of this program, its members in the order they are declared in. A [`Value`] that came from
/// outside belongs in [`stringify`], which knows a number out of range.
pub fn to_vec<T: Serialize + ?Sized>(document: &T) -> Result<Vec<u8>, serde_json::Error> {
    let mut bytes = Vec::new();
    document.serialize(&mut Serializer::with_formatter(&mut bytes, Numbers))?;
    Ok(bytes)
}

/// The text of a document of this program, as [`to_vec`].
pub fn to_string<T: Serialize + ?Sized>(document: &T) -> Result<String, serde_json::Error> {
    String::from_utf8(to_vec(document)?).map_err(serde_json::Error::custom)
}

/// The text that the digest of a value is made of: as [`stringify`], with the names in the order of their UTF-16 units
/// after the integer ones. This is `stableUsageJson`.
pub fn canonical(value: &Value) -> String {
    let mut text = String::new();
    push_value(&mut text, value, Layout::Canonical);
    text
}

/// The text that the proof of a preview is made of: as [`stringify`], with the names as a reader sorts them. This is
/// `canonicalBundleJson`.
pub fn in_reading_order(value: &Value, order: &TextOrder) -> String {
    let mut text = String::new();
    push_value(&mut text, value, Layout::ReadingOrder(order));
    text
}

/// The digest of a text that comes in parts, as [`sha256_hex`] gives it for the whole one.
#[derive(Clone, Debug, Default)]
pub struct TextDigest(Sha256);

impl TextDigest {
    pub fn add(&mut self, part: &str) {
        self.0.update(part);
    }

    pub fn finish(self) -> String {
        hex::encode(self.0.finalize())
    }
}

/// The SHA-256 digest of a text, in lower-case hexadecimal.
pub fn sha256_hex(text: &str) -> String {
    hex::encode(sha256(text))
}

pub(crate) fn sha256(text: &str) -> [u8; 32] {
    Sha256::digest(text).into()
}

#[derive(Clone, Copy)]
enum Layout<'a> {
    /// Without a blank, and with sorted names.
    Canonical,
    Dense,
    /// Each item on a line of its own.
    Lines {
        depth: usize,
    },
    /// Without a blank, and with the names as a reader sorts them.
    ReadingOrder(&'a TextOrder),
}

impl Layout<'_> {
    fn inside(self) -> Self {
        match self {
            Self::Canonical | Self::Dense | Self::ReadingOrder(_) => self,
            Self::Lines { depth } => Self::Lines { depth: depth + 1 },
        }
    }

    fn start_item(self, text: &mut String) {
        if let Self::Lines { depth } = self {
            text.push('\n');
            text.push_str(&"  ".repeat(depth));
        }
    }
}

fn push_value(text: &mut String, value: &Value, layout: Layout<'_>) {
    match value {
        Value::Null => text.push_str("null"),
        Value::Bool(true) => text.push_str("true"),
        Value::Bool(false) => text.push_str("false"),
        Value::Number(number) => push_number(text, number),
        Value::String(string) => push_string(text, string),
        Value::Array(items) if items.is_empty() => text.push_str("[]"),
        Value::Array(items) => {
            let inside = layout.inside();
            text.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                inside.start_item(text);
                push_value(text, item, inside);
            }
            layout.start_item(text);
            text.push(']');
        }
        Value::Object(_) if is_out_of_range(value) => text.push_str("null"),
        Value::Object(members) => push_members(text, members, layout),
    }
}

/// The members of an object as JavaScript goes over them: integer keys first and ascending, then the others as they were
/// written.
pub fn members_in_order(members: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut members: Vec<(&String, &Value)> = members.iter().collect();
    members.sort_by_key(|(name, _)| index_of(name).unwrap_or(u32::MAX));
    members
}

fn push_members(text: &mut String, members: &Map<String, Value>, layout: Layout<'_>) {
    if members.is_empty() {
        text.push_str("{}");
        return;
    }
    let mut members = members_in_order(members);
    match layout {
        Layout::Canonical => {
            let after_indexes = members.partition_point(|(name, _)| index_of(name).is_some());
            if let Some(names) = members.get_mut(after_indexes..) {
                names.sort_by(|(left, _), (right, _)| utf16_order(left, right));
            }
        }
        Layout::ReadingOrder(order) => members.sort_by(|(left, _), (right, _)| order.compare(left, right)),
        Layout::Dense | Layout::Lines { .. } => {}
    }
    let inside = layout.inside();
    text.push('{');
    for (index, (name, member)) in members.into_iter().enumerate() {
        if index > 0 {
            text.push(',');
        }
        inside.start_item(text);
        push_string(text, name);
        text.push_str(match layout {
            Layout::Canonical | Layout::Dense | Layout::ReadingOrder(_) => ":",
            Layout::Lines { .. } => ": ",
        });
        push_value(text, member, inside);
    }
    layout.start_item(text);
    text.push('}');
}

fn push_number(text: &mut String, number: &Number) {
    match number.as_f64() {
        Some(double) if double.is_finite() => text.push_str(ryu_js::Buffer::new().format_finite(double)),
        _ => text.push_str("null"),
    }
}

fn push_string(text: &mut String, string: &str) {
    text.push('"');
    for character in string.chars() {
        match character {
            '"' => text.push_str("\\\""),
            '\\' => text.push_str("\\\\"),
            '\u{8}' => text.push_str("\\b"),
            '\u{c}' => text.push_str("\\f"),
            '\n' => text.push_str("\\n"),
            '\r' => text.push_str("\\r"),
            '\t' => text.push_str("\\t"),
            control if control < ' ' => text.push_str(&format!("\\u{:04x}", u32::from(control))),
            other => text.push(other),
        }
    }
    text.push('"');
}

/// The integer a name stands for, when JavaScript orders it as one.
fn index_of(name: &str) -> Option<u32> {
    let is_plain = name == "0" || (!name.starts_with('0') && name.bytes().all(|byte| byte.is_ascii_digit()));
    let index = if is_plain { name.parse().ok() } else { None };
    index.filter(|index| *index != u32::MAX)
}

struct Numbers;

impl Formatter for Numbers {
    fn write_f64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f64) -> io::Result<()> {
        // Serde has already written `null` for one that is not finite.
        writer.write_all(ryu_js::Buffer::new().format_finite(value).as_bytes())
    }

    fn write_f32<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: f32) -> io::Result<()> {
        self.write_f64(writer, f64::from(value))
    }

    #[expect(clippy::cast_precision_loss, reason = "JavaScript holds the nearest double")]
    fn write_u64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: u64) -> io::Result<()> {
        self.write_f64(writer, value as f64)
    }

    #[expect(clippy::cast_precision_loss, reason = "JavaScript holds the nearest double")]
    fn write_u128<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: u128) -> io::Result<()> {
        self.write_f64(writer, value as f64)
    }

    #[expect(clippy::cast_precision_loss, reason = "JavaScript holds the nearest double")]
    fn write_i128<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: i128) -> io::Result<()> {
        self.write_f64(writer, value as f64)
    }

    #[expect(clippy::cast_precision_loss, reason = "JavaScript holds the nearest double")]
    fn write_i64<W: ?Sized + io::Write>(&mut self, writer: &mut W, value: i64) -> io::Result<()> {
        self.write_f64(writer, value as f64)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::{canonical, pretty, sha256_hex, stringify, to_vec};
    use crate::json_input;

    /// What `JSON.stringify(JSON.parse(text))` answers in Bun.
    const WRITTEN: [(&str, &str); 25] = [
        (
            r#"[{"ai-usage: number out of range":null}]"#,
            r#"[{"ai-usage: number out of range":null}]"#,
        ),
        ("20.0", "20"),
        ("1e3", "1000"),
        ("-0", "0"),
        ("-0.0", "0"),
        ("12.50", "12.5"),
        ("33.333333333333336", "33.333333333333336"),
        ("1e-6", "0.000001"),
        ("1e-7", "1e-7"),
        ("1e20", "100000000000000000000"),
        ("1e21", "1e+21"),
        ("9007199254740991", "9007199254740991"),
        ("9007199254740993", "9007199254740992"),
        ("-9007199254740993", "-9007199254740992"),
        ("18446744073709551615", "18446744073709552000"),
        ("123456789012345678901234567890", "1.2345678901234568e+29"),
        ("5e-324", "5e-324"),
        ("1e-400", "0"),
        ("1e400", "null"),
        ("[1,-1e400,[]]", "[1,null,[]]"),
        (r#"{"a":1e400,"b":{}}"#, r#"{"a":null,"b":{}}"#),
        (
            r#"{"b":1,"10":2,"a":3,"9":4,"01":5,"4294967295":6,"4294967294":7}"#,
            r#"{"9":4,"10":2,"4294967294":7,"b":1,"a":3,"01":5,"4294967295":6}"#,
        ),
        (r#"{"a":1,"b":2,"a":3}"#, r#"{"a":3,"b":2}"#),
        (
            r#""\u0000\u0008\u001f\u007f\u2028\/\"\\""#,
            "\"\\u0000\\b\\u001f\u{7f}\u{2028}/\\\"\\\\\"",
        ),
        (r#""\t\n\f\r\u00e9\ud83d\ude00""#, r#""\t\n\f\ré😀""#),
    ];

    #[test]
    fn what_was_read_is_written_as_javascript_writes_it() {
        for (text, written) in WRITTEN {
            let value: Value = json_input::from_str(text).unwrap();
            assert_eq!(stringify(&value), written, "{text}");
        }
    }

    /// What `JSON.stringify(JSON.parse(text), null, 2)` answers in Bun.
    #[test]
    fn a_file_has_a_line_for_each_item() {
        for (text, written) in [
            ("{}", "{}"),
            (
                r#"{"b":[],"a":{},"2":[1,[2.0,{"c":1e400}]],"1":{"d":"\n"}}"#,
                r#"{
  "1": {
    "d": "\n"
  },
  "2": [
    1,
    [
      2,
      {
        "c": null
      }
    ]
  ],
  "b": [],
  "a": {}
}"#,
            ),
        ] {
            let document: Map<String, Value> = json_input::from_str(text).unwrap();
            assert_eq!(pretty(&document), written, "{text}");
        }
    }

    #[test]
    fn a_digest_is_made_of_sorted_members() {
        let value: Value =
            json_input::from_str(r#"{"b":[{"z":1.0,"y":1e400}],"\uff5e":1,"😀":2,"10":3,"9":4,"a":{},"é":null}"#)
                .unwrap();
        // What `stableUsageJson` makes of it.
        let expected = r#"{"9":4,"10":3,"a":{},"b":[{"y":null,"z":1}],"é":null,"😀":2,"～":1}"#;
        assert_eq!(canonical(&value), expected);
        let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(sha256_hex("abc"), digest);
    }

    #[test]
    fn a_document_has_the_same_numbers_and_texts() {
        for (text, written) in WRITTEN {
            let value: Value = json_input::from_str(text).unwrap();
            // Both are for a value from outside only.
            let is_told_apart = text.contains("e400") || text.contains("4294967295");
            if !is_told_apart {
                assert_eq!(to_vec(&value).unwrap(), written.as_bytes(), "{text}");
            }
        }
        assert_eq!(to_vec(&[0.1_f32]).unwrap(), b"[0.10000000149011612]");
        assert_eq!(to_vec(&[f64::NAN, f64::INFINITY]).unwrap(), b"[null,null]");
        assert_eq!(to_vec(&10_u128.pow(21)).unwrap(), b"1e+21");
        assert_eq!(to_vec(&-(1_i128 << 126)).unwrap(), b"-8.507059173023462e+37");
        assert_eq!(to_vec(&json!({ "b": 1, "a": 2.0 })).unwrap(), br#"{"b":1,"a":2}"#);
    }
}
