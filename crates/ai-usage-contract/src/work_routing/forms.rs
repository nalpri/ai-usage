//! Texts and numbers of one form, which the answers about routes, reviews, delegations and open work have in common. Each
//! is only made within its form, so that what the description says of it holds.

use ai_usage_domain::executor::is_fingerprint;
use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_domain::vocabulary::Vocabulary;
use ai_usage_domain::work_thread::is_id;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use utoipa::openapi::schema::{Array, ArrayBuilder, ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use crate::choice::Is;
use crate::reader::Reader;
use crate::word::Word;

/// How long the longest path is, in UTF-16 units.
pub(crate) const MAX_PATH: usize = 4096;

impl<'de, V: Vocabulary> Deserialize<'de> for Word<V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        V::from_text(&text)
            .map(Self)
            .ok_or_else(|| D::Error::custom("no word of the list"))
    }
}

impl<'de, const VALUE: bool> Deserialize<'de> for Is<VALUE> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        if bool::deserialize(deserializer)? == VALUE {
            return Ok(Self);
        }
        Err(D::Error::custom("the other value"))
    }
}

/// Declares texts that have a pattern, and how each one is recognised. A length is said for the client: `bounds::check`
/// counts it.
macro_rules! forms {
    ($(
        $(#[$documentation:meta])*
        $name:ident is $pattern:literal $(up to $units:expr)?, by $is_one:expr;
    )+) => {
        $(
            $(#[$documentation])*
            #[derive(Clone, Debug, Eq, PartialEq, serde::Serialize)]
            #[serde(transparent)]
            pub struct $name(String);

            impl $name {
                pub(crate) fn parse(text: String) -> Option<Self> {
                    let is_one: fn(&str) -> bool = $is_one;
                    is_one(&text).then(|| Self(text))
                }
            }

            impl<'de> serde::Deserialize<'de> for $name {
                fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                    Self::parse(String::deserialize(deserializer)?)
                        .ok_or_else(|| serde::de::Error::custom(concat!("no ", stringify!($name))))
                }
            }

            impl utoipa::PartialSchema for $name {
                fn schema() -> utoipa::openapi::RefOr<utoipa::openapi::Schema> {
                    utoipa::openapi::schema::ObjectBuilder::new()
                        .schema_type(utoipa::openapi::schema::Type::String)
                        .pattern(Some($pattern))
                        $(.max_length(Some($units)))?
                        .into()
                }
            }

            impl utoipa::ToSchema for $name {}
        )+
    };
}
pub(crate) use forms;

forms! {
    /// A path from the root.
    AbsolutePath is "^/" up to MAX_PATH, by |text| text.starts_with('/');
    /// What tells an account from the others. It is a digest, and does not say whose account it is.
    AccountFingerprint is "^[0-9a-f]{16}$", by is_fingerprint;
    GitObjectId is "^(?:[0-9a-f]{40}|[0-9a-f]{64})$", by |text| is_hexadecimal(text, 40) || is_hexadecimal(text, 64);
    /// What Git resolves to a commit. It never looks like an option.
    GitRevision is "^[A-Za-z0-9._/@{}^~+][A-Za-z0-9._/@{}^~+-]{0,255}$", by is_revision;
    Sha256Digest is "^[0-9a-f]{64}$", by |text| is_hexadecimal(text, 64);
    /// A UUID in lower case.
    Uuid is "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", by is_id;
}

fn is_hexadecimal(text: &str, digits: usize) -> bool {
    text.len() == digits && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_revision(text: &str) -> bool {
    is_revision_or_option(text) && !text.starts_with('-')
}

/// Whether nothing but a dash at its start keeps it from being a revision.
pub(crate) fn is_revision_or_option(text: &str) -> bool {
    let is_of_one = |byte: u8| byte.is_ascii_alphanumeric() || b"._/@{}^~+-".contains(&byte);
    (1..=256).contains(&text.len()) && text.bytes().all(is_of_one)
}

/// The last whole number up to which a JavaScript number holds each one, on both sides of zero.
const EXACT: i64 = (1 << 53) - 1;

/// A whole number of a range. Two ranges are two types of one name, so each member describes its own:
/// `#[schema(inline)]`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Whole<const LEAST: i64, const MOST: i64>(i64);

pub(crate) type Positive = Whole<1, EXACT>;
pub(crate) type Signed = Whole<{ -EXACT }, EXACT>;

/// However JSON spells it: `30`, `30.0` and `3e1` are one number.
impl<'de, const LEAST: i64, const MOST: i64> Deserialize<'de> for Whole<LEAST, MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = f64::deserialize(deserializer)?;
        #[expect(clippy::cast_possible_truncation, reason = "a greater number is out of every range")]
        let whole = value as i64;
        if value.fract() == 0.0 && (LEAST..=MOST).contains(&whole) {
            return Ok(Self(whole));
        }
        Err(D::Error::custom("no whole number of the range"))
    }
}

impl<const LEAST: i64, const MOST: i64> PartialSchema for Whole<LEAST, MOST> {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Integer)
            .minimum(Some(LEAST))
            .maximum(Some(MOST))
            .into()
    }
}

impl<const LEAST: i64, const MOST: i64> ToSchema for Whole<LEAST, MOST> {}

/// A list of at most `ITEMS` texts, none of them empty or longer than `UNITS`.
pub(crate) fn texts<const ITEMS: usize, const UNITS: usize>() -> Array {
    let text = ObjectBuilder::new()
        .schema_type(Type::String)
        .min_length(Some(1))
        .max_length(Some(UNITS));
    ArrayBuilder::new().items(text).max_items(Some(ITEMS)).build()
}

/// The most that somebody asks for, in a member that may be left out: from 1 to `greatest`.
pub(crate) fn optional_limit(reader: &mut Reader, value: &Value, greatest: u32) -> Option<u32> {
    if value.is_number() || is_out_of_range(value) {
        return reader.whole_within(value, 1..=greatest);
    }
    reader.refuse("number | undefined")
}

/// Describes that member.
pub(crate) fn described_limit(greatest: u32, description: &str) -> ObjectBuilder {
    ObjectBuilder::new()
        .schema_type(Type::Integer)
        .minimum(Some(1))
        .maximum(Some(greatest))
        .description(Some(description))
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::executor::ExecutorHarness;
    use serde_json::{from_str, to_string};

    use super::*;

    #[test]
    fn a_text_has_the_form_of_its_type() {
        let digits = |count: usize| format!("\"{}\"", "0a".repeat(count / 2));
        assert!(from_str::<AccountFingerprint>(&digits(16)).is_ok());
        assert!(from_str::<GitObjectId>(&digits(40)).is_ok());
        assert!(from_str::<GitObjectId>(&digits(64)).is_ok());
        assert!(from_str::<Sha256Digest>(&digits(64)).is_ok());
        for text in [digits(14), digits(18), "\"0A0a0a0a0a0a0a0a\"".to_owned()] {
            assert!(from_str::<AccountFingerprint>(&text).is_err(), "{text}");
            assert!(from_str::<GitObjectId>(&text).is_err(), "{text}");
        }
        assert!(from_str::<Sha256Digest>(&digits(40)).is_err());
        assert!(from_str::<AbsolutePath>("\"/\"").is_ok());
        assert!(from_str::<AbsolutePath>("\"work\"").is_err());
        assert!(from_str::<Uuid>("\"0b2c0f7e-4c3a-4d6e-8f10-1a2b3c4d5e6f\"").is_ok());
        assert!(from_str::<Uuid>("\"0B2c0f7e-4c3a-4d6e-8f10-1a2b3c4d5e6f\"").is_err());
    }

    #[test]
    fn a_revision_is_no_option() {
        for text in ["HEAD~2", "origin/main@{1}", &"a".repeat(256)] {
            assert!(from_str::<GitRevision>(&format!("\"{text}\"")).is_ok(), "{text}");
        }
        for text in ["", "-n", "a b", "a:b", "é", &"a".repeat(257)] {
            assert!(from_str::<GitRevision>(&format!("\"{text}\"")).is_err(), "{text}");
        }
    }

    #[test]
    fn a_whole_number_is_read_within_its_range() {
        let read = |text: &str| {
            from_str::<Whole<-2, 5>>(text)
                .ok()
                .map(|whole| to_string(&whole).unwrap())
        };
        for (text, written) in [("5", "5"), ("-2", "-2"), ("3.0", "3"), ("3e0", "3"), ("-0.0", "0")] {
            assert_eq!(read(text).as_deref(), Some(written), "{text}");
        }
        for text in ["6", "-3", "0.5", "1e300", "null", "\"1\""] {
            assert_eq!(read(text), None, "{text}");
        }
        assert!(from_str::<Signed>("-9007199254740991").is_ok());
        assert!(from_str::<Signed>("-9007199254740992").is_err());
        assert!(from_str::<Positive>("9007199254740991").is_ok());
        assert!(from_str::<Positive>("9007199254740992").is_err());
        assert!(from_str::<Positive>("0").is_err());
    }

    #[test]
    fn a_word_is_one_of_its_list() {
        assert_eq!(
            from_str::<Word<ExecutorHarness>>("\"codex\"").ok(),
            Some(Word(ExecutorHarness::Codex))
        );
        assert!(from_str::<Word<ExecutorHarness>>("\"Codex\"").is_err());
        assert!(from_str::<Is<false>>("false").is_ok());
        assert!(from_str::<Is<false>>("true").is_err());
    }
}
