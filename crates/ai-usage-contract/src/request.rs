//! Reading the body of a request.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use utoipa::ToSchema;

/// A request that decodes itself, or says what is wrong with it.
pub trait Request: Sized {
    /// Reads the JSON of a body. An empty body reads as `null`, which no request accepts.
    fn decode(body: Value) -> Result<Self, Vec<Issue>>;
}

/// One thing that is wrong with a request.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Issue {
    /// Where it is: the member names that lead to it. Empty for the request as a whole.
    pub path: Vec<String>,
    pub message: String,
}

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
    fn decode(body: Value) -> Result<Self, Vec<Issue>> {
        let Value::Object(members) = body else {
            return Err(vec![Issue::of_whole("Expected object")]);
        };
        if members.is_empty() {
            return Ok(Self {});
        }
        Err(members
            .into_iter()
            .map(|(member, _)| Issue {
                path: vec![member],
                message: "Expected never".to_owned(),
            })
            .collect())
    }
}

/// Reads a request whose defects are not told apart.
pub(crate) fn decode_whole<T: DeserializeOwned>(body: Value, refusal: &str) -> Result<T, Vec<Issue>> {
    // A list of the values of its members would do as well for serde.
    let request = if body.is_object() {
        serde_json::from_value(body).ok()
    } else {
        None
    };
    request.ok_or_else(|| vec![Issue::of_whole(refusal)])
}

/// Reads a member that may be left out, but is not null when it is there. Goes with `#[serde(default)]`.
pub(crate) fn not_null<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}
