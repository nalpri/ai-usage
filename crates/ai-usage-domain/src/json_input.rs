//! JSON from outside, read as `JSON.parse` reads it.
//!
//! JavaScript programs write the histories, and accept two things that `serde_json` refuses:
//!
//! - Half of a surrogate pair, which is what a program leaves when it cuts a text inside a character. It reads as
//!   U+FFFD, but for [`from_str_apart`]. That is also what SQLite holds once the TypeScript application stored such a text.
//! - A number out of the range of a double. JavaScript reads an infinity, which its checks for a finite number refuse
//!   and which it writes back as `null`. A [`Value`] cannot hold one, so it holds an object in its place that
//!   [`infinity_of`] knows. Whoever expects a number, a null, a text or a list refuses it, and whoever does not look
//!   at that member never meets it. Whoever takes an object without a required member has to ask.
//!   [`json_output::stringify`](crate::json_output::stringify) writes it as `null`; `serde_json` would write the object.
//!
//! What still differs from the TypeScript application:
//!
//! - JSON written again from a cut text, and a digest over it: `JSON.stringify` spells the half that is left, `\ud800`,
//!   and here it is U+FFFD. What one application stored is new to the other, once.
//! - Two members whose names differ only in the half that is left are one here, with the value of the last.
//! - A value nested deeper than 127 levels is refused, but by [`members`] and [`down_to`]. A number out of range counts as
//!   one level.
//! - A whole number written `1.0` or `1e3` is no integer to a derived type. Read a double where that may come.

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::HashMap;
use std::fmt;
use std::hash::{BuildHasher as _, RandomState};
use std::sync::LazyLock;

use serde::de::{
    self, DeserializeOwned, DeserializeSeed, Deserializer, Error as _, IgnoredAny, MapAccess, SeqAccess, Unexpected,
    Visitor,
};
use serde_json::{Map, Value};

/// The only member of the object that stands for a number out of range. It tells whether that is negative. Each run of
/// the program has a name of its own for it, so nobody can write a text that is taken for one.
static OUT_OF_RANGE: LazyLock<String> = LazyLock::new(|| {
    let run = RandomState::new().hash_one(0_u64);
    format!("ai-usage: number out of range {run:016x}")
});

/// Reads one value, and refuses whatever else JavaScript refuses. A member that is repeated has its last value. The error
/// has a position only if it is one in `text`.
pub fn from_str<T: DeserializeOwned>(text: &str) -> Result<T, serde_json::Error> {
    with_halves(text, &|_| char::REPLACEMENT_CHARACTER)
}

/// Like [`from_str`], for texts that decide something when they are the same: no half is taken for another one or for
/// U+FFFD. Each is a private character that is as long in UTF-16, from U+E000 on in the order of the halves.
pub fn from_str_apart<T: DeserializeOwned>(text: &str) -> Result<T, serde_json::Error> {
    with_halves(text, &private_character)
}

fn private_character(half: u16) -> char {
    const TO_PRIVATE: u32 = 0xE000 - 0xD800;
    char::from_u32(u32::from(half) + TO_PRIVATE).unwrap_or(char::REPLACEMENT_CHARACTER)
}

fn with_halves<T: DeserializeOwned>(text: &str, read_as: &dyn Fn(u16) -> char) -> Result<T, serde_json::Error> {
    // Nearly every text is read at once. Only one that was refused is searched for what JavaScript accepts.
    serde_json::from_str(text).or_else(|refused| {
        let replaced = replaced(text, &|half| read_as(half).to_string());
        // A derived type refuses a repeated member, and a value does not.
        match serde_json::from_str::<Value>(replaced.as_deref().unwrap_or(text)) {
            Ok(value) => serde_json::from_value(value),
            Err(_) if replaced.is_none() => Err(refused),
            Err(error) => Err(without_position(&error)),
        }
    })
}

/// Reads an object, and of its members only those with one of these `names`. Another value is refused.
///
/// They are read down to the `levels` that are asked for: a list or an object below them is empty. What is left out may be
/// nested as deep as it likes, and takes no memory.
pub fn members(text: &str, names: &[&str], levels: usize) -> Result<Value, serde_json::Error> {
    read_part(text, |json| json.deserialize_map(Members { names, levels }))
}

/// Reads any value, and like [`members`] only down to the `levels` that are asked for.
pub fn down_to(text: &str, levels: usize) -> Result<Value, serde_json::Error> {
    read_part(text, |json| Down(levels).deserialize(json))
}

type Json<'text> = serde_json::Deserializer<serde_json::de::StrRead<'text>>;

fn read_part(
    text: &str,
    read: impl Fn(&mut Json<'_>) -> Result<Value, serde_json::Error>,
) -> Result<Value, serde_json::Error> {
    let read = |text: &str| {
        let mut json = serde_json::Deserializer::from_str(text);
        let value = read(&mut json)?;
        json.end().map(|()| value)
    };
    read(text).or_else(|refused| match replaced(text, &|_| "\u{fffd}".to_owned()) {
        Some(replaced) => read(&replaced).map_err(|error| without_position(&error)),
        None => Err(refused),
    })
}

/// The members in the order JavaScript gives them: the names that are array indexes first and ascending, then the others
/// as they were written.
pub fn in_order(members: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut entries: Vec<(&String, &Value)> = members.iter().collect();
    entries.sort_by_key(|(name, _)| index_of(name).unwrap_or(u32::MAX));
    entries
}

fn index_of(name: &str) -> Option<u32> {
    let is_plain = name == "0" || (!name.starts_with('0') && name.bytes().all(|byte| byte.is_ascii_digit()));
    if is_plain { name.parse().ok() } else { None }
}

/// What [`members`] reads.
struct Members<'names> {
    names: &'names [&'names str],
    levels: usize,
}

impl<'de> Visitor<'de> for Members<'_> {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let mut members = Map::new();
        while let Some(name) = access.next_key_seed(OneOf(self.names))? {
            match name {
                Some(name) => {
                    members.insert(name.to_owned(), access.next_value_seed(Down(self.levels))?);
                }
                None => drop(access.next_value::<IgnoredAny>()?),
            }
        }
        Ok(Value::Object(members))
    }
}

/// One of the names, or `None` for another one.
struct OneOf<'names>(&'names [&'names str]);

impl<'de, 'names> DeserializeSeed<'de> for OneOf<'names> {
    type Value = Option<&'names str>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_str(self)
    }
}

impl<'names> Visitor<'_> for OneOf<'names> {
    type Value = Option<&'names str>;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a name")
    }

    fn visit_str<E: de::Error>(self, name: &str) -> Result<Self::Value, E> {
        if name == *OUT_OF_RANGE {
            return Err(E::invalid_type(Unexpected::Float(f64::INFINITY), &"an object"));
        }
        Ok(self.0.iter().copied().find(|known| *known == name))
    }
}

/// A value down to so many levels.
struct Down(usize);

impl<'de> DeserializeSeed<'de> for Down {
    type Value = Value;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Value, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Down {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a value")
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_u64<E>(self, number: u64) -> Result<Value, E> {
        Ok(number.into())
    }

    fn visit_i64<E>(self, number: i64) -> Result<Value, E> {
        Ok(number.into())
    }

    fn visit_f64<E>(self, number: f64) -> Result<Value, E> {
        Ok(number.into())
    }

    fn visit_str<E>(self, text: &str) -> Result<Value, E> {
        Ok(text.into())
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let mut items = Vec::new();
        match self.0.checked_sub(1) {
            Some(below) => {
                while let Some(item) = access.next_element_seed(Down(below))? {
                    items.push(item);
                }
            }
            None => while access.next_element::<IgnoredAny>()?.is_some() {},
        }
        Ok(Value::Array(items))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Value, A::Error> {
        let mut members = Map::new();
        match self.0.checked_sub(1) {
            Some(below) => {
                while let Some(name) = access.next_key::<String>()? {
                    members.insert(name, access.next_value_seed(Down(below))?);
                }
            }
            None => while access.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {},
        }
        Ok(Value::Object(members))
    }
}

/// Whether a text in the JSON holds half of a surrogate pair, which [`from_str`] gives as U+FFFD.
pub fn has_half(json: &str) -> bool {
    let has_half = Cell::new(false);
    drop(replaced(json, &|_| {
        has_half.set(true);
        String::new()
    }));
    has_half.get()
}

/// Whether the value stands for a number out of the range of a double, which is an infinity to JavaScript.
pub fn is_out_of_range(value: &Value) -> bool {
    infinity_of(value).is_some()
}

/// The infinity that JavaScript reads, when the value stands for a number out of the range of a double.
pub fn infinity_of(value: &Value) -> Option<f64> {
    let members = value.as_object().filter(|members| members.len() == 1)?;
    let is_negative = members.get(OUT_OF_RANGE.as_str())?.as_bool()?;
    Some(if is_negative { f64::NEG_INFINITY } else { f64::INFINITY })
}

/// JSON whose digest JavaScript wrote, which can be written again byte for byte: the halves that a cut left are told
/// apart, where [`from_str`] gives them all as U+FFFD.
///
/// In a text of the [`value`](Self::value), a half is a mark that the JSON does not hold anywhere else and the four digits
/// of the half. Compare such texts only with each other, or through [`stored`](Self::stored).
#[derive(Clone, Debug)]
pub struct ExactJson {
    value: Value,
    halves: Halves,
}

/// The halves in the texts of one [`ExactJson`]: the mark that stands before each, or `None` when nothing was cut.
#[derive(Clone, Copy, Debug)]
pub struct Halves(Option<char>);

impl ExactJson {
    /// Refuses what [`from_str`] refuses, and a cut text that no character is left to mark in.
    pub fn read(text: &str) -> Result<Self, serde_json::Error> {
        let (value, halves) = Self::read_marked(text)?;
        Ok(Self { value, halves })
    }

    /// Makes a value out of what a text says, or none. The texts of what is read hold their halves as the ones of the
    /// value do.
    pub fn made_of<T: DeserializeOwned>(
        text: &str,
        make: impl FnOnce(T, Halves) -> Option<Value>,
    ) -> Result<Option<Self>, serde_json::Error> {
        let (read, halves) = Self::read_marked(text)?;
        Ok(make(read, halves).map(|value| Self { value, halves }))
    }

    fn read_marked<T: DeserializeOwned>(text: &str) -> Result<(T, Halves), serde_json::Error> {
        if !text.contains("\\u") {
            return from_str(text).map(|read| (read, Halves(None)));
        }
        // These characters are no text to anybody, so the first is free in all but a JSON made to hold it.
        let is_free = |mark: &char| {
            let escape = format!("\\u{}", digits_of(*mark));
            !text.contains(*mark) && !text.to_ascii_lowercase().contains(&escape)
        };
        let free = ('\u{fdd0}'..='\u{fdef}').find(is_free);
        let is_cut = Cell::new(false);
        let marked = replaced(text, &|half| {
            is_cut.set(true);
            format!("{}{half:04x}", free.unwrap_or_default())
        });
        let mark = free.filter(|_| is_cut.get());
        if is_cut.get() && mark.is_none() {
            return Err(serde_json::Error::custom("a cut text cannot be told apart"));
        }
        from_str(marked.as_deref().unwrap_or(text)).map(|read| (read, Halves(mark)))
    }

    pub fn value(&self) -> &Value {
        &self.value
    }

    pub fn value_mut(&mut self) -> &mut Value {
        &mut self.value
    }

    /// A value made of parts of this one and of what [`adopted`](Self::adopted) gave, with the halves in it.
    pub fn with_value(&self, value: Value) -> Self {
        Self {
            value,
            halves: self.halves,
        }
    }

    /// A value from elsewhere, to be written with parts of this one: a mark in its texts is that character, and no half.
    pub fn adopted(&self, value: Value) -> Value {
        self.adopted_from_apart(value, &[])
    }

    /// A page sends back names it read through [`from_str_apart`]. Restore only the halves found in the
    /// original sections. Any other private character stands for itself.
    pub fn adopted_from_apart(&self, value: Value, sections: &[&str]) -> Value {
        let Halves(Some(mark)) = self.halves else {
            return value;
        };
        let mut halves = HashMap::new();
        for section in sections {
            if let Some(part) = self.value.get(*section) {
                for_each_text(part, &mut |text| {
                    for suffix in text.split(mark).skip(1) {
                        if let Some(digits) = suffix.get(..4)
                            && let Ok(half @ 0xd800..=0xdfff) = u16::from_str_radix(digits, 16)
                        {
                            halves.insert(private_character(half), digits);
                        }
                    }
                });
            }
        }
        let literal = digits_of(mark);
        halves.insert(mark, &literal);
        map_texts(value, &|text| {
            let mut written = String::with_capacity(text.len());
            for character in text.chars() {
                if let Some(digits) = halves.get(&character) {
                    written.push(mark);
                    written.push_str(digits);
                } else {
                    written.push(character);
                }
            }
            written
        })
    }

    /// Whether a half is left in a text of this value.
    pub fn is_cut(&self, text: &str) -> bool {
        matches!(self.stored(text), Cow::Owned(_))
    }

    /// JSON that was written from this value or a part of it, with each half spelled as JavaScript spells it: `\ud800`.
    pub fn spelled<'a>(&self, json: &'a str) -> Cow<'a, str> {
        self.halves.unmarked(json, &|half| format!("\\u{half}"))
    }

    /// A text of this value as SQLite holds it: U+FFFD for each half.
    pub fn stored<'a>(&self, text: &'a str) -> Cow<'a, str> {
        self.halves.stored(text)
    }

    /// The value with its texts as SQLite holds them.
    pub fn stored_value(&self) -> Cow<'_, Value> {
        if self.halves.0.is_none() {
            return Cow::Borrowed(&self.value);
        }
        Cow::Owned(self.stored_in(&self.value))
    }

    fn stored_in(&self, value: &Value) -> Value {
        match value {
            Value::String(text) => Value::String(self.stored(text).into_owned()),
            Value::Array(items) => items.iter().map(|item| self.stored_in(item)).collect(),
            Value::Object(members) => members
                .iter()
                .map(|(name, member)| (self.stored(name).into_owned(), self.stored_in(member)))
                .collect(),
            Value::Null | Value::Bool(_) | Value::Number(_) => value.clone(),
        }
    }
}

fn for_each_text<'a>(value: &'a Value, visit: &mut impl FnMut(&'a str)) {
    match value {
        Value::String(text) => visit(text),
        Value::Array(items) => {
            for item in items {
                for_each_text(item, visit);
            }
        }
        Value::Object(members) => {
            for (name, member) in members {
                visit(name);
                for_each_text(member, visit);
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

fn map_texts(value: Value, change: &impl Fn(String) -> String) -> Value {
    match value {
        Value::String(text) => Value::String(change(text)),
        Value::Array(items) => items.into_iter().map(|item| map_texts(item, change)).collect(),
        Value::Object(members) => members
            .into_iter()
            .map(|(name, member)| (change(name), map_texts(member, change)))
            .collect(),
        Value::Null | Value::Bool(_) | Value::Number(_) => value,
    }
}

impl Halves {
    /// See [`ExactJson::stored`].
    pub fn stored(self, text: &str) -> Cow<'_, str> {
        self.unmarked(text, &|_| "\u{fffd}".to_owned())
    }

    /// The text without its marks. `in_place_of` gives what stands for a half, from its four digits.
    fn unmarked<'a>(self, text: &'a str, in_place_of: &dyn Fn(&str) -> String) -> Cow<'a, str> {
        let Some(mark) = self.0.filter(|mark| text.contains(*mark)) else {
            return Cow::Borrowed(text);
        };
        let mut parts = text.split(mark);
        let mut unmarked = parts.next().unwrap_or_default().to_owned();
        for part in parts {
            let (digits, rest) = part.split_at_checked(4).unwrap_or((part, ""));
            if digits == digits_of(mark) {
                unmarked.push(mark);
            } else {
                unmarked.push_str(&in_place_of(digits));
            }
            unmarked.push_str(rest);
        }
        Cow::Owned(unmarked)
    }
}

/// A value in which no text is cut.
impl From<Value> for ExactJson {
    fn from(value: Value) -> Self {
        Self {
            value,
            halves: Halves(None),
        }
    }
}

fn digits_of(mark: char) -> String {
    format!("{:04x}", u32::from(mark))
}

fn without_position(error: &serde_json::Error) -> serde_json::Error {
    let position = format!(" at line {} column {}", error.line(), error.column());
    let message = error.to_string();
    serde_json::Error::custom(message.strip_suffix(&position).unwrap_or(&message))
}

/// The text with what `serde_json` refuses replaced, or `None` when there is no such thing. What is no JSON stays so.
/// `in_place_of` gives what stands for a half.
fn replaced(text: &str, in_place_of: &dyn Fn(u16) -> String) -> Option<String> {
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
            b'\\' if is_in_string => {
                let (length, half) = escape_at(bytes.get(position..)?);
                (length, half.map(in_place_of))
            }
            b'-' | b'0'..=b'9' if !is_in_string => {
                let (length, is_out_of_range) = number_at(text.get(position..)?);
                let is_negative = *byte == b'-';
                (
                    length,
                    is_out_of_range.then(|| format!(r#"{{"{}":{is_negative}}}"#, *OUT_OF_RANGE)),
                )
            }
            _ => (1, None),
        };
        if let Some(replacement) = replacement {
            replaced.push_str(text.get(copied..position)?);
            replaced.push_str(&replacement);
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

/// The length of the escape that begins here, and its unit when it is half of a pair.
fn escape_at(bytes: &[u8]) -> (usize, Option<u16>) {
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
    (6, is_half.then_some(unit))
}

/// The UTF-16 unit of an escape such as `\u00e9`.
fn escaped_unit(bytes: &[u8]) -> Option<u16> {
    let digits = bytes.strip_prefix(b"\\u")?.get(..4)?;
    if !digits.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    u16::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
}

/// The length of the number that begins here, and whether it is out of range.
fn number_at(text: &str) -> (usize, bool) {
    let is_part = |character: char| matches!(character, '0'..='9' | '-' | '+' | '.' | 'e' | 'E');
    let length = text.find(|character| !is_part(character)).unwrap_or(text.len());
    let number = text.get(..length).unwrap_or_default();
    let is_infinite = number.parse().is_ok_and(f64::is_infinite);
    // Rust reads numbers that are none in JSON, such as `01e400`.
    let is_json = || serde_json::from_str::<IgnoredAny>(number).is_ok();
    (length, is_infinite && is_json())
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::{Value, json};

    use super::{
        ExactJson, Halves, down_to, from_str, from_str_apart, in_order, infinity_of, is_out_of_range, members,
    };

    #[test]
    fn a_text_that_was_written_with_the_replacement_character_has_no_half() {
        for (json, expected) in [
            (r#"["\ud800"]"#, true),
            (r#"{"\udfff":1}"#, true),
            (r#""\ufffd \ud83d\ude00""#, false),
            (r#""\\ud800""#, false),
            (r"\ud800", false),
        ] {
            assert_eq!(super::has_half(json), expected, "{json}");
        }
    }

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
    fn every_half_can_be_told_from_the_others() {
        let halves: Vec<String> = (0xD800..=0xDFFF).map(|half| format!("\"\\u{half:04x}\"")).collect();
        let mut texts: Vec<String> = from_str_apart(&format!("[{}]", halves.join(","))).unwrap();
        assert!(texts.iter().all(|text| text.encode_utf16().count() == 1));
        assert!(texts.is_sorted(), "in the order of JavaScript");
        texts.dedup();
        assert_eq!(texts.len(), halves.len());
        assert!(!texts.contains(&char::REPLACEMENT_CHARACTER.to_string()));
        // Nothing else reads otherwise.
        let whole = r#"{"\ufffd": ["\ud83d\ude00 \\ud800", 1.5, 1e400]}"#;
        assert_eq!(
            from_str_apart::<Value>(whole).unwrap(),
            from_str::<Value>(whole).unwrap()
        );
    }

    #[test]
    fn a_number_out_of_range_is_marked_and_is_neither_a_number_nor_a_null_nor_a_text() {
        for (text, infinity) in [
            ("1e400", f64::INFINITY),
            ("-1E+400", f64::NEG_INFINITY),
            (&"9".repeat(400), f64::INFINITY),
        ] {
            let value: Value = from_str(text).unwrap();
            assert!(is_out_of_range(&value), "{text}");
            assert_eq!(infinity_of(&value), Some(infinity), "{text}");
            assert!(!value.is_null() && !value.is_number() && !value.is_string() && !value.is_array());
        }
        let value: Value = from_str(r#"{"a":1e400,"b":"1e400","c":[-1.5e999, 1e308, 1e-400]}"#).unwrap();
        assert!(is_out_of_range(&value["a"]) && is_out_of_range(&value["c"][0]));
        assert_eq!(
            (&value["b"], &value["c"][1], &value["c"][2]),
            (&json!("1e400"), &json!(1e308), &json!(0.0))
        );
        let written_by_somebody = json!({ "ai-usage: number out of range": null });
        for other in [value, json!(null), json!({}), written_by_somebody, json!(f64::MAX)] {
            assert!(!is_out_of_range(&other), "{other}");
        }
    }

    #[derive(Debug, Deserialize)]
    struct Line {
        title: String,
        size: Option<f64>,
    }

    #[test]
    fn a_known_shape_ignores_what_it_does_not_read_and_refuses_a_number_out_of_range_that_it_does() {
        let line: Line = from_str(r#"{"title": "cut \ud83d", "size": 2, "other": ["\udc00", 1e400]}"#).unwrap();
        assert_eq!((line.title.as_str(), line.size), ("cut \u{fffd}", Some(2.0)));
        for text in [
            r#"{"title": "one", "size": 1e400}"#,
            r#"{"title": 1e400, "size": null}"#,
        ] {
            assert!(from_str::<Line>(text).is_err(), "{text}");
        }
    }

    #[test]
    fn exact_json_tells_the_halves_apart_and_spells_them_as_they_were() {
        for text in [
            r#"{"a":"cut \ud83d","b":["\udc00","é\ud83d\ude00"],"c":1}"#,
            r#""\ud800\ud800ab""#,
            r#""a text of its own that begins with the first mark \ufdd0d800, and a half \ud800""#,
            r#"{"plain":"\u00e9"}"#,
        ] {
            let json = ExactJson::read(text).unwrap();
            // As JavaScript writes it: only a half keeps its escape.
            let expected = text
                .replace(r"\ud83d\ude00", "\u{1f600}")
                .replace(r"\ufdd0", "\u{fdd0}")
                .replace(r"\u00e9", "é");
            assert_eq!(json.spelled(&json.value().to_string()), expected);
        }
        let json = ExactJson::read(r#"["\ud83d", "a\udc00b\ud800", "whole"]"#).unwrap();
        let texts: Vec<&str> = json
            .value()
            .as_array()
            .unwrap()
            .iter()
            .map(|text| text.as_str().unwrap())
            .collect();
        assert_ne!(texts[0], "\u{fffd}");
        let stored: Vec<_> = texts.iter().map(|text| json.stored(text)).collect();
        assert_eq!(stored, ["\u{fffd}", "a\u{fffd}b\u{fffd}", "whole"]);
        assert_eq!(json.stored_value().into_owned(), json!(stored));
        let nested = ExactJson::read(r#"{"a\ud83d":[{"b":"\udc00"},1,null]}"#).unwrap();
        let stored = json!({ "a\u{fffd}": [{ "b": "\u{fffd}" }, 1, null] });
        assert_eq!(nested.stored_value().into_owned(), stored);
        assert!(ExactJson::read("{\"a\": ").is_err());
    }

    #[test]
    fn a_value_that_is_made_of_a_text_keeps_its_halves() {
        let second = |items: Vec<String>, halves: Halves| {
            let text = items.get(1)?;
            Some(json!([text, halves.stored(text)]))
        };
        let made = ExactJson::made_of(r#"["\ufdd0","cut \ud83d"]"#, second)
            .unwrap()
            .unwrap();
        assert_eq!(
            made.spelled(&made.value().to_string()),
            "[\"cut \\ud83d\",\"cut \u{fffd}\"]"
        );
        assert!(ExactJson::made_of(r#"["\ud83d"]"#, second).unwrap().is_none());
        assert!(ExactJson::made_of(r#"{"a":"\ud83d"}"#, second).is_err());
    }

    #[test]
    fn only_a_half_in_the_named_sections_returns_from_its_private_character() {
        let file = ExactJson::read(r#"{"one":[{"\ud800":["\udfff"]}],"two":"\ud83d","other":"\udc00"}"#).unwrap();
        // The first and last private characters came from halves, in a key and a value.
        // The mark of the file can also occur literally in the new text.
        let page = json!({ "\u{e7ff}": ["\u{e000}\u{e03d}", "\u{e400}\u{e800}", "\u{fdd0}d800"] });
        let saved = file.adopted_from_apart(page.clone(), &["one", "two"]);
        let written = file.spelled(&saved.to_string()).into_owned();
        assert_eq!(
            written,
            "{\"\\udfff\":[\"\\ud800\\ud83d\",\"\u{e400}\u{e800}\",\"\u{fdd0}d800\"]}"
        );
        assert_eq!(from_str_apart::<Value>(&written).unwrap(), page);
        assert_eq!(file.spelled(&file.adopted(page.clone()).to_string()), page.to_string());
    }

    #[test]
    fn a_value_from_elsewhere_keeps_its_texts_beside_a_cut_one() {
        let json = ExactJson::read(r#"["\ud83d"]"#).unwrap();
        let half = json.value()[0].clone();
        let other = json!({ "\u{fdd0}d83d": ["\u{fdd0}", "\u{fdd1}", 1, null, true] });
        let both = json!([half, json.adopted(other.clone())]).to_string();
        let written = json.spelled(&both);
        // As JavaScript writes them: only a half is escaped.
        let expected = r#"["\ud83d",{"@d83d":["@","+",1,null,true]}]"#;
        assert_eq!(written, expected.replace('@', "\u{fdd0}").replace('+', "\u{fdd1}"));
        assert_eq!(from_str::<Value>(&written).unwrap()[1], other);
        let adopted = json.adopted("a\u{fdd0}b".into());
        assert_eq!(json.stored(adopted.as_str().unwrap()), "a\u{fdd0}b");
        // Without a cut text, nothing is told apart.
        let plain = ExactJson::read(r#""\u00e9""#).unwrap();
        assert_eq!(plain.adopted(other.clone()), other);
    }

    #[test]
    fn a_cut_text_is_refused_when_nothing_is_left_to_mark_it_with() {
        let marks: String = ('\u{fdd0}'..='\u{fdef}').collect();
        assert!(ExactJson::read(&format!(r#""{marks} \ud800""#)).is_err());
        let whole = ExactJson::read(&format!(r#""{marks} \ud83d\ude00""#)).unwrap();
        assert_eq!(whole.value(), &json!(format!("{marks} 😀")));
    }

    #[test]
    fn a_repeated_member_has_its_last_value() {
        let line: Line = from_str(r#"{"title": "one", "size": 1, "title": "two", "size": null}"#).unwrap();
        assert_eq!((line.title.as_str(), line.size), ("two", None));
        // Two names in JavaScript, which tells the halves apart.
        assert_eq!(
            from_str::<Value>(r#"{"\ud800": 1, "\udc00": 2}"#).unwrap(),
            json!({ "\u{fffd}": 2 })
        );
    }

    #[test]
    fn an_error_counts_in_the_text_it_was_given_or_not_at_all() {
        let error = from_str::<Value>(r#"{"title": "one", x}"#).unwrap_err();
        assert_eq!((error.line(), error.column()), (1, 18));
        for text in [r#"{"title": "\ud800", x}"#, r#"{"size": 1e400, x}"#] {
            let error = from_str::<Value>(text).unwrap_err();
            assert_eq!(error.to_string(), "key must be a string", "{text}");
            assert_eq!((error.line(), error.column()), (0, 0));
        }
    }

    #[test]
    fn any_value_is_read_down_to_the_levels_that_are_asked_for() {
        let deep = format!("{}{}", "[".repeat(5_000), "]".repeat(5_000));
        for (text, levels, expected) in [
            (format!(r#"[{{"a":1,"b":{deep}}}]"#), 2, json!([{ "a": 1, "b": [] }])),
            (
                format!(r#" {{"a":[{deep},"cut \ud83d"]}} "#),
                2,
                json!({ "a": [[], "cut \u{fffd}"] }),
            ),
            (deep.clone(), 1, json!([[]])),
            (deep, 0, json!([])),
            ("1".to_owned(), 0, json!(1)),
        ] {
            assert_eq!(down_to(&text, levels).unwrap(), expected, "{levels}");
        }
        assert!(is_out_of_range(&down_to("[1e999]", 2).unwrap()[0]));
        for text in ["", "[1,]", "[] []", r#"["\ud800",]"#] {
            assert!(down_to(text, 1).is_err(), "{text}");
        }
    }

    #[test]
    fn of_an_object_only_what_is_asked_for_is_read() {
        let deep = format!("{}{}", "[".repeat(400), "]".repeat(400));
        let text = format!(
            r#" {{"other":{deep},"b":{{"list":[1,[2,[3]]],"object":{{"c":{{"d":1}}}}}},"a":"cut \ud83d","b":{{"more":{{"e":[{deep}],"f":-0.0}}}},"\ud800":1e999}} "#
        );
        let expected = json!({ "b": { "more": { "e": [], "f": -0.0 } }, "a": "cut \u{fffd}" });
        assert_eq!(members(&text, &["a", "b", "z"], 2).unwrap(), expected);
        let whole = json!({ "a": [1, -1, 1.5, true, null, "x", { "b": [] }] });
        assert_eq!(members(&whole.to_string(), &["a"], 3).unwrap(), whole);
        assert_eq!(members(&whole.to_string(), &["a"], 0).unwrap(), json!({ "a": [] }));
        assert!(is_out_of_range(&members(r#"{"a":1e999}"#, &["a"], 1).unwrap()["a"]));
        assert!(members("1e999", &["a"], 1).is_err());
        for text in [
            "[]",
            "1",
            "null",
            "\"a\"",
            "{} {}",
            r#"{"a":1,}"#,
            r#"{"b":[1,]}"#,
            r#"{"a":"\ud800",}"#,
            "",
        ] {
            assert!(members(text, &["a"], 1).is_err(), "{text}");
        }
    }

    #[test]
    fn names_that_are_indexes_come_first() {
        let object = json!({ "b": 1, "10": 2, "a": 3, "2": 4, "01": 5, "0": 6, "-1": 7 });
        let names: Vec<&str> = in_order(object.as_object().unwrap())
            .iter()
            .map(|(name, _)| name.as_str())
            .collect();
        assert_eq!(names, ["0", "2", "10", "b", "a", "01", "-1"]);
    }

    #[test]
    fn lists_are_read_127_levels_deep() {
        let nested = |levels: usize| format!("{}{}", "[".repeat(levels), "]".repeat(levels));
        assert!(from_str::<Value>(&nested(127)).is_ok());
        assert!(from_str::<Value>(&nested(128)).is_err());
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
