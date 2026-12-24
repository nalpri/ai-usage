//! The members of a record, read as the TypeScript application reads them: what has another type is not there.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use jiff::tz::TimeZone;
use serde_json::Value;

/// A number out of range is none, though a [`Value`] holds it as one.
pub(super) fn is_object(value: &Value) -> bool {
    value.is_object() && !json_input::is_out_of_range(value)
}

/// The object that a text holds.
pub(super) fn object_in(text: &str) -> Option<Value> {
    json_input::from_str(text).ok().filter(is_object)
}

pub(super) fn object<'a>(record: &'a Value, name: &str) -> Option<&'a Value> {
    record.get(name).filter(|value| is_object(value))
}

pub(super) fn text<'a>(record: &'a Value, name: &str) -> Option<&'a str> {
    record.get(name)?.as_str()
}

/// A text with at least one character.
pub(super) fn some_text<'a>(record: &'a Value, name: &str) -> Option<&'a str> {
    text(record, name).filter(|text| !text.is_empty())
}

pub(super) fn is(record: &Value, name: &str, expected: &str) -> bool {
    text(record, name) == Some(expected)
}

pub(super) fn is_true(record: &Value, name: &str) -> bool {
    record.get(name) == Some(&Value::Bool(true))
}

/// The items of the content of a message, when it is a list.
pub(super) fn blocks(message: &Value) -> &[Value] {
    let content = message.get("content").and_then(Value::as_array);
    content.map(Vec::as_slice).unwrap_or_default()
}

/// Whether an `if` of JavaScript takes the value.
pub(super) fn is_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(number)) => number.as_f64() != Some(0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(_) | Value::Object(_)) => true,
    }
}

/// A whole number that is not negative, and that JavaScript holds exactly.
pub(super) fn count(value: &Value) -> Option<u64> {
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

/// A counter that may be left out, which is none at all. `None` when it is there and is no counter.
pub(super) fn count_or_zero(record: &Value, name: &str) -> Option<u64> {
    record.get(name).filter(|value| !value.is_null()).map_or(Some(0), count)
}

/// A text with a date, or milliseconds since 1970.
pub(super) fn instant(value: Option<&Value>, zone: &TimeZone) -> Option<Instant> {
    let value = value?;
    match value.as_str() {
        Some(text) => Instant::from_ms(instant_ms_in(text, zone)?),
        None => instant_of_ms(value.as_f64()?),
    }
}

pub(super) fn instant_of_ms(ms: f64) -> Option<Instant> {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "past the range of an integer, it is past the one of dates too"
    )]
    let whole = ms as i64;
    ms.is_finite().then(|| Instant::from_ms(whole)).flatten()
}
