//! What the quota history answers: measured points, how well they cover their period, and the latest state.

use serde::Serialize;

use super::observation::{QuotaConfidence, QuotaSource};
use super::serialize_number;
use super::status::ProviderStatus;

/// The points a history answers with when the question names no budget.
pub const DEFAULT_MAXIMUM_POINTS: u32 = 1000;
pub const MAXIMUM_POINTS: u32 = 5000;
/// A silence longer than this between two readings breaks the line.
pub const LIVE_GAP_MS: i64 = 10 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaHistory {
    pub coverage: Vec<QuotaCoverage>,
    pub generated_at: String,
    pub latest: Vec<ProviderStatus>,
    pub points: Vec<QuotaHistoryPoint>,
    /// Stored observations that could not be read.
    pub skipped: u64,
    /// The history holds more points than it answers with.
    pub truncated: bool,
}

/// One window of one observation, over the time it was seen unchanged. All its instants are written as
/// `Date.toISOString` does.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaHistoryPoint {
    /// The first measurement after an observation without a window, of the same account and source.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub resumed: bool,
    pub account_scope: Option<String>,
    pub blocked: bool,
    pub first_observed_at: String,
    pub group: Option<String>,
    pub last_observed_at: String,
    #[serde(serialize_with = "serialize_number")]
    pub limit_seconds: Option<f64>,
    pub machine_id: String,
    pub machine_label: Option<String>,
    pub plan: Option<String>,
    pub provider_key: String,
    pub provider_label: String,
    pub reset_at: Option<String>,
    pub source: QuotaSource,
    #[serde(serialize_with = "serialize_number")]
    pub used_percent: Option<f64>,
    pub window_id: String,
    pub window_label: String,
}

/// How well the readings of one window cover the period asked for.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaCoverage {
    pub account_scope: Option<String>,
    pub first_observed_at: String,
    pub last_observed_at: String,
    /// `None` when a reading between two others was confirmed at no instant.
    pub largest_gap_ms: Option<u64>,
    pub machine_id: String,
    pub point_count: u64,
    pub provider_key: String,
    pub source_confidence: QuotaConfidence,
    pub source_key: String,
    pub window_id: String,
}
