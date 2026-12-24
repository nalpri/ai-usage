//! The members of a record, read as the TypeScript application reads them: what has another type is not there.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use jiff::tz::TimeZone;
use serde_json::Value;

/// More than ten times what the longest known name has.
const MAX_NAME_UNITS: usize = 1024;

/// A text with something in it, without the blanks around it.
pub(super) fn text<'a>(record: &'a Value, name: &str) -> Option<&'a str> {
    some_text(record.get(name)?.as_str()?)
}

/// Whether a text can be the name of a model or of an effort. A longer one is none, and would be kept once for each phase
/// of a Session and each of its tasks.
pub(super) fn is_name(text: &str) -> bool {
    !is_longer(text, MAX_NAME_UNITS)
}

pub(super) fn some_text(text: &str) -> Option<&str> {
    let text = trimmed(text);
    (!text.is_empty()).then_some(text)
}

pub(super) fn is(record: &Value, name: &str, expected: &str) -> bool {
    record.get(name).and_then(Value::as_str) == Some(expected)
}

/// A number out of range is none, though a [`Value`] holds it as one.
pub(super) fn is_object(value: &Value) -> bool {
    value.is_object() && !json_input::is_out_of_range(value)
}

/// Whether `typeof` calls it a number.
pub(super) fn is_number(value: &Value) -> bool {
    value.is_number() || json_input::is_out_of_range(value)
}

pub(super) fn object<'a>(record: &'a Value, name: &str) -> Option<&'a Value> {
    record.get(name).filter(|value| is_object(value))
}

/// The object that a text holds.
pub(super) fn object_in(text: &str) -> Option<Value> {
    json_input::from_str(text).ok().filter(is_object)
}

/// A whole number that is not negative, and that JavaScript holds exactly.
pub(super) fn count(value: Option<&Value>) -> Option<u64> {
    let value = value?;
    if let Some(count) = value.as_u64() {
        return (count <= MAX_EXACT_INTEGER).then_some(count);
    }
    let number = value.as_f64()?;
    #[expect(clippy::cast_precision_loss, reason = "2^53 - 1 is exact")]
    let is_count = number.fract() == 0.0 && (0.0..=MAX_EXACT_INTEGER as f64).contains(&number);
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number between 0 and 2^53"
    )]
    is_count.then_some(number as u64)
}

/// An ISO 8601 text, or milliseconds since 1970.
pub(super) fn instant(value: Option<&Value>, zone: &TimeZone) -> Option<Instant> {
    let value = value?;
    match value.as_str() {
        Some(text) => Instant::from_ms(instant_ms_in(text, zone)?),
        None => instant_of_ms(value.as_f64()?),
    }
}

pub(super) fn instant_of_seconds(value: Option<&Value>) -> Option<Instant> {
    instant_of_ms(value?.as_f64()? * 1000.0)
}

fn instant_of_ms(ms: f64) -> Option<Instant> {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "past the range of an integer, it is past the one of dates too"
    )]
    Instant::from_ms(ms as i64)
}
