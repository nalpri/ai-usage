//! What an operation on a named revision answers when the store does not. It is an answer, with `ok` false: the page that
//! asked keeps what it shows and says so.

use serde::Serialize;
use utoipa::ToSchema;

use crate::choice::Is;

/// The store did not answer. The revision and the fingerprint are the ones of the question.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FailedRead {
    pub error: ReadError,
    #[schema(inline)]
    pub ok: Is<false>,
    pub request_fingerprint: String,
    pub revision: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadError {
    #[schema(min_length = 1)]
    pub message: String,
    pub revision: String,
    pub tag: ReadErrorTag,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
pub enum ReadErrorTag {
    QueryFailed,
    /// The revision is not kept any more, or never was. The current one has the answer.
    RevisionExpired,
}
