//! The columns of a database that another program writes, read as the TypeScript application reads them. A column has the
//! type that was written to it, whatever the table says.

use std::borrow::Cow;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::usage_row::MAX_EXACT_INTEGER;
use jiff::tz::TimeZone;
use rusqlite::types::ValueRef;

/// The longest name of a provider or of a model.
const MAX_NAME_UNITS: usize = 512;

pub(super) fn text(value: ValueRef<'_>) -> Option<Cow<'_, str>> {
    match value {
        ValueRef::Text(text) => Some(String::from_utf8_lossy(text)),
        ValueRef::Null | ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => None,
    }
}

/// A text with at least one character.
pub(super) fn some_text(value: ValueRef<'_>) -> Option<Cow<'_, str>> {
    text(value).filter(|text| !text.is_empty())
}

/// The name of a provider or of a model, or the mark of one that is not known.
pub(super) fn name(value: ValueRef<'_>) -> Cow<'_, str> {
    let name = text(value).map(|text| match text {
        Cow::Borrowed(text) => Cow::Borrowed(trimmed(text)),
        Cow::Owned(text) => Cow::Owned(trimmed(&text).to_owned()),
    });
    let is_name = |name: &Cow<'_, str>| !name.is_empty() && !is_longer(name, MAX_NAME_UNITS);
    name.filter(is_name).unwrap_or(Cow::Borrowed("?"))
}

/// A whole number that is not negative and that JavaScript holds exactly. None at all when it is left out, and `None` when
/// it is there and is no counter.
pub(super) fn count_or_zero(value: ValueRef<'_>) -> Option<u64> {
    match value {
        ValueRef::Null => Some(0),
        ValueRef::Integer(count) => u64::try_from(count).ok().filter(|count| *count <= MAX_EXACT_INTEGER),
        ValueRef::Real(count) => {
            #[expect(clippy::cast_precision_loss, reason = "2^53 - 1 is exact")]
            let is_count = count.fract() == 0.0 && (0.0..=MAX_EXACT_INTEGER as f64).contains(&count);
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "a whole number between 0 and 2^53"
            )]
            is_count.then_some(count as u64)
        }
        ValueRef::Text(_) | ValueRef::Blob(_) => None,
    }
}

/// An amount that is not negative. The outer `None` is one that is there and makes no sense, the inner one is none.
pub(super) fn amount(value: ValueRef<'_>) -> Option<Option<f64>> {
    #[expect(clippy::cast_precision_loss, reason = "JavaScript has no other number")]
    let amount = match value {
        ValueRef::Null => return Some(None),
        ValueRef::Integer(amount) => amount as f64,
        ValueRef::Real(amount) => amount,
        ValueRef::Text(_) | ValueRef::Blob(_) => return None,
    };
    (amount.is_finite() && amount >= 0.0).then_some(Some(amount))
}

/// Milliseconds since 1970, or a text with a date. A text without an offset is of this zone.
pub(super) fn instant(value: ValueRef<'_>, zone: &TimeZone) -> Option<Instant> {
    match value {
        ValueRef::Integer(ms) => Instant::from_ms(ms),
        #[expect(
            clippy::cast_possible_truncation,
            reason = "past the range of an integer, it is past the one of dates too"
        )]
        ValueRef::Real(ms) => ms.is_finite().then(|| Instant::from_ms(ms as i64)).flatten(),
        ValueRef::Text(_) => Instant::from_ms(instant_ms_in(&text(value)?, zone)?),
        ValueRef::Null | ValueRef::Blob(_) => None,
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;

    #[test]
    fn a_counter_is_a_whole_number_that_is_exact() {
        for (value, count) in [
            (ValueRef::Null, Some(0)),
            (ValueRef::Integer(7), Some(7)),
            (ValueRef::Real(7.0), Some(7)),
            (ValueRef::Real(-0.0), Some(0)),
            (ValueRef::Integer(9_007_199_254_740_991), Some(9_007_199_254_740_991)),
            (ValueRef::Integer(9_007_199_254_740_992), None),
            (ValueRef::Real(9_007_199_254_740_992.0), None),
            (ValueRef::Integer(-1), None),
            (ValueRef::Real(0.5), None),
            (ValueRef::Real(f64::INFINITY), None),
            (ValueRef::Text(b"7"), None),
            (ValueRef::Blob(b"7"), None),
        ] {
            assert_eq!(count_or_zero(value), count, "{value:?}");
        }
    }

    #[test]
    fn an_amount_that_is_left_out_is_not_one_that_makes_no_sense() {
        for (value, expected) in [
            (ValueRef::Null, Some(None)),
            (ValueRef::Integer(2), Some(Some(2.0))),
            (ValueRef::Real(0.25), Some(Some(0.25))),
            (ValueRef::Real(-0.25), None),
            (ValueRef::Real(f64::INFINITY), None),
            (ValueRef::Text(b"1"), None),
        ] {
            assert_eq!(amount(value), expected, "{value:?}");
        }
    }

    #[test]
    fn a_name_is_trimmed_and_bounded() {
        let long = "é".repeat(MAX_NAME_UNITS);
        assert_eq!(name(ValueRef::Text("\u{feff} a b\n".as_bytes())), "a b");
        assert_eq!(name(ValueRef::Text(long.as_bytes())), long);
        assert_eq!(name(ValueRef::Text(format!("{long}é").as_bytes())), "?");
        for value in [ValueRef::Text(b" "), ValueRef::Integer(1), ValueRef::Null] {
            assert_eq!(name(value), "?");
        }
    }

    #[test]
    fn a_date_is_a_number_or_a_text() {
        let zone = TimeZone::get("Asia/Tokyo").unwrap();
        let at = |value| instant(value, &zone).map(Instant::ms);
        assert_eq!(at(ValueRef::Integer(-5)), Some(-5));
        assert_eq!(at(ValueRef::Real(-5.9)), Some(-5));
        assert_eq!(at(ValueRef::Text(b"1970-01-01T00:00:01Z")), Some(1000));
        assert_eq!(at(ValueRef::Text(b"1970-01-01T09:00:00")), Some(0));
        for value in [
            ValueRef::Integer(8_640_000_000_000_001),
            ValueRef::Real(8.7e15),
            ValueRef::Real(f64::NAN),
            ValueRef::Text(b"5"),
            ValueRef::Null,
        ] {
            assert_eq!(at(value), None, "{value:?}");
        }
    }
}
