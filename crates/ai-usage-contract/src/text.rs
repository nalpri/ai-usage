//! Texts that are only made valid, for requests and answers alike.

use std::fmt;

use ai_usage_domain::quota::instant::{instant_ms, instant_text};
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::openapi::schema::{ObjectBuilder, SchemaFormat, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

/// An instant as `Date.toISOString` writes it. No other spelling is one, so two of them compare as texts.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Instant(String);

impl Instant {
    pub fn parse(text: &str) -> Option<Self> {
        (instant_text(instant_ms(text)?)? == text).then(|| Self(text.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Milliseconds since 1970.
    pub fn epoch_ms(&self) -> i64 {
        instant_ms(&self.0).unwrap_or_default()
    }
}

impl<'de> Deserialize<'de> for Instant {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| D::Error::custom("no canonical instant"))
    }
}

impl PartialSchema for Instant {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .format(Some(SchemaFormat::Custom("iso-instant".to_owned())))
            .pattern(Some(r"^(\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$"))
            .description(Some(
                "An instant that exists, in UTC with milliseconds, as `Date.toISOString` writes it.",
            ))
            .into()
    }
}

impl ToSchema for Instant {}

/// A day that exists, of the years from 0 to 9999.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Day(String);

impl Day {
    pub fn parse(text: &str) -> Option<Self> {
        let midnight = Instant::parse(&format!("{text}T00:00:00.000Z"))?;
        (midnight.as_str().len() == "YYYY-MM-DDT00:00:00.000Z".len()).then(|| Self(text.to_owned()))
    }

    /// How many days it is after the first one of 1970.
    pub fn number(&self) -> i64 {
        let midnight = instant_ms(&format!("{self}T00:00:00.000Z")).unwrap_or_default();
        midnight.div_euclid(86_400_000)
    }
}

impl fmt::Display for Day {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl PartialSchema for Day {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some(r"^\d{4}-\d{2}-\d{2}$"))
            .description(Some("A day that exists."))
            .into()
    }
}

impl ToSchema for Day {}

/// The name of a published revision of the report.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Revision(String);

impl Revision {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn parse(text: &str) -> Option<Self> {
        let is_part = |byte: u8| byte.is_ascii_alphanumeric() || b"._-".contains(&byte);
        let is_named = text.bytes().all(is_part) && text.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric);
        (is_named && text.len() <= 160).then(|| Self(text.to_owned()))
    }
}

impl<'de> Deserialize<'de> for Revision {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| D::Error::custom("no revision"))
    }
}

impl PartialSchema for Revision {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$"))
            .into()
    }
}

impl ToSchema for Revision {}

/// A text that is not blank.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Name(String);

impl Name {
    pub fn parse(text: &str) -> Option<Self> {
        (!trimmed(text).is_empty()).then(|| Self(text.to_owned()))
    }

    /// The text without the spaces around it.
    pub fn trimmed(&self) -> &str {
        trimmed(&self.0)
    }
}

impl<'de> Deserialize<'de> for Name {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| D::Error::custom("a blank text"))
    }
}

impl PartialSchema for Name {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some(r"\S"))
            .description(Some("A text that is not blank."))
            .into()
    }
}

impl ToSchema for Name {}

/// What `String.trim` leaves: it removes the spaces of Unicode, less the "next line" control and with the byte order mark.
pub(crate) fn trimmed(text: &str) -> &str {
    text.trim_matches(|character: char| character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_is_one_of_the_calendar() {
        for (text, number) in [("1970-01-02", 1), ("2024-02-29", 19_782), ("0000-01-01", -719_528)] {
            assert_eq!(Day::parse(text).map(|day| day.number()), Some(number), "{text}");
        }
        for text in [
            "",
            "2026-02-29",
            "2026-7-01",
            "+010000-01-01",
            "2026-07-15T00",
            " 2026-07-15",
        ] {
            assert_eq!(Day::parse(text), None, "{text}");
        }
    }

    #[test]
    fn an_instant_has_one_spelling() {
        for text in [
            "2026-07-15T10:00:00.000Z",
            "+010000-01-01T00:00:00.000Z",
            "-000001-01-01T00:00:00.000Z",
            "+275760-09-13T00:00:00.000Z",
        ] {
            assert_eq!(Instant::parse(text).as_ref().map(Instant::as_str), Some(text));
        }
        for text in [
            "",
            "2026-07-15",
            "2026-07-15T10:00:00Z",
            "2026-07-15T10:00:00.000+00:00",
            "2026-07-15T12:00:00.000+02:00",
            "2026-02-30T10:00:00.000Z",
            "+002026-07-15T10:00:00.000Z",
            "2026-07-15T24:00:00.000Z",
            "+275760-09-13T00:00:00.001Z",
        ] {
            assert_eq!(Instant::parse(text), None, "{text}");
        }
    }

    #[test]
    fn a_name_is_not_blank_and_keeps_its_spaces() {
        assert_eq!(Name::parse(" codex\u{feff}").as_ref().map(Name::trimmed), Some("codex"));
        assert_eq!(serde_json::to_string(&Name::parse(" a ")).unwrap(), "\" a \"");
        for blank in ["", " ", "\u{a0}\t\n", "\u{feff}"] {
            assert_eq!(Name::parse(blank), None);
        }
        // `trim` keeps this one.
        assert!(Name::parse("\u{85}").is_some());
    }
}
