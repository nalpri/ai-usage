//! JSON as the stored rows hold it: the bytes `JSON.stringify` writes for what `JSON.parse` read.
//!
//! The store keeps digests of such texts and compares them for ever, so a single other byte makes a known row look new.
//! What comes from outside is read with [`json_input`](ai_usage_domain::json_input), which says how a text that JavaScript
//! cut inside a character differs. A number that it found out of range is written as `null`.

use std::cmp::Ordering;

use ai_usage_domain::json_input::is_out_of_range;
use serde_json::{Map, Value};
use sha2::{Digest as _, Sha256};

/// The text of a value, its members in the order JavaScript gives them: the integer keys first and ascending, then the
/// others as they were written.
pub fn stringify(value: &Value) -> String {
    let mut text = String::new();
    write_value(&mut text, value, &|entries| {
        entries.sort_by(|(left, _), (right, _)| index_order(left, right));
    });
    text
}

/// The text that is hashed: as [`stringify`], but the other members are in the order of their UTF-16 units. A member
/// named `__proto__` is left out, as `canonicalJson` always lost it.
pub fn canonical(value: &Value) -> String {
    let mut text = String::new();
    write_value(&mut text, value, &|entries| {
        entries.retain(|(key, _)| *key != "__proto__");
        entries.sort_by(|(left, _), (right, _)| {
            index_order(left, right).then_with(|| {
                if index_of(left).is_some() {
                    Ordering::Equal
                } else {
                    left.encode_utf16().cmp(right.encode_utf16())
                }
            })
        });
    });
    text
}

/// The SHA-256 digest of a text, in lower-case hexadecimal.
pub fn sha256_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text))
}

type Entries<'a> = Vec<(&'a String, &'a Value)>;

fn write_value(text: &mut String, value: &Value, order: &impl Fn(&mut Entries<'_>)) {
    match value {
        Value::Null => text.push_str("null"),
        Value::Object(_) if is_out_of_range(value) => text.push_str("null"),
        Value::Bool(true) => text.push_str("true"),
        Value::Bool(false) => text.push_str("false"),
        Value::Number(number) => match number.as_f64() {
            Some(double) if double.is_finite() => text.push_str(ryu_js::Buffer::new().format(double)),
            _ => text.push_str("null"),
        },
        Value::String(string) => write_string(text, string),
        Value::Array(items) => {
            text.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    text.push(',');
                }
                write_value(text, item, order);
            }
            text.push(']');
        }
        Value::Object(members) => write_object(text, members, order),
    }
}

fn write_object(text: &mut String, members: &Map<String, Value>, order: &impl Fn(&mut Entries<'_>)) {
    let mut entries: Entries<'_> = members.iter().collect();
    order(&mut entries);
    text.push('{');
    for (index, (key, value)) in entries.into_iter().enumerate() {
        if index > 0 {
            text.push(',');
        }
        write_string(text, key);
        text.push(':');
        write_value(text, value, order);
    }
    text.push('}');
}

fn write_string(text: &mut String, string: &str) {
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

/// The integer a key stands for, when JavaScript orders it as one.
fn index_of(key: &str) -> Option<u32> {
    let is_plain = key == "0" || (!key.starts_with('0') && key.bytes().all(|byte| byte.is_ascii_digit()));
    let index = if is_plain { key.parse().ok() } else { None };
    index.filter(|index| *index != u32::MAX)
}

fn index_order(left: &str, right: &str) -> Ordering {
    match (index_of(left), index_of(right)) {
        (Some(left), Some(right)) => left.cmp(&right),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}
