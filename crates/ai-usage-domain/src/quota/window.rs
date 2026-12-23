//! One allowance of a provider: how much of it is used, over how long, and when it starts again.

use serde::Serialize;

use super::{serialize_number, vocabulary};

/// What a provider says of one allowance. `None` is a fact it did not give, never a zero.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    /// The provider refuses requests until the window starts again.
    pub blocked: bool,
    /// `5h`, `weekly` or `monthly` when the window is one of those, else what the provider calls its family.
    pub group: Option<String>,
    /// Unique among the windows of one observation, and stable from one reading to the next.
    pub id: String,
    pub label: String,
    #[serde(serialize_with = "serialize_number")]
    pub limit_seconds: Option<f64>,
    /// From 0 to 100.
    #[serde(serialize_with = "serialize_number")]
    pub remaining_percent: Option<f64>,
    /// An RFC 3339 instant. The sources here write it as `Date.toISOString` does.
    pub resets_at: Option<String>,
    pub scope: QuotaWindowScope,
    /// From 0 to 100.
    #[serde(serialize_with = "serialize_number")]
    pub used_percent: Option<f64>,
}

vocabulary!(
    /// What a window limits.
    QuotaWindowScope { Global = "global", Model = "model", Provider = "provider", Unknown = "unknown" }
);
