//! The members of a record, read as the TypeScript application reads them: what has another type is not there.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::trimmed;
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use jiff::tz::TimeZone;
use serde_json::Value;

/// A text with something in it, without the blanks around it.
pub(super) fn text<'a>(record: &'a Value, name: &str) -> Option<&'a str> {
    some_text(record.get(name)?.as_str()?)
}

pub(super) fn some_text(text: &str) -> Option<&str> {
    let text = trimmed(text);
    (!text.is_empty()).then_some(text)
}

pub(super) fn is(record: &Value, name: &str, expected: &str) -> bool {
    record.get(name).and_then(Value::as_str) == Some(expected)
}

pub(super) fn object<'a>(record: &'a Value, name: &str) -> Option<&'a Value> {
    record.get(name).filter(|value| value.is_object())
}

/// The object that a text holds.
pub(super) fn object_in(text: &str) -> Option<Value> {
    json_input::from_str(text).ok().filter(Value::is_object)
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
