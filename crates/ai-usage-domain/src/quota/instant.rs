//! Instants as JavaScript reads and writes them, over the whole range of its dates.
//!
//! `jiff::Timestamp` ends in 9999, and what a provider sends or the store holds may be later. An instant is a number of
//! milliseconds since 1970 here, and its text the one of `Date.toISOString`: `2026-07-15T10:00:00.000Z`.

use jiff::SignedDuration;
use jiff::civil::DateTime;
use jiff::tz::{AmbiguousOffset, TimeZone};

/// The furthest a JavaScript date goes from 1970, both ways.
const MAX_EPOCH_MS: i64 = 8_640_000_000_000_000;
const MS_PER_DAY: i64 = 86_400_000;

/// The text of an instant, or `None` past the range of JavaScript dates.
pub fn instant_text(epoch_ms: i64) -> Option<String> {
    if !(-MAX_EPOCH_MS..=MAX_EPOCH_MS).contains(&epoch_ms) {
        return None;
    }
    let (year, month, day) = civil_of(epoch_ms.div_euclid(MS_PER_DAY));
    let time = epoch_ms.rem_euclid(MS_PER_DAY);
    let (seconds, ms) = (time / 1000, time % 1000);
    let (hour, minute, second) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    let year = match year {
        0..=9999 => format!("{year:04}"),
        10_000.. => format!("+{year:06}"),
        _ => format!("-{:06}", year.abs()),
    };
    Some(format!(
        "{year}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{ms:03}Z"
    ))
}

/// Reads an ISO 8601 instant: a day alone (its midnight in UTC), or a day, a time and an offset from UTC.
///
/// What it reads, it reads as `new Date(text)` does. That one also takes a time without an offset, for which there is
/// [`instant_ms_in`], and texts in other formats, which are no instant here.
pub fn instant_ms(text: &str) -> Option<i64> {
    match Written::read(text)? {
        Written::Instant(epoch_ms) => Some(epoch_ms),
        Written::Local(_) => None,
    }
}

/// Reads the same, and a day with a time but no offset as a time of this zone, up to the year 9999.
///
/// A time that the clocks skip is read with the offset of before, and one that they show twice is the first one.
pub fn instant_ms_in(text: &str, zone: &TimeZone) -> Option<i64> {
    match Written::read(text)? {
        Written::Instant(epoch_ms) => Some(epoch_ms),
        Written::Local(civil_ms) => {
            let since_1970 = SignedDuration::from_millis(civil_ms);
            let civil = DateTime::constant(1970, 1, 1, 0, 0, 0, 0).checked_add(since_1970);
            // Only the offset is asked for: a `Timestamp` ends a day before the year does.
            let offset = match zone.to_ambiguous_timestamp(civil.ok()?).offset() {
                AmbiguousOffset::Unambiguous { offset } => offset,
                AmbiguousOffset::Gap { before, .. } | AmbiguousOffset::Fold { before, .. } => before,
            };
            Some(civil_ms - i64::from(offset.seconds()) * 1000)
        }
    }
}

/// What a text says, in milliseconds since 1970.
enum Written {
    Instant(i64),
    /// As a clock on the wall shows it. The text does not say where.
    Local(i64),
}

impl Written {
    fn read(text: &str) -> Option<Self> {
        let mut text = Reader(text.as_bytes());
        let year = match text.next_if(|byte| matches!(byte, b'+' | b'-')) {
            None => text.number(4)?,
            Some(b'+') => text.number(6)?,
            Some(_) => -text.number(6).filter(|year| *year != 0)?,
        };
        text.expect(b'-')?;
        let month = text.number(2).filter(|month| (1..=12).contains(month))?;
        text.expect(b'-')?;
        // A day past the end of its month runs into the next one.
        let day = text.number(2).filter(|day| (1..=31).contains(day))?;
        let mut epoch_ms = (days_to_month(year, month) + day - 1) * MS_PER_DAY;
        if !text.0.is_empty() {
            text.next_if(|byte| matches!(byte, b'T' | b't' | b' '))?;
            epoch_ms += time_ms(&mut text)?;
            if text.0.is_empty() {
                return Some(Self::Local(epoch_ms));
            }
            epoch_ms -= offset_ms(&mut text)?;
        }
        let is_whole = text.0.is_empty();
        (is_whole && (-MAX_EPOCH_MS..=MAX_EPOCH_MS).contains(&epoch_ms)).then_some(Self::Instant(epoch_ms))
    }
}

fn time_ms(text: &mut Reader<'_>) -> Option<i64> {
    let hour = text.number(2)?;
    text.expect(b':')?;
    let minute = text.number(2).filter(|minute| *minute < 60)?;
    let mut second = 0;
    let mut ms = 0;
    let mut has_smaller_part = false;
    if text.next_if(|byte| byte == b':').is_some() {
        second = text.number(2).filter(|second| *second < 60)?;
        if text.next_if(|byte| byte == b'.').is_some() {
            let mut unit = 100;
            text.digit().inspect(|digit| ms += digit * unit)?;
            while let Some(digit) = text.digit() {
                unit /= 10;
                ms += digit * unit;
                has_smaller_part |= unit == 0 && digit != 0;
            }
        }
    }
    let time = ((hour * 60 + minute) * 60 + second) * 1000 + ms;
    // The midnight that ends the day is written `24:00`, and nothing comes after it.
    (time < MS_PER_DAY || (time == MS_PER_DAY && !has_smaller_part)).then_some(time)
}

fn offset_ms(text: &mut Reader<'_>) -> Option<i64> {
    let sign = match text.next_if(|byte| matches!(byte, b'Z' | b'z' | b'+' | b'-'))? {
        b'+' => 1,
        b'-' => -1,
        _ => return Some(0),
    };
    let hours = text.number(2).filter(|hours| *hours < 24)?;
    text.next_if(|byte| byte == b':');
    let minutes = text.number(2).filter(|minutes| *minutes < 60)?;
    Some(sign * (hours * 60 + minutes) * 60_000)
}

struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn next_if(&mut self, is_wanted: impl Fn(u8) -> bool) -> Option<u8> {
        let (first, rest) = self.0.split_first()?;
        if !is_wanted(*first) {
            return None;
        }
        self.0 = rest;
        Some(*first)
    }

    fn expect(&mut self, byte: u8) -> Option<()> {
        self.next_if(|next| next == byte).map(|_| ())
    }

    fn digit(&mut self) -> Option<i64> {
        self.next_if(|byte| byte.is_ascii_digit())
            .map(|byte| i64::from(byte - b'0'))
    }

    /// Exactly this many digits.
    fn number(&mut self, digits: usize) -> Option<i64> {
        (0..digits).try_fold(0, |number, _| Some(number * 10 + self.digit()?))
    }
}

/// Days from 1970 to the first of a month, in the proleptic Gregorian calendar. Years start in March, so that the leap
/// day is the last one: see "`chrono`-Compatible Low-Level Date Algorithms" by Howard Hinnant.
fn days_to_month(year: i64, month: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468
}

/// The year, month and day that many days after 1970-01-01. The inverse of [`days_to_month`].
fn civil_of(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day_of_era = days.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = (shifted_month + 2) % 12 + 1;
    let year = era * 400 + year_of_era + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Option<String> {
        instant_text(instant_ms(text)?)
    }

    /// The right column is what `new Date(text)` gives under Bun 1.4.5.
    #[test]
    fn instants_are_read_as_javascript_reads_them() {
        for (text, expected) in [
            ("2026-07-15T13:00:00Z", Some("2026-07-15T13:00:00.000Z")),
            ("2026-07-15T13:00:00+00:00", Some("2026-07-15T13:00:00.000Z")),
            ("2026-07-15T13:00:00.123999+00:00", Some("2026-07-15T13:00:00.123Z")),
            ("2026-07-15T13:00:00.9999999Z", Some("2026-07-15T13:00:00.999Z")),
            ("2026-07-15T13:00:00.5Z", Some("2026-07-15T13:00:00.500Z")),
            ("2026-07-15T13:00:00+0200", Some("2026-07-15T11:00:00.000Z")),
            ("2026-07-15 13:00:00+00:00", Some("2026-07-15T13:00:00.000Z")),
            ("2026-07-15t13:00:00z", Some("2026-07-15T13:00:00.000Z")),
            ("2026-07-15T13:00Z", Some("2026-07-15T13:00:00.000Z")),
            ("2026-07-15", Some("2026-07-15T00:00:00.000Z")),
            ("2026-07-15T24:00:00Z", Some("2026-07-16T00:00:00.000Z")),
            ("2026-02-30T00:00:00Z", Some("2026-03-02T00:00:00.000Z")),
            ("2026-02-29T00:00:00Z", Some("2026-03-01T00:00:00.000Z")),
            ("2026-07-15T13:00:00-23:59", Some("2026-07-16T12:59:00.000Z")),
            ("+012026-07-15T13:00:00Z", Some("+012026-07-15T13:00:00.000Z")),
            ("-000001-07-15T13:00:00Z", Some("-000001-07-15T13:00:00.000Z")),
            ("+275760-09-13T00:00:00Z", Some("+275760-09-13T00:00:00.000Z")),
            ("0000-01-01T00:00:00Z", Some("0000-01-01T00:00:00.000Z")),
            ("+275760-09-13T00:00:00.001Z", None),
            ("275760-09-13T00:00:00Z", None),
            ("-000000-07-15T13:00:00Z", None),
            ("2026-07-15T13Z", None),
            ("2026-07-15T13:00:00+02", None),
            ("2026-07-15T24:00:00.0000Z", Some("2026-07-16T00:00:00.000Z")),
            ("2026-07-15T24:00:01Z", None),
            ("2026-07-15T24:00:00.001Z", None),
            ("2026-07-15T24:00:00.0001Z", None),
            ("2026-07-15T13:60:00Z", None),
            ("2026-07-15T13:00:60Z", None),
            ("2026-07-15T13:00:00+24:00", None),
            ("2026-07-15T13:00:00+14:60", None),
            ("2026-07-15T13:00:00.Z", None),
            ("2026-07-15T13:00:00,5Z", None),
            (" 2026-07-15T13:00:00Z", None),
            ("2026-07-15T13:00:00Z ", None),
            ("2026-7-5T13:00:00Z", None),
            ("1789000000", None),
            ("true", None),
            ("", None),
        ] {
            assert_eq!(read(text).as_deref(), expected, "{text:?}");
        }
    }

    /// The right column is what `new Date(text)` gives under Bun 1.4.5 in this zone.
    #[test]
    fn a_time_without_an_offset_is_one_of_the_zone() {
        let zone = TimeZone::get("Europe/Paris").unwrap();
        for (text, expected) in [
            ("2026-07-15T13:00:00", Some("2026-07-15T11:00:00.000Z")),
            ("2026-07-15 13:00:00", Some("2026-07-15T11:00:00.000Z")),
            ("2026-07-15T13:00", Some("2026-07-15T11:00:00.000Z")),
            ("2026-07-15t13:00:00.5", Some("2026-07-15T11:00:00.500Z")),
            ("2026-07-15T24:00:00", Some("2026-07-15T22:00:00.000Z")),
            ("2026-03-29T02:30:00", Some("2026-03-29T01:30:00.000Z")),
            ("2026-10-25T02:30:00", Some("2026-10-25T00:30:00.000Z")),
            ("2026-02-30T10:00:00", Some("2026-03-02T09:00:00.000Z")),
            ("0001-01-01T00:00:00", Some("0000-12-31T23:50:39.000Z")),
            ("9999-12-31T23:59:59", Some("9999-12-31T22:59:59.000Z")),
            ("2026-07-15T24:00:00.0001", None),
            ("2026-07-15T13:00:00Z", Some("2026-07-15T13:00:00.000Z")),
            ("2026-07-15", Some("2026-07-15T00:00:00.000Z")),
            ("2026-07-15T13", None),
        ] {
            let read = instant_ms_in(text, &zone).and_then(instant_text);
            assert_eq!(read.as_deref(), expected, "{text:?}");
        }
        assert_eq!(instant_ms("2026-07-15T13:00:00"), None);
    }

    /// `new Date` reads both. The first is past the years of the zones, and the second it guesses.
    #[test]
    fn some_texts_are_no_instant_here() {
        for text in ["+012026-07-15T13:00:00", "Jul 15 2026 13:00 GMT"] {
            assert_eq!(instant_ms_in(text, &TimeZone::UTC), None);
        }
    }

    #[test]
    fn every_day_is_written_as_it_is_read() {
        for days in (-100_000_000..=100_000_000).step_by(9_973) {
            let epoch_ms = days * MS_PER_DAY + 45_296_789;
            if let Some(text) = instant_text(epoch_ms) {
                assert_eq!(instant_ms(&text), Some(epoch_ms), "{text}");
            }
        }
        assert_eq!(instant_text(MAX_EPOCH_MS + 1), None);
        assert_eq!(instant_text(0).as_deref(), Some("1970-01-01T00:00:00.000Z"));
        assert_eq!(instant_text(-1).as_deref(), Some("1969-12-31T23:59:59.999Z"));
    }
}
