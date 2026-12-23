//! JSON from outside, read as `JSON.parse` reads it.
//!
//! JavaScript programs write the histories, and accept two things that `serde_json` refuses:
//!
//! - Half of a surrogate pair, which is what a program leaves when it cuts a text inside a character. It reads as
//!   U+FFFD. That is also what SQLite holds once the TypeScript application stored such a text.
//! - A number out of the range of a double. JavaScript reads an infinity, which its checks for a finite number refuse
//!   and which it writes back as `null`. It reads as `null`.
//!
//! What still differs from the TypeScript application:
//!
//! - JSON written again from a cut text, and a digest over it: `JSON.stringify` spells the half that is left, `\ud800`,
//!   and here it is U+FFFD. What one application stored is new to the other, once.
//! - A check that refuses an infinity and accepts a `null` accepts such a number here.
//! - A value nested deeper than 128 levels is refused.

use serde::de::{DeserializeOwned, IgnoredAny};

/// Reads one value, and refuses whatever else JavaScript refuses.
pub fn from_str<T: DeserializeOwned>(text: &str) -> Result<T, serde_json::Error> {
    // Nearly every text is read at once. Only one that was refused is searched for what JavaScript accepts.
    serde_json::from_str(text).or_else(|error| match replaced(text) {
        Some(text) => serde_json::from_str(&text),
        None => Err(error),
    })
}

/// The text with what `serde_json` refuses replaced, or `None` when there is no such thing. What is no JSON stays so.
fn replaced(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut replaced = String::new();
    let mut copied = 0;
    let mut position = 0;
    let mut is_in_string = false;
    while let Some(byte) = bytes.get(position) {
        let (length, replacement) = match byte {
            b'"' => {
                is_in_string = !is_in_string;
                (1, None)
            }
            b'\\' if is_in_string => escape_at(bytes.get(position..)?),
            b'-' | b'0'..=b'9' if !is_in_string => number_at(text.get(position..)?),
            _ => (1, None),
        };
        if let Some(replacement) = replacement {
            replaced.push_str(text.get(copied..position)?);
            replaced.push_str(replacement);
            copied = position + length;
        }
        position += length;
    }
    if copied == 0 {
        return None;
    }
    replaced.push_str(text.get(copied..)?);
    Some(replaced)
}

/// The length of the escape that begins here, and what takes its place when it is half of a pair.
fn escape_at(bytes: &[u8]) -> (usize, Option<&'static str>) {
    const HIGH: std::ops::RangeInclusive<u16> = 0xD800..=0xDBFF;
    const LOW: std::ops::RangeInclusive<u16> = 0xDC00..=0xDFFF;
    let Some(unit) = escaped_unit(bytes) else {
        return (2, None);
    };
    let is_pair = HIGH.contains(&unit)
        && bytes
            .get(6..)
            .and_then(escaped_unit)
            .is_some_and(|next| LOW.contains(&next));
    if is_pair {
        return (12, None);
    }
    let is_half = HIGH.contains(&unit) || LOW.contains(&unit);
    (6, is_half.then_some("\u{fffd}"))
}

/// The UTF-16 unit of an escape such as `\u00e9`.
fn escaped_unit(bytes: &[u8]) -> Option<u16> {
    let digits = bytes.strip_prefix(b"\\u")?.get(..4)?;
    if !digits.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
}

/// The length of the number that begins here, and what takes its place when it is out of range.
fn number_at(text: &str) -> (usize, Option<&'static str>) {
    let is_part = |character: char| matches!(character, '0'..='9' | '-' | '+' | '.' | 'e' | 'E');
    let length = text.find(|character| !is_part(character)).unwrap_or(text.len());
    let number = text.get(..length).unwrap_or_default();
    let is_infinite = number.parse().is_ok_and(f64::is_infinite);
    // Rust reads numbers that are none in JSON, such as `01e400`.
    let is_json = || serde_json::from_str::<IgnoredAny>(number).is_ok();
    (length, (is_infinite && is_json()).then_some("null"))
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::{Value, json};

    use super::from_str;

    #[test]
    fn half_of_a_surrogate_pair_reads_as_the_replacement_character() {
        for (text, expected) in [
            (r#""\ud800""#, "\u{fffd}"),
            (r#""\uDFFF end""#, "\u{fffd} end"),
            (r#""\ud800\u0041""#, "\u{fffd}A"),
            (r#""\ud800A""#, "\u{fffd}A"),
            (r#""\udc00\ud800""#, "\u{fffd}\u{fffd}"),
            (r#""\ud800\ud83d\ude00""#, "\u{fffd}😀"),
            (r#""\ud83d\ude00\ude00é""#, "😀\u{fffd}é"),
            (r#""\\ud800 \"\ud800\"""#, "\\ud800 \"\u{fffd}\""),
        ] {
            assert_eq!(from_str::<Value>(text).unwrap(), expected, "{text}");
        }
        assert_eq!(
            from_str::<Value>(r#"{"\ud800": ["\udc00", 1.5]}"#).unwrap(),
            json!({ "\u{fffd}": ["\u{fffd}", 1.5] })
        );
    }

    #[test]
    fn a_number_out_of_range_reads_as_null() {
        let long = format!("[{}, 1e308, -2]", "9".repeat(400));
        for (text, expected) in [
            ("1e400", json!(null)),
            ("-1E+400", json!(null)),
            (
                r#"{"a":1e400,"b":"1e400","c":[-1.5e999]}"#,
                json!({ "a": null, "b": "1e400", "c": [null] }),
            ),
            (&long, json!([null, 1e308, -2])),
            ("1e-400", json!(0.0)),
        ] {
            assert_eq!(from_str::<Value>(text).unwrap(), expected, "{text}");
        }
    }

    #[test]
    fn a_value_of_a_known_shape_is_read_the_same_way() {
        #[derive(Deserialize)]
        struct Line {
            title: String,
            size: Option<f64>,
        }
        let line: Line = from_str(r#"{"title": "cut \ud83d", "size": 1e400, "other": "\udc00"}"#).unwrap();
        assert_eq!((line.title.as_str(), line.size), ("cut \u{fffd}", None));
    }

    #[test]
    fn what_is_no_json_stays_refused() {
        for text in [
            "",
            "1e400e5",
            "01e400",
            "1.e400",
            "-",
            "1e400 1",
            "1e400x",
            "{1e400: 1}",
            "[1e400",
            r#""\ud800"#,
            r#""\ud8""#,
            r#""\ud800\x""#,
            r#""\u+123 \ud800""#,
            r#"{"a" 1e400}"#,
            r"\ud800",
        ] {
            assert!(from_str::<Value>(text).is_err(), "{text}");
        }
    }
}
