//! The last reading of each account on this machine, and the versioned feed that other programs poll.

use ai_usage_domain::quota::instant::{instant_ms, instant_text};
use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::status::{ProviderStatus, ProviderStatusSource};
use ai_usage_store::local_machine::local_machine;
use ai_usage_store::quota_read::latest_observations_here;
use ai_usage_store::{StoreError, StoreSnapshot};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde::Serialize;

const FEED_VERSION: u32 = 1;
/// A reading that was not confirmed for longer than this is no longer how things are.
const FRESH_FOR_MS: i64 = 15 * 60 * 1000;

/// What each provider last said to this machine, one entry for each account, the best source first and then the latest
/// reading. `zone` is the one of this machine.
pub fn current_quotas(snapshot: &StoreSnapshot, zone: &TimeZone) -> Result<Vec<ProviderStatus>, StoreError> {
    let machine_id = local_machine(snapshot)?.id;
    Ok(latest_observations_here(snapshot, &machine_id, zone)?
        .observations
        .into_iter()
        .map(|stored| ProviderStatus::of_latest(stored.observation, &stored.last_observed_at, zone))
        .collect())
}

/// The quotas as they are at one instant. A reader is told that a reading is stale, and needs no clock for it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaFeed {
    pub schema_version: u32,
    /// When the feed was made, not when a provider was asked.
    pub generated_at: String,
    pub providers: Vec<ProviderStatus>,
}

impl QuotaFeed {
    pub fn at(now: Timestamp, providers: Vec<ProviderStatus>) -> Self {
        let now_ms = now.as_millisecond();
        Self {
            schema_version: FEED_VERSION,
            generated_at: instant_text(now_ms).unwrap_or_default(),
            providers: providers
                .into_iter()
                .map(|provider| ProviderStatus {
                    state: state_at(now_ms, &provider),
                    ..provider
                })
                .collect(),
        }
    }
}

/// An aged reading is stale, whether a provider or the history of its client gave it. A state that already says why there
/// is no current reading stays.
fn state_at(now_ms: i64, provider: &ProviderStatus) -> QuotaState {
    let ages = match provider.source {
        ProviderStatusSource::LiveApi | ProviderStatusSource::LocalHistory => true,
        ProviderStatusSource::Manual | ProviderStatusSource::Unsupported => false,
    } && match provider.state {
        QuotaState::Ok | QuotaState::Partial => true,
        QuotaState::AuthRequired | QuotaState::Error | QuotaState::Stale | QuotaState::Unsupported => false,
    };
    let is_old = instant_ms(&provider.generated_at).is_some_and(|read_at| now_ms - read_at > FRESH_FOR_MS);
    if ages && is_old {
        QuotaState::Stale
    } else {
        provider.state
    }
}
