//! The quotas: what the providers said of their allowances over a period, and what they said last.

pub mod current;
mod sample;
pub mod trend;

use std::collections::HashSet;

use ai_usage_domain::quota::history::{QuotaCoverage, QuotaHistory, QuotaHistoryPoint};
use ai_usage_domain::quota::instant::{instant_ms_in, instant_text};
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::quota::window::QuotaWindow;
use ai_usage_store::quota_read::{
    MAX_OBSERVATIONS, QuotaFilter, StoredObservation, latest_observations, observations_between,
};
use ai_usage_store::{StoreError, StoreSnapshot};
use indexmap::IndexMap;
use jiff::Timestamp;
use jiff::tz::TimeZone;

/// A reading holds a few windows, so this many readings for each point asked for is enough to choose from.
const OBSERVATIONS_PER_POINT: usize = 4;

/// What is asked of the history. Both instants are written as `Date.toISOString` does.
#[derive(Clone, Copy, Debug)]
pub struct QuotaHistoryQuestion<'a> {
    pub from: &'a str,
    pub to: &'a str,
    pub filter: QuotaFilter<'a>,
    /// How many points the answer may hold.
    pub maximum_points: usize,
    /// The one of this machine, for a stored time that names no offset.
    pub zone: &'a TimeZone,
}

/// `now` is read after the store, so that no reading is later than the answer.
pub fn quota_history(
    snapshot: &StoreSnapshot,
    question: QuotaHistoryQuestion<'_>,
    now: impl FnOnce() -> Timestamp,
) -> Result<QuotaHistory, StoreError> {
    let QuotaHistoryQuestion {
        from,
        to,
        filter,
        maximum_points,
        zone,
    } = question;
    let maximum_observations = maximum_points
        .saturating_mul(OBSERVATIONS_PER_POINT)
        .min(MAX_OBSERVATIONS);
    let stored = observations_between(snapshot, from, to, filter, maximum_observations)?;
    let latest = latest_observations(snapshot, filter, zone)?;
    let points = points_of(stored.observations);
    let point_count = points.len();
    let coverage = coverage_of(&points, zone);
    let points = sample::sample(without_expired(points, from, maximum_points), maximum_points);
    Ok(QuotaHistory {
        coverage,
        generated_at: instant_text(now().as_millisecond()).unwrap_or_default(),
        latest: latest
            .observations
            .into_iter()
            .map(|stored| ProviderStatus::of_latest(stored.observation, &stored.last_observed_at, zone))
            .collect(),
        skipped: stored.skipped + latest.skipped,
        truncated: stored.truncated || point_count > points.len(),
        points,
    })
}

/// What one source says of one account.
type Source = (String, String, Option<String>, String);

/// One point for each window of each reading.
///
/// A reading without a window says that the source could not measure, and may hide a change of plan. The next measurement
/// of that source begins a new line, also when the silence began before the period.
fn points_of(observations: Vec<StoredObservation>) -> Vec<QuotaHistoryPoint> {
    let mut interrupted: HashSet<Source> = HashSet::new();
    let mut points = Vec::new();
    for stored in observations {
        let observation = stored.observation;
        let source = (
            observation.provider_key.clone(),
            observation.machine_id.clone(),
            observation.account_scope.clone(),
            observation.source.key.clone(),
        );
        if observation.windows.is_empty() {
            interrupted.insert(source);
            continue;
        }
        let resumed = interrupted.remove(&source);
        points.extend(observation.windows.into_iter().map(|window| QuotaHistoryPoint {
            resumed,
            account_scope: observation.account_scope.clone(),
            blocked: window.blocked,
            first_observed_at: stored.first_observed_at.clone(),
            used_percent: used_percent(&window),
            group: window.group,
            last_observed_at: stored.last_observed_at.clone(),
            limit_seconds: window.limit_seconds,
            machine_id: observation.machine_id.clone(),
            machine_label: observation.machine_label.clone(),
            plan: observation.plan.clone(),
            provider_key: observation.provider_key.clone(),
            provider_label: observation.provider_label.clone(),
            reset_at: window.resets_at,
            source: observation.source.clone(),
            window_id: window.id,
            window_label: window.label,
        }));
    }
    points
}

/// The share that is used, else what the remaining one leaves. A window that was not measured has none: it is not empty.
pub fn used_percent(window: &QuotaWindow) -> Option<f64> {
    window
        .used_percent
        .or_else(|| window.remaining_percent.map(|remaining| (100.0 - remaining).max(0.0)))
}

/// One window of one account, as one source sees it.
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
struct Stream<'a> {
    provider_key: &'a str,
    machine_id: &'a str,
    account_scope: Option<&'a str>,
    source_key: &'a str,
    window_id: &'a str,
}

impl<'a> Stream<'a> {
    fn of(point: &'a QuotaHistoryPoint) -> Self {
        Self {
            provider_key: &point.provider_key,
            machine_id: &point.machine_id,
            account_scope: point.account_scope.as_deref(),
            source_key: &point.source.key,
            window_id: &point.window_id,
        }
    }
}

/// How the points of each stream cover the time, in the order the streams appear in.
fn coverage_of(points: &[QuotaHistoryPoint], zone: &TimeZone) -> Vec<QuotaCoverage> {
    let mut coverage: IndexMap<Stream<'_>, (QuotaCoverage, &str)> = IndexMap::new();
    // They are read oldest first, so the last point met is the latest one.
    for point in points {
        let (covered, last_observed_at) = coverage.entry(Stream::of(point)).or_insert_with(|| {
            let covered = QuotaCoverage {
                account_scope: point.account_scope.clone(),
                first_observed_at: point.first_observed_at.clone(),
                last_observed_at: String::new(),
                largest_gap_ms: Some(0),
                machine_id: point.machine_id.clone(),
                point_count: 0,
                provider_key: point.provider_key.clone(),
                source_confidence: point.source.confidence,
                source_key: point.source.key.clone(),
                window_id: point.window_id.clone(),
            };
            (covered, point.first_observed_at.as_str())
        });
        // One gap that nobody knows leaves the largest one unknown. Readings that overlap have none between them.
        covered.largest_gap_ms = instant_ms_in(&point.first_observed_at, zone)
            .zip(instant_ms_in(last_observed_at, zone))
            .zip(covered.largest_gap_ms)
            .map(|((from, until), largest)| largest.max(u64::try_from(from - until).unwrap_or(0)));
        covered.point_count += 1;
        *last_observed_at = &point.last_observed_at;
    }
    coverage
        .into_values()
        .map(|(covered, last_observed_at)| QuotaCoverage {
            last_observed_at: last_observed_at.to_owned(),
            ..covered
        })
        .collect()
}

/// Leaves out points that ended before the period, oldest first, as long as there are too many. Nothing of them can be
/// drawn, so they go before any point of the period does.
fn without_expired(points: Vec<QuotaHistoryPoint>, from: &str, maximum_points: usize) -> Vec<QuotaHistoryPoint> {
    let mut excess = points.len().saturating_sub(maximum_points);
    points
        .into_iter()
        .filter(|point| {
            let is_left_out = excess > 0 && point.last_observed_at.as_str() < from;
            excess -= usize::from(is_left_out);
            !is_left_out
        })
        .collect()
}
