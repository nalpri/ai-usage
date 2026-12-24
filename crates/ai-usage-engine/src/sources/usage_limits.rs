//! The limits of a subscription, asked of the client that the person installed.
//!
//! What was read is stored at once and shows in the Quotas panel. It asks for no publication: no report depends on it.
//! The rollouts of Codex also hold readings of the past, which this engine does not import yet.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_control::source_control::{Progress, ProgressPhase, Warning};
use ai_usage_domain::quota::observation::QuotaObservation;
use ai_usage_domain::quota::reading::Reading;
use ai_usage_domain::quota::status::{QuotaHead, without_superseded_heads};
use ai_usage_sources::quota::{LiveQuota, QuotaErrorReason};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, QuotaSourceKey, import_batch, record_attempt};
use futures_util::future::BoxFuture;
use jiff::Timestamp;
use jiff::tz::TimeZone;

use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source};
use crate::report::{self, Miss};
use crate::store::WriteError;

/// The name the attempts of a live reading are kept under.
const LIVE_READING: &str = "refresh";

pub(super) struct UsageLimits {
    host: Arc<Host>,
    quota: LiveQuota,
}

impl UsageLimits {
    pub(super) fn new(quota: LiveQuota, host: Arc<Host>) -> Self {
        Self { host, quota }
    }

    fn source(&self) -> SourceId {
        match self.quota {
            LiveQuota::Codex => SourceId::CodexUsageLimits,
            LiveQuota::Claude => SourceId::ClaudeUsageLimits,
            LiveQuota::OpenCode => SourceId::OpencodeUsageLimits,
        }
    }

    /// The client is not enough for Claude and OpenCode: one that was never used would wait for somebody to answer its
    /// first questions. A Codex that is not installed any more still has readings, and says that they get old.
    fn has_input(&self) -> bool {
        let has_client = self.quota.find_client(&self.host.quota.environment).is_some();
        let has_any = |paths: [fn(HarnessPaths) -> PathBuf; 2]| {
            let mut candidates = paths
                .iter()
                .flat_map(|path| HarnessPaths::candidates(&self.host.home, path));
            candidates.any(|path| path.exists())
        };
        match self.quota {
            LiveQuota::Codex => {
                has_client || has_any([|paths| paths.codex.sessions, |paths| paths.codex.session_index])
            }
            LiveQuota::Claude => has_client && has_any([|paths| paths.claude.projects, |paths| paths.claude.history]),
            LiveQuota::OpenCode => has_client && has_any([|paths| paths.opencode.live, |paths| paths.opencode.stable]),
        }
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let source = Arc::clone(&self);
        if !tokio::task::spawn_blocking(move || source.has_input())
            .await
            .unwrap_or(false)
        {
            return Err(RunFailure::InputGone);
        }
        run.progress.tell(Progress {
            completed: None,
            message: None,
            phase: ProgressPhase::Reading,
            total: None,
        });
        let host = &self.host;
        let now = host.clock.now();
        let reading = Reading {
            account_scope: None,
            machine_id: host.machine.id.clone(),
            machine_label: Some(host.machine.label.clone()),
            observed_at: now,
            time_zone: TimeZone::system(),
        };
        let failure = match self.quota.read(&host.quota, reading, &run.cancellation).await {
            Ok(reading) => self.store_reading(reading.observation, now).await?,
            Err(error) => Some(error.reason),
        };
        if failure == Some(QuotaErrorReason::Aborted) {
            return Err(RunFailure::Stopped);
        }
        self.finish(failure, now, run.follows_a_stop).await
    }

    /// Stores what was read. An observation that the store refuses is a failure of the provider, as far as its operator
    /// can tell: the last good one stays.
    async fn store_reading(
        &self,
        observation: QuotaObservation,
        now: Timestamp,
    ) -> Result<Option<QuotaErrorReason>, RunFailure> {
        let Ok(observation) = serde_json::to_value(observation) else {
            return Ok(Some(QuotaErrorReason::MalformedResult));
        };
        let batch = QuotaBatch {
            items: vec![QuotaItem {
                observation,
                source_event_key: None,
            }],
            cursors: Vec::new(),
            imported_at: now,
        };
        match self.host.store.write(move |writer| import_batch(writer, &batch)).await {
            Ok(_) => Ok(None),
            Err(WriteError::Closed) => Err(RunFailure::Stopped),
            Err(error @ WriteError::Store(_)) => {
                report::source_failed(self.source(), error.reason());
                Ok(Some(QuotaErrorReason::MalformedResult))
            }
        }
    }

    /// Keeps that the provider was asked and whether it answered, and says what there is to show now.
    async fn finish(&self, failure: Option<QuotaErrorReason>, now: Timestamp, follows_a_stop: bool) -> RunResult {
        let provider = self.quota.provider();
        if let Some(reason) = failure {
            report::source_failed(self.source(), reason.as_str());
        }
        let key = QuotaSourceKey {
            provider_key: provider.key.to_owned(),
            machine_id: self.host.machine.id.clone(),
            source_key: provider.source_key.to_owned(),
        };
        let has_succeeded = failure.is_none();
        let finish = move |writer: &mut StoreWriter| {
            let last = last_attempt(writer, &key)?;
            record_attempt(writer, &key, LIVE_READING, has_succeeded, now)?;
            Ok((last, latest_observations(writer, &key)?))
        };
        let (last, latest) = self.host.store.write(finish).await.map_err(|error| match error {
            WriteError::Closed => RunFailure::Stopped,
            WriteError::Store(_) => {
                report::source_failed(self.source(), error.reason());
                RunFailure::Failed
            }
        })?;
        if let Some(last) = last.filter(|_| follows_a_stop) {
            let missed = missed_since(last, now, self.source().definition().cadence);
            if missed > 0 {
                report::source_missed(self.source(), Miss::EngineStopped, missed);
            }
        }
        let warning = |reason: QuotaErrorReason| Warning {
            code: "provider-warning".to_owned(),
            message: Some(reason.warning(&provider)),
        };
        Ok(RunReport {
            input_count: latest,
            output_count: latest,
            warnings: failure.map(warning).into_iter().collect(),
            has_to_back_off: failure.is_some(),
        })
    }
}

impl Source for UsageLimits {
    fn id(&self) -> SourceId {
        self.source()
    }

    fn lane(&self) -> Lane {
        Lane::Provider
    }

    fn detect(&self) -> Detection {
        Detection::of(self.has_input())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

/// How many readings were due since the last attempt, before the one that is made now.
fn missed_since(last: Timestamp, now: Timestamp, cadence: Duration) -> u64 {
    let since = u64::try_from(now.duration_since(last).as_secs()).unwrap_or(0);
    (since / cadence.as_secs().max(1)).saturating_sub(1)
}

/// When the provider was asked last, by this engine or by one before it.
fn last_attempt(writer: &mut StoreWriter, key: &QuotaSourceKey) -> Result<Option<Timestamp>, StoreError> {
    writer.transaction("readLastQuotaAttempt", |transaction| {
        let mut statement = transaction.prepare_cached(
            "SELECT last_attempt_at FROM provider_quota_source_state
             WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND cursor_key = ?",
        )?;
        let mut rows = statement.query([&key.provider_key, &key.machine_id, &key.source_key, LIVE_READING])?;
        let last: Option<String> = match rows.next()? {
            Some(row) => row.get(0)?,
            None => None,
        };
        // A date nobody can read is no reason to stop reading the provider.
        Ok(last.and_then(|last| last.parse().ok()))
    })
}

/// An observation that may be the latest one of its account.
struct Head {
    account_scope: Option<String>,
    last_observed_at: String,
    machine_id: String,
    provider_key: String,
}

/// How many observations of the provider this machine shows: one for each account.
fn latest_observations(writer: &mut StoreWriter, key: &QuotaSourceKey) -> Result<u64, StoreError> {
    let heads: Vec<Head> = writer.transaction("countLatestQuotaObservations", |transaction| {
        let mut statement = transaction.prepare_cached(
            "SELECT observations.account_scope, observations.last_observed_at, heads.machine_id, heads.provider_key
             FROM provider_quota_latest_heads AS heads
             JOIN provider_quota_observations AS observations ON observations.id = heads.observation_id
             WHERE heads.provider_key = ? AND heads.machine_id = ?",
        )?;
        let rows = statement.query_map([&key.provider_key, &key.machine_id], |row| {
            Ok(Head {
                account_scope: row.get(0)?,
                last_observed_at: row.get(1)?,
                machine_id: row.get(2)?,
                provider_key: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    })?;
    let latest = without_superseded_heads(heads, |head| QuotaHead {
        account_scope: head.account_scope.as_deref(),
        last_observed_at: &head.last_observed_at,
        machine_id: &head.machine_id,
        provider_key: &head.provider_key,
    });
    Ok(u64::try_from(latest.len()).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reading_was_missed_when_another_one_was_due_after_it() {
        let cadence = Duration::from_secs(300);
        let last: Timestamp = "2026-07-15T10:00:00Z".parse().unwrap();
        for (seconds, missed) in [(-60, 0), (0, 0), (599, 0), (600, 1), (899, 1), (900, 2), (86_400, 287)] {
            let now = last + jiff::SignedDuration::from_secs(seconds);
            assert_eq!(missed_since(last, now, cadence), missed, "{seconds}");
        }
    }
}
