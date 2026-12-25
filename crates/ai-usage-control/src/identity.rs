//! The identifiers, instants and proofs of the protocol. Each has one shape, so a value of these types is a valid one.

use std::fmt;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_domain::instant as domain;
use ai_usage_platform::clock::Clock;
use jiff::civil::DateTime;
use jiff::{SignedDuration, Timestamp};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

use crate::bounds::LARGEST_INTEGER;
use crate::error::ContractError;
use crate::reading::Shaped;

macro_rules! identifier {
    ($(#[$meta:meta])* $name:ident, $expected:literal, $has_shape:expr) => {
        $(#[$meta])*
        #[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
        #[serde(transparent)]
        pub struct $name(String);

        impl $name {
            pub fn parse(text: &str) -> Result<Self, ContractError> {
                Self::from_text(text).ok_or_else(|| ContractError::invalid($expected))
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl Shaped for $name {
            const EXPECTED: &'static str = $expected;

            fn from_text(text: &str) -> Option<Self> {
                let has_shape: fn(&str) -> bool = $has_shape;
                has_shape(text).then(|| Self(text.to_owned()))
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.0)
            }
        }
    };
}

identifier!(
    /// One run of an engine.
    InstanceId,
    "Expected the identifier of an engine",
    is_opaque
);
identifier!(
    /// One command. An engine does not run it again under the same identifier, for as long as it remembers it.
    CommandId,
    "Expected the identifier of a command",
    is_opaque
);
identifier!(EventId, "Expected the identifier of an event", is_opaque);
identifier!(
    /// A file the web server left in the inbox of the engine.
    HandoffId,
    "Expected the identifier of a handoff",
    is_opaque
);
identifier!(
    /// One publication of the report.
    PublicationRevision,
    "Expected the revision of a publication",
    |text| begins_plain(text, 160, |byte| matches!(byte, b'.' | b'_' | b'-'))
);
identifier!(
    /// What the browser knows of a project source instead of its path.
    ProjectSourceReference,
    "Expected a project source reference",
    |text| text.strip_prefix("project-source:").is_some_and(is_digest)
);
identifier!(
    /// The SHA-256 of a merge file.
    DocumentDigest,
    "Expected the digest of a merge file",
    is_digest
);
identifier!(
    /// What the preview of a merge gives, and its confirmation has to give back.
    ConfirmationToken,
    "Expected the confirmation of a merge",
    |text| text.strip_prefix("v1.").is_some_and(is_digest)
);
identifier!(
    /// A Work thread, one of its links, or a command about it.
    WorkThreadId,
    "Expected the identifier of a Work thread",
    is_lower_case_uuid
);
identifier!(
    /// An instant as `Date.toISOString` writes it, up to the year 9999. No other spelling is one, so two of them compare
    /// as texts from the year 0 on.
    Instant,
    "Expected an instant in UTC with milliseconds",
    is_canonical_instant
);

identifier!(
    /// What an engine serves: one store with the configuration of one installation. It tells neither path.
    TargetId,
    "Expected the digest of a target",
    is_digest
);

impl TargetId {
    pub fn of(paths: &RuntimePaths) -> Self {
        let target = json!([paths.database.to_string_lossy(), paths.installation.to_string_lossy()]);
        Self(hex::encode(Sha256::digest(target.to_string())))
    }
}

impl InstanceId {
    pub fn random() -> Self {
        Self(Uuid::new_v4().to_string())
    }
}

impl CommandId {
    pub fn random() -> Self {
        Self(Uuid::new_v4().to_string())
    }
}

impl HandoffId {
    pub fn random() -> Self {
        Self(Uuid::new_v4().to_string())
    }
}

impl From<Timestamp> for Instant {
    fn from(instant: Timestamp) -> Self {
        Self(format!("{instant:.3}"))
    }
}

impl From<domain::Instant> for Instant {
    fn from(instant: domain::Instant) -> Self {
        Self(instant.to_string())
    }
}

impl Instant {
    pub fn now(clock: &Clock) -> Self {
        Self::from(clock.now())
    }

    /// The instant a text names in another spelling: a day, or an instant with its offset. What is smaller than a millisecond
    /// is left out, also before 1970.
    pub(crate) fn from_any_spelling(text: &str) -> Option<Self> {
        let (local, offset) = common_spelling(text)?;
        let local: DateTime = local.parse().ok()?;
        let instant = local.checked_sub(SignedDuration::from_mins(offset)).ok()?;
        Some(Self(format!("{instant:.3}Z")))
    }
}

/// Where a client stands in the numbered events of an engine, which is also the identifier of an event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ReplayCursor {
    /// After the event of this number.
    Engine(u64),
    /// After a status that was given when the last event had this number.
    Snapshot(u64),
}

impl ReplayCursor {
    pub fn parse(text: &str) -> Result<Self, ContractError> {
        let refused = || ContractError::invalid("Usage engine replay cursor is invalid.");
        let (kind, sequence) = text.split_once(':').ok_or_else(refused)?;
        let sequence = canonical_number(sequence).ok_or_else(refused)?;
        match kind {
            "engine" => Ok(Self::Engine(sequence)),
            "snapshot" => Ok(Self::Snapshot(sequence)),
            _ => Err(refused()),
        }
    }

    pub const fn sequence(self) -> u64 {
        match self {
            Self::Engine(sequence) | Self::Snapshot(sequence) => sequence,
        }
    }

    pub fn event_id(self) -> EventId {
        EventId(self.to_string())
    }
}

impl fmt::Display for ReplayCursor {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Engine(sequence) => write!(formatter, "engine:{sequence}"),
            Self::Snapshot(sequence) => write!(formatter, "snapshot:{sequence}"),
        }
    }
}

/// `Timestamp` ends some hours before the year 9999 does, and a JavaScript date goes on for much longer.
fn is_canonical_instant(text: &str) -> bool {
    ai_usage_domain::instant::Instant::parse(text).is_some()
}

/// The local date and time of a text and its offset in minutes, when `Date.parse` reads the text as `DateTime` does.
/// `DateTime` takes more: a date without hyphens, a comma before the fraction, a second of 60.
fn common_spelling(text: &str) -> Option<(&str, i64)> {
    let shape: String = text
        .chars()
        .map(|character| if character.is_ascii_digit() { '0' } else { character })
        .collect();
    let rest = shape.strip_prefix("0000-00-00")?;
    if rest.is_empty() {
        return Some((text, 0));
    }
    // With a space, `Date.parse` takes the first 100 years for some of the last two centuries.
    if rest.starts_with(' ') && text.starts_with("00") {
        return None;
    }
    let rest = rest.strip_prefix(['T', 't', ' '])?.strip_prefix("00:00")?;
    let zone = rest
        .strip_prefix(":00")
        .map_or(rest, |rest| match rest.strip_prefix(".0") {
            Some(fraction) => fraction.trim_start_matches('0'),
            None => rest,
        });
    let (local, offset) = text.split_at_checked(text.len() - zone.len())?;
    if local.get(16..19) == Some(":60") {
        return None;
    }
    match zone {
        "Z" | "z" => Some((local, 0)),
        "+00:00" | "-00:00" | "+0000" | "-0000" => {
            let part = |part: Option<&str>| part?.parse::<i64>().ok();
            let hours = part(offset.get(1..3)).filter(|hours| *hours < 24)?;
            let minutes = part(offset.get(offset.len() - 2..)).filter(|minutes| *minutes < 60)?;
            let offset_minutes = hours * 60 + minutes;
            Some((
                local,
                if offset.starts_with('-') {
                    -offset_minutes
                } else {
                    offset_minutes
                },
            ))
        }
        _ => None,
    }
}

fn is_opaque(text: &str) -> bool {
    begins_plain(text, 160, |byte| matches!(byte, b'.' | b'_' | b':' | b'-'))
}

/// ASCII letters and digits, with what `joins` accepts after the first one.
pub(crate) fn begins_plain(text: &str, maximum: usize, joins: fn(u8) -> bool) -> bool {
    text.len() <= maximum
        && text.bytes().next().is_some_and(|byte| byte.is_ascii_alphanumeric())
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || joins(byte))
}

/// Sixty-four lower-case hexadecimal digits.
pub(crate) fn is_digest(text: &str) -> bool {
    text.len() == 64 && is_lower_case_hexadecimal(text)
}

pub(crate) fn is_lower_case_hexadecimal(text: &str) -> bool {
    text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_lower_case_uuid(text: &str) -> bool {
    let lengths = text.split('-').map(str::len);
    lengths.eq([8, 4, 4, 4, 12]) && text.split('-').all(is_lower_case_hexadecimal)
}

/// A whole number written without a sign, a leading zero or anything else.
pub(crate) fn canonical_number(text: &str) -> Option<u64> {
    let is_canonical = text.bytes().all(|byte| byte.is_ascii_digit()) && (text == "0" || !text.starts_with('0'));
    let number = is_canonical.then(|| text.parse::<u64>().ok())??;
    (number <= LARGEST_INTEGER).then_some(number)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_instant_has_one_spelling() {
        for text in [
            "2026-12-23T10:00:00.000Z",
            "1970-01-01T00:00:00.001Z",
            "2024-02-29T23:59:59.999Z",
            "0000-01-01T00:00:00.000Z",
            "-000001-12-23T10:00:00.000Z",
            "9999-12-31T23:59:59.999Z",
            "+010000-01-01T00:00:00.000Z",
        ] {
            assert!(Instant::parse(text).is_ok(), "{text}");
        }
        for text in [
            "2026-12-23T10:00:00Z",
            "2026-12-23T10:00:00.0000Z",
            "2026-12-23 10:00:00.000Z",
            "2026-12-23t10:00:00.000z",
            "2026-12-23T10:00:00.000+00:00",
            "2026-12-23T24:00:00.000Z",
            "2026-02-29T10:00:00.000Z",
            "2026-12-23T10:00:60.000Z",
            "2026-12-23T10:00:00.000+02:00Z",
            "2026-12-23T10:00:00.000ZZ",
            "+002026-12-23T10:00:00.000Z",
            " 2026-12-23T10:00:00.000Z",
            "2026-12-23",
            "",
        ] {
            assert!(Instant::parse(text).is_err(), "{text}");
        }
    }

    #[test]
    fn another_spelling_names_the_same_instant() {
        for (text, expected) in [
            ("2026-12-23T10:00:00.000Z", Some("2026-12-23T10:00:00.000Z")),
            ("2026-12-23T12:00:00+02:00", Some("2026-12-23T10:00:00.000Z")),
            ("2026-12-23T10:00:00.1239Z", Some("2026-12-23T10:00:00.123Z")),
            ("2026-12-23 10:00:00.1999+02:00", Some("2026-12-23T08:00:00.199Z")),
            ("1969-12-31T23:59:59.9999Z", Some("1969-12-31T23:59:59.999Z")),
            ("9999-12-31T23:59:59.999Z", Some("9999-12-31T23:59:59.999Z")),
            ("9999-12-31T23:59:59.999+00:00", Some("9999-12-31T23:59:59.999Z")),
            ("0050-01-01T00:00:00Z", Some("0050-01-01T00:00:00.000Z")),
            ("0100-06-01 10:00Z", Some("0100-06-01T10:00:00.000Z")),
            ("2026-12-23T10:00-01:59", Some("2026-12-23T11:59:00.000Z")),
            ("2026-12-23", Some("2026-12-23T00:00:00.000Z")),
            ("2026-12-23T10:00Z", Some("2026-12-23T10:00:00.000Z")),
            ("2026-12-23 10:00:00z", Some("2026-12-23T10:00:00.000Z")),
            ("2026-12-23T10:00:00+0200", Some("2026-12-23T08:00:00.000Z")),
            ("2026-12-23T10:00+23:59", Some("2026-12-22T10:01:00.000Z")),
            ("2026-12-23T23:59:60Z", None),
            ("2026-12-23T23:59:60.000+02:00", None),
            ("20261223", None),
            ("20261223T100000Z", None),
            ("2026-12-23T10:00:00,5Z", None),
            ("2026-12-23T10:00:00.Z", None),
            ("2026-12-23T10Z", None),
            ("2026-12-23T10:00:00+02", None),
            ("2026-12-23T10:00:00+24:00", None),
            ("2026-12-23T10:00:00Z[UTC]", None),
            ("2026-12-23T10:00:00+01:00[Europe/Paris]", None),
            ("2026-13-01", None),
            ("2026-12-23 ", None),
            ("2026-12-23T10:00+01:60", None),
            // JavaScript reads the six that follow: as 1950, as the year 10000, as the next day, as 2 March, and as local time.
            ("0050-01-01 00:00:00Z", None),
            ("9999-12-31T23:00-02:00", None),
            ("2026-12-23T24:00:00Z", None),
            ("2026-02-30", None),
            ("2026-12-23T10:00:00", None),
            ("March 2 2026", None),
            ("yesterday", None),
            ("", None),
        ] {
            let read = Instant::from_any_spelling(text);
            assert_eq!(read.as_ref().map(Instant::as_str), expected, "{text}");
        }
    }

    #[test]
    fn a_cursor_is_the_identifier_of_its_event() {
        assert_eq!(ReplayCursor::Engine(42).event_id().as_str(), "engine:42");
        assert_eq!(ReplayCursor::Snapshot(0).event_id().as_str(), "snapshot:0");
        assert_eq!(ReplayCursor::parse("snapshot:7").unwrap(), ReplayCursor::Snapshot(7));
        for text in [
            "engine:9007199254740992",
            "engine:",
            "engine:+1",
            "engine",
            "Engine:1",
            "engine:1:2",
        ] {
            assert!(ReplayCursor::parse(text).is_err(), "{text}");
        }
    }
}
