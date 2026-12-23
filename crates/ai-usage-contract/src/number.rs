//! Numbers that are only made within their bounds, written as JavaScript writes them.

use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// A share of a hundred.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Percent(f64);

impl Percent {
    pub fn new(value: f64) -> Option<Self> {
        (0.0..=100.0).contains(&value).then_some(Self(value))
    }
}

impl Serialize for Percent {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serialize_number(self.0, serializer)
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
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Seconds(f64);

impl Seconds {
    pub fn new(value: f64) -> Option<Self> {
        (value > 0.0 && value.is_finite()).then_some(Self(value))
    }
}

impl Serialize for Seconds {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serialize_number(self.0, serializer)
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
        (value < 1 << 53).then_some(Self(value))
    }
}

impl PartialSchema for Count {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new().schema_type(Type::Integer).minimum(Some(0)).into()
    }
}

impl ToSchema for Count {}

/// Writes a whole number without a fraction: `20`, not `20.0`.
fn serialize_number<S: Serializer>(value: f64, serializer: S) -> Result<S::Ok, S::Error> {
    if value.fract() == 0.0 && value.abs() <= MAX_SAFE_INTEGER {
        #[expect(clippy::cast_possible_truncation, reason = "a whole number within 2^53")]
        return serializer.serialize_i64(value as i64);
    }
    serializer.serialize_f64(value)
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
    fn numbers_are_written_as_javascript_writes_them() {
        let written = |value: f64| serde_json::to_string(&Percent::new(value)).unwrap();
        assert_eq!(written(20.0), "20");
        assert_eq!(written(-0.0), "0");
        assert_eq!(written(12.5), "12.5");
        assert_eq!(written(100.0), "100");
    }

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
