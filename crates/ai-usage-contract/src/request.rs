//! Reading the body of a request.

use ai_usage_domain::json_input::{in_order, is_out_of_range};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ObjectBuilder, OneOfBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

/// A request that decodes itself, or says what is wrong with it.
pub trait Request: Sized {
    /// What is said of a body that is no object.
    const NO_OBJECT: &'static str;

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>>;

    /// Reads the JSON of a body. An empty body reads as `null`, which no request accepts.
    ///
    /// Every request is an object. This is the one place that says so: serde would also take a list, of the values of the
    /// members in their order.
    fn decode(body: Value) -> Result<Self, Vec<Issue>> {
        let is_a_number = is_out_of_range(&body);
        match body {
            Value::Object(members) if !is_a_number => Self::of_members(members),
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Array(_) | Value::Object(_) => {
                Err(vec![Issue::of_whole(Self::NO_OBJECT)])
            }
        }
    }
}

/// One thing that is wrong with a request.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Issue {
    /// Where it is: the names of the members and the places in the lists that lead to it. Empty for the request as a whole.
    #[schema(inline)]
    pub path: Vec<Step>,
    pub message: String,
}

/// One step into a request.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Step {
    Member(String),
    /// Counted from zero.
    Index(u32),
}

impl PartialSchema for Step {
    fn schema() -> RefOr<Schema> {
        OneOfBuilder::new()
            .item(ObjectBuilder::new().schema_type(Type::String))
            .item(
                ObjectBuilder::new()
                    .schema_type(Type::Integer)
                    .minimum(Some(0))
                    .maximum(Some(u32::MAX)),
            )
            .into()
    }
}

impl ToSchema for Step {}

impl Issue {
    pub fn of_whole(message: &str) -> Self {
        Self {
            path: Vec::new(),
            message: message.to_owned(),
        }
    }
}

/// The request of an operation that asks for nothing: `{}`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct EmptyRequest {}

impl Request for EmptyRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        if members.is_empty() {
            return Ok(Self {});
        }
        Err(in_order(&members)
            .into_iter()
            .map(|(member, _)| Issue {
                path: vec![Step::Member(member.clone())],
                message: "Expected never".to_owned(),
            })
            .collect())
    }
}

/// Reads a request whose defects are not told apart.
pub(crate) fn decode_whole<T: DeserializeOwned>(members: Map<String, Value>, refusal: &str) -> Result<T, Vec<Issue>> {
    serde_json::from_value(Value::Object(members)).map_err(|_| vec![Issue::of_whole(refusal)])
}

/// Reads a member that may be left out, but is not null when it is there. Goes with `#[serde(default)]`.
pub(crate) fn not_null<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}
