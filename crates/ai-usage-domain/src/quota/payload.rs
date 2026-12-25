//! Untrusted JSON, read with the leniency of the TypeScript application: a number may come as text, and what cannot be
//! read is absent.

use jiff::tz::TimeZone;
use serde_json::{Map, Value};

use super::instant::{instant_ms_in, instant_text};
use crate::json_input::is_out_of_range;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// A text that is not blank, without the space around it.
pub(crate) fn text(value: Option<&Value>) -> Option<String> {
    let text = value?.as_str()?.trim_matches(is_space);
    (!text.is_empty()).then(|| text.to_owned())
}

const MAXIMUM_IDENTIFIER_UNITS: usize = 512;

/// What names an account at a provider. A text longer than any real one names nothing.
pub(crate) fn identifier(text: String) -> Option<String> {
    (text.encode_utf16().count() <= MAXIMUM_IDENTIFIER_UNITS).then_some(text)
}

pub(super) fn is_blank(text: &str) -> bool {
    text.trim_matches(is_space).is_empty()
}

/// What `String.trim` removes: the spaces of Unicode, less the "next line" control and with the byte order mark.
fn is_space(character: char) -> bool {
    character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}')
}

/// The members of an object. What stands for a number out of range is none.
pub(super) fn members(value: Option<&Value>) -> Option<&Map<String, Value>> {
    value.filter(|value| !is_out_of_range(value))?.as_object()
}

/// Whether the member is there with a value.
pub(super) fn is_given(value: Option<&Value>) -> bool {
    value.is_some_and(|value| !value.is_null())
}

/// A finite number, written as one or as text.
pub(super) fn number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => number_in(text),
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => None,
    }
    .filter(|number| number.is_finite())
}

/// `Number(text)`, less the blank text, which is no number here.
fn number_in(text: &str) -> Option<f64> {
    let text = text.trim_matches(is_space);
    for (prefixes, radix) in [(["0x", "0X"], 16), (["0o", "0O"], 8), (["0b", "0B"], 2)] {
        if let Some(digits) = prefixes.iter().find_map(|prefix| text.strip_prefix(prefix)) {
            // Past 32 bits it is no figure of a quota.
            let is_plain = !digits.starts_with('+');
            return if is_plain {
                u32::from_str_radix(digits, radix).ok().map(f64::from)
            } else {
                None
            };
        }
    }
    let is_decimal = text
        .bytes()
        .all(|byte| byte.is_ascii_digit() || matches!(byte, b'+' | b'-' | b'.' | b'e' | b'E'));
    if is_decimal { text.parse().ok() } else { None }
}

/// A whole number that JavaScript holds exactly. A text is not one.
pub(super) fn safe_integer(value: Option<&Value>) -> Option<i64> {
    let number = value?.as_f64()?;
    let is_safe = number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER;
    #[expect(clippy::cast_possible_truncation, reason = "a whole number within 2^53")]
    is_safe.then_some(number as i64)
}

/// A percentage held between 0 and 100. A window that stopped reporting one is not a window at zero.
pub(super) fn percent(value: Option<&Value>) -> Option<f64> {
    number(value).map(|number| if number > 0.0 { number.min(100.0) } else { 0.0 })
}

pub(super) fn remaining_percent(used_percent: Option<f64>) -> Option<f64> {
    used_percent.map(|used| 100.0 - used)
}

/// The text of an instant given in seconds since 1970, or as an ISO 8601 text.
pub(super) fn instant_of_seconds(value: Option<&Value>, zone: &TimeZone) -> Option<String> {
    match number(value) {
        Some(seconds) => instant_of_ms(seconds * 1000.0),
        None => instant_ms_in(value?.as_str()?, zone).and_then(instant_text),
    }
}

/// The text of an instant given as an ISO 8601 text, or in milliseconds since 1970.
pub(super) fn instant(value: Option<&Value>, zone: &TimeZone) -> Option<String> {
    instant_ms_of(value, zone).and_then(instant_text)
}

/// The same in milliseconds since 1970, which can be past the range of dates.
pub(super) fn instant_ms_of(value: Option<&Value>, zone: &TimeZone) -> Option<i64> {
    match value? {
        Value::Number(ms) => ms.as_f64().map(whole_ms),
        Value::String(text) => instant_ms_in(text, zone),
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => None,
    }
}

pub(super) fn instant_of_ms(ms: f64) -> Option<String> {
    instant_text(whole_ms(ms))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a date drops the fraction, and past 64 bits it is out of range either way"
)]
const fn whole_ms(ms: f64) -> i64 {
    ms as i64
}

/// The members in the order JavaScript gives them: the keys that are array indexes first and ascending, then the others
/// as they were written.
pub(super) fn values_in_order(members: &Map<String, Value>) -> Vec<&Value> {
    let mut entries: Vec<(&String, &Value)> = members.iter().collect();
    entries.sort_by_key(|(key, _)| index_of(key).unwrap_or(u32::MAX));
    entries.into_iter().map(|(_, value)| value).collect()
}

fn index_of(key: &str) -> Option<u32> {
    let is_plain = key == "0" || (!key.starts_with('0') && key.bytes().all(|byte| byte.is_ascii_digit()));
    if is_plain { key.parse().ok() } else { None }
}
