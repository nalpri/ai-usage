//! The identifiers, instants and proofs of the protocol. Each has one shape, so a value of these types is a valid one.

use std::fmt;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_platform::clock::Clock;
use jiff::Timestamp;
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
    /// One command. The engine runs a command once, however often it is sent under the same identifier.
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
    /// An instant as `Date.toISOString` writes it. No other spelling is one, so two of them compare as texts.
    Instant,
    "Expected an instant in UTC with milliseconds",
    |text| text.parse::<Timestamp>().is_ok_and(|instant| Instant::from(instant).0 == text)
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

impl Instant {
    pub fn now(clock: &Clock) -> Self {
        Self::from(clock.now())
    }

    /// The instant a text names in another spelling: a day, or an instant with its offset.
    pub(crate) fn from_any_spelling(text: &str) -> Option<Self> {
        let start_of_day = || format!("{text}T00:00:00Z").parse::<Timestamp>();
        let instant = text.parse::<Timestamp>().or_else(|_| start_of_day()).ok()?;
        Timestamp::from_millisecond(instant.as_millisecond())
            .ok()
            .map(Self::from)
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
            ("2026-12-23", Some("2026-12-23T00:00:00.000Z")),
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
