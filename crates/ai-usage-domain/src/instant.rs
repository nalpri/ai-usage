//! An instant that JavaScript can hold too, which is what the stored rows date their Sessions with.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer, de};

use crate::quota::instant::{instant_ms, instant_text};

/// Milliseconds since 1970, within the range of JavaScript dates. Its text is the one of `Date.toISOString`.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct Instant(i64);

impl Instant {
    /// The furthest a JavaScript date goes from 1970, both ways.
    const MAX_MS: i64 = 8_640_000_000_000_000;

    pub const fn from_ms(epoch_ms: i64) -> Option<Self> {
        if -Self::MAX_MS <= epoch_ms && epoch_ms <= Self::MAX_MS {
            Some(Self(epoch_ms))
        } else {
            None
        }
    }

    /// Reads the text that [`fmt::Display`] writes, and no other spelling of the same instant.
    pub fn parse(text: &str) -> Option<Self> {
        let instant = Self::from_ms(instant_ms(text)?)?;
        (instant.to_string() == text).then_some(instant)
    }

    pub const fn ms(self) -> i64 {
        self.0
    }

    /// The start of its second.
    pub const fn whole_second(self) -> Self {
        Self(self.0 - self.0.rem_euclid(1000))
    }

    /// The difference as JavaScript gives it, negative when `earlier` is later.
    #[expect(
        clippy::cast_precision_loss,
        reason = "the range of dates is within the exact doubles, twice"
    )]
    pub fn ms_since(self, earlier: Self) -> f64 {
        (self.0 - earlier.0) as f64
    }
}

impl From<jiff::Timestamp> for Instant {
    fn from(timestamp: jiff::Timestamp) -> Self {
        // A timestamp goes from the year -9999 to 9999, and a JavaScript date further both ways.
        Self(timestamp.as_millisecond())
    }
}

impl fmt::Display for Instant {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&instant_text(self.0).ok_or(fmt::Error)?)
    }
}

impl Serialize for Instant {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Instant {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| de::Error::custom("a date that is no canonical instant"))
    }
}

#[cfg(test)]
mod tests {
    use super::Instant;

    #[test]
    fn only_the_canonical_text_of_an_instant_is_read() {
        for text in [
            "2026-07-15T10:00:00.000Z",
            "0000-01-01T00:00:00.000Z",
            "-271821-04-20T00:00:00.000Z",
            "+275760-09-13T00:00:00.000Z",
        ] {
            assert_eq!(Instant::parse(text).unwrap().to_string(), text);
        }
        for text in [
            "2026-07-15",
            "2026-07-15T10:00:00Z",
            "2026-07-15T12:00:00.000+02:00",
            "+002026-07-15T10:00:00.000Z",
            "+275760-09-13T00:00:00.001Z",
            "2026-02-30T00:00:00.000Z",
            "",
        ] {
            assert_eq!(Instant::parse(text), None, "{text}");
        }
        assert_eq!(Instant::from_ms(i64::MAX), None);
    }

    #[test]
    fn a_whole_second_is_never_later() {
        for (ms, expected) in [(1000, 1000), (1999, 1000), (0, 0), (-1, -1000), (-1000, -1000)] {
            assert_eq!(Instant::from_ms(ms).unwrap().whole_second().ms(), expected, "{ms}");
        }
    }
}
