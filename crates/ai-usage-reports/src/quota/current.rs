//! The last reading of each account on this machine, and the versioned feed that other programs poll.

use ai_usage_domain::quota::instant::{instant_ms, instant_text};
use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::status::{ProviderStatus, ProviderStatusSource};
use ai_usage_store::quota_observation;
use ai_usage_store::quota_read::{QuotaFilter, latest_observations};
use ai_usage_store::{StoreError, StoreErrorReason, StoreFailure, StoreSnapshot};
use jiff::Timestamp;
use jiff::tz::TimeZone;
use serde::Serialize;

const FEED_VERSION: u32 = 1;
/// A reading that was not confirmed for longer than this is no longer how things are.
const FRESH_FOR_MS: i64 = 15 * 60 * 1000;

/// What each provider last said to this machine, one entry for each account, the best source first and then the latest
/// reading. `zone` is the one of this machine.
pub fn current_quotas(snapshot: &StoreSnapshot, zone: &TimeZone) -> Result<Vec<ProviderStatus>, StoreError> {
    let machine_id = local_machine_id(snapshot)?;
    let filter = QuotaFilter {
        machine_id: Some(&machine_id),
        provider_key: None,
    };
    Ok(latest_observations(snapshot, filter, zone)?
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

/// The identity the engine gave this machine in the store.
fn local_machine_id(snapshot: &StoreSnapshot) -> Result<String, StoreError> {
    snapshot.read("queryUsageLocalMachine", |connection| {
        let mut statement = connection.prepare(
            "SELECT
               machine_id,
               updated_at,
               typeof(machine_id) = 'text' AND typeof(machine_label) = 'text' AND typeof(updated_at) = 'text'
             FROM usage_local_machine
             WHERE singleton = 1",
        )?;
        let mut rows = statement.query([])?;
        let Some(row) = rows.next()? else {
            return Err(StoreFailure::stated(
                StoreErrorReason::MachineUnavailable,
                "The usage engine has not published its local machine identity.",
            ));
        };
        let invalid = || StoreFailure::corrupt("The local machine projection is invalid.");
        if !row.get::<_, bool>(2)? {
            return Err(invalid());
        }
        let text = |column: usize| -> Result<String, StoreFailure> {
            let bytes = row.get_ref(column)?.as_bytes().map_err(|_| invalid())?;
            Ok(String::from_utf8_lossy(bytes).into_owned())
        };
        let (machine_id, updated_at) = (text(0)?, text(1)?);
        if machine_id.is_empty() || quota_observation::instant_ms(&updated_at).is_none() {
            return Err(invalid());
        }
        Ok(machine_id)
    })
}
