//! How each allowance moved over a period that ends now, for a reader without a chart.

use ai_usage_domain::quota::history::{DEFAULT_MAXIMUM_POINTS, QuotaHistoryPoint};
use ai_usage_store::quota_read::{QuotaFilter, observations_between};
use ai_usage_store::{StoreError, StoreSnapshot};

use super::{OBSERVATIONS_PER_POINT, points_of, sample};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct QuotaTrend {
    /// Readings were left out, because there are too many of them or because they cannot be read.
    pub is_partial: bool,
    /// Oldest first, from every machine and account.
    pub points: Vec<QuotaHistoryPoint>,
}

/// Both instants are written as `Date.toISOString` does.
///
/// The reading that was current when the period began is not in it: the trend of a day must not start with what was read
/// days before.
pub fn quota_trend(snapshot: &StoreSnapshot, from: &str, to: &str) -> Result<QuotaTrend, StoreError> {
    let maximum_points = DEFAULT_MAXIMUM_POINTS as usize;
    let maximum_observations = maximum_points * OBSERVATIONS_PER_POINT;
    let stored = observations_between(snapshot, from, to, QuotaFilter::default(), maximum_observations)?;
    let mut points = points_of(stored.observations);
    points.retain(|point| point.first_observed_at.as_str() >= from);
    let is_sampled = points.len() > maximum_points;
    Ok(QuotaTrend {
        is_partial: stored.truncated || stored.skipped > 0 || is_sampled,
        points: sample::sample(points, maximum_points),
    })
}
