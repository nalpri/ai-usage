//! The parts of a detail that are only made within their bounds. A member that is missing is refused, also one that may be
//! null.

use std::ops::Deref;

use ai_usage_domain::text::is_longer;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, exact_count};
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Number;

/// A text that is not empty, of so many UTF-16 units at most.
#[derive(Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub(crate) struct Text<const MOST: usize>(String);

/// The identity of something in its history.
pub(crate) type Id = Text<512>;
pub(crate) type Label = Text<256>;

impl<const MOST: usize> Text<MOST> {
    pub(crate) fn as_str(&self) -> &str {
        &self.0
    }
}

impl<'de, const MOST: usize> Deserialize<'de> for Text<MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        if text.is_empty() || is_longer(&text, MOST) {
            return Err(D::Error::custom("a text out of its bounds"));
        }
        Ok(Self(text))
    }
}

/// What a prompt says, which may be nothing.
#[derive(Serialize)]
#[serde(transparent)]
pub(crate) struct Body(String);

impl Body {
    const MAX_UNITS: usize = 32 * 1024;

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl<'de> Deserialize<'de> for Body {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        if is_longer(&text, Self::MAX_UNITS) {
            return Err(D::Error::custom("a text out of its bounds"));
        }
        Ok(Self(text))
    }
}

/// So many items at most.
#[derive(Serialize)]
#[serde(transparent)]
pub(crate) struct List<T, const MOST: usize>(Vec<T>);

impl<T, const MOST: usize> Deref for List<T, MOST> {
    type Target = [T];

    fn deref(&self) -> &[T] {
        &self.0
    }
}

impl<'de, T: Deserialize<'de>, const MOST: usize> Deserialize<'de> for List<T, MOST> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let items = Vec::deserialize(deserializer)?;
        if items.len() > MOST {
            return Err(D::Error::custom("a list out of its bounds"));
        }
        Ok(Self(items))
    }
}

/// Zero or more.
#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(transparent)]
pub(crate) struct Amount(pub(crate) f64);

impl<'de> Deserialize<'de> for Amount {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let amount = f64::deserialize(deserializer)?;
        if amount < 0.0 || !amount.is_finite() {
            return Err(D::Error::custom("an amount out of its bounds"));
        }
        Ok(Self(amount))
    }
}

/// A whole number that a JavaScript number holds exactly.
#[derive(Clone, Copy, Eq, Hash, PartialEq, Serialize)]
#[serde(transparent)]
pub(crate) struct Count(pub(crate) u64);

impl<'de> Deserialize<'de> for Count {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        exact_count(&Number::deserialize(deserializer)?)
            .filter(|count| *count <= MAX_EXACT_INTEGER)
            .map(Self)
            .ok_or_else(|| D::Error::custom("a count out of its bounds"))
    }
}

/// Reads a member that may be null and has to be there: serde takes one that is missing for null otherwise.
pub(crate) fn nullable<'de, T: Deserialize<'de>, D: Deserializer<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(deserializer)
}
