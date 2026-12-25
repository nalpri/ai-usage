//! Numbers that are only made within their bounds.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

/// The last whole number up to which a JavaScript number holds each one.
pub(crate) const MAXIMUM_COUNT: u64 = (1 << 53) - 1;

/// A share of a hundred.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Percent(f64);

impl Percent {
    pub fn new(value: f64) -> Option<Self> {
        (0.0..=100.0).contains(&value).then_some(Self(value))
    }
}

impl<'de> Deserialize<'de> for Percent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(f64::deserialize(deserializer)?).ok_or_else(|| D::Error::custom("out of its bounds"))
    }
}

impl PartialSchema for Percent {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Number)
            .minimum(Some(0))
            .maximum(Some(100))
            .into()
    }
}

impl ToSchema for Percent {}

/// A duration, which is never zero.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Seconds(f64);

impl Seconds {
    pub fn new(value: f64) -> Option<Self> {
        (value > 0.0 && value.is_finite()).then_some(Self(value))
    }
}

impl<'de> Deserialize<'de> for Seconds {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(f64::deserialize(deserializer)?).ok_or_else(|| D::Error::custom("out of its bounds"))
    }
}

impl PartialSchema for Seconds {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Number)
            .exclusive_minimum(Some(0))
            .into()
    }
}

impl ToSchema for Seconds {}

/// Any number that JSON can write.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Finite(f64);

impl Finite {
    pub fn new(value: f64) -> Option<Self> {
        value.is_finite().then_some(Self(value))
    }
}

impl PartialSchema for Finite {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new().schema_type(Type::Number).into()
    }
}

impl ToSchema for Finite {}

/// Zero or more.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Amount(f64);

impl Amount {
    pub fn new(value: f64) -> Option<Self> {
        (value >= 0.0 && value.is_finite()).then_some(Self(value))
    }
}

impl<'de> Deserialize<'de> for Amount {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(f64::deserialize(deserializer)?).ok_or_else(|| D::Error::custom("out of its bounds"))
    }
}

impl PartialSchema for Amount {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new().schema_type(Type::Number).minimum(Some(0)).into()
    }
}

impl ToSchema for Amount {}

/// How many of something there are.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Count(u64);

impl Count {
    /// `None` past what a JavaScript number counts exactly.
    pub fn new(value: u64) -> Option<Self> {
        (value <= MAXIMUM_COUNT).then_some(Self(value))
    }

    pub const fn get(self) -> u64 {
        self.0
    }
}

impl<'de> Deserialize<'de> for Count {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = f64::deserialize(deserializer)?;
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a whole number within the exact doubles"
        )]
        if value.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(&value) {
            return Ok(Self(value as u64));
        }
        Err(D::Error::custom("out of its bounds"))
    }
}

impl PartialSchema for Count {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Integer)
            .minimum(Some(0))
            .maximum(Some(MAXIMUM_COUNT))
            .into()
    }
}

impl ToSchema for Count {}

/// Describes a whole number within its bounds.
pub(crate) fn described_whole<const MINIMUM: u32, const MAXIMUM: u32>() -> RefOr<Schema> {
    ObjectBuilder::new()
        .schema_type(Type::Integer)
        .minimum(Some(MINIMUM))
        .maximum(Some(MAXIMUM))
        .into()
}

/// Reads a whole number however JSON spells it: `30`, `30.0` and `3e1` are one number.
pub(crate) fn whole_number<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = f64::deserialize(deserializer)?;
    if value.fract() != 0.0 || !(0.0..=f64::from(u32::MAX)).contains(&value) {
        return Err(D::Error::custom("no whole number"));
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number within the range"
    )]
    Ok(value as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_out_of_its_bounds_is_not_made() {
        assert_eq!(Percent::new(100.1), None);
        assert_eq!(Percent::new(-0.1), None);
        assert_eq!(Percent::new(f64::NAN), None);
        assert_eq!(Seconds::new(0.0), None);
        assert_eq!(Seconds::new(f64::INFINITY), None);
        assert_eq!(Count::new(1 << 53), None);
        assert!(Count::new((1 << 53) - 1).is_some());
    }

    #[test]
    fn a_number_is_read_within_its_bounds() {
        let percent = |text: &str| serde_json::from_str::<Percent>(text).ok();
        assert_eq!(percent("33.5"), Percent::new(33.5));
        assert_eq!(percent("100"), Percent::new(100.0));
        assert_eq!(percent("100.5"), None);
        assert_eq!(percent("null"), None);
        let seconds = |text: &str| serde_json::from_str::<Seconds>(text).ok();
        assert_eq!(seconds("0.5"), Seconds::new(0.5));
        assert_eq!(seconds("0"), None);
    }
}
