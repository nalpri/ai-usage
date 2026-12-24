//! Numbers that are only made within their bounds.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

/// The last whole number up to which a JavaScript number holds each one.
const MAXIMUM_COUNT: u64 = (1 << 53) - 1;

/// A share of a hundred.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Percent(f64);

impl Percent {
    pub fn new(value: f64) -> Option<Self> {
        (0.0..=100.0).contains(&value).then_some(Self(value))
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

impl PartialSchema for Seconds {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Number)
            .exclusive_minimum(Some(0))
            .into()
    }
}

impl ToSchema for Seconds {}

/// How many of something there are.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Count(u64);

impl Count {
    /// `None` past what a JavaScript number counts exactly.
    pub fn new(value: u64) -> Option<Self> {
        (value <= MAXIMUM_COUNT).then_some(Self(value))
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
}
