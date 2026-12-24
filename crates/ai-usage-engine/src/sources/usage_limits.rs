//! The limits of a subscription, asked of the client that the person installed.
//!
//! What was read is stored at once and shows in the Quotas panel. It asks for no publication: no report depends on it.
//! The rollouts of Codex also hold readings of the past, which this engine does not import yet.

use std::ops::ControlFlow;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase, Warning};
use ai_usage_domain::quota::reading::Reading;
use ai_usage_platform::event_log::{Note, Outcome, Step};
use ai_usage_platform::time_zone;
use ai_usage_sources::quota::{LiveQuota, QuotaErrorReason};
use ai_usage_store::StoreError;
use ai_usage_store::quota_read::{QuotaFilter, latest_observations_in};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, QuotaSourceKey, import_answer, record_attempt};
use futures_util::future::BoxFuture;
use jiff::Timestamp;
use serde_json::Value;

use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source};
use crate::events;
use crate::report::{self, Miss};
use crate::schedule::LONGEST_BACK_OFF;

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
        let host = &self.host;
        match self.quota {
            LiveQuota::Codex => has_client || host.has_used_codex(),
            LiveQuota::Claude => has_client && host.has_used_claude(),
            LiveQuota::OpenCode => has_client && host.has_used_opencode(),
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
        let mut step = run.within.step(events::REFRESH_QUOTA);
        let refreshed = self.refresh(&run, &mut step).await;
        match &refreshed {
            Ok(refreshed) => step.end(refreshed.outcome()),
            Err(RunFailure::Failed(_)) => step.end(Outcome::Failure),
            // It was interrupted.
            Err(RunFailure::InputGone | RunFailure::TimedOut | RunFailure::Stopped) => drop(step),
        }
        let Refreshed {
            latest,
            failure,
            has_stored,
        } = refreshed?;
        let provider = self.quota.provider();
        let warning = |reason: QuotaErrorReason| Warning {
            code: "provider-warning".to_owned(),
            message: Some(reason.warning(&provider)),
        };
        Ok(RunReport {
            input_count: latest,
            output_count: latest,
            warnings: failure.map(warning).into_iter().collect(),
            has_changed: false,
            has_stored,
            has_to_back_off: failure.is_some(),
        })
    }

    /// Asks the provider, unless the clock says that it cannot be told when.
    async fn refresh(&self, run: &Run, step: &mut Step) -> Result<Refreshed, RunFailure> {
        let host = &self.host;
        let now = match self.when_to_ask().await? {
            ControlFlow::Continue(now) => now,
            ControlFlow::Break(latest) => {
                return Ok(Refreshed {
                    latest,
                    failure: None,
                    has_stored: false,
                });
            }
        };
        let machine = host.machine.current();
        let reading = Reading {
            account_scope: None,
            machine_id: machine.id,
            machine_label: Some(machine.label),
            observed_at: now,
            time_zone: time_zone::of_host(),
        };
        let answer = match self.quota.read(&host.quota, reading, &run.cancellation).await {
            Ok(reading) => {
                if let Some(version) = &reading.client_version {
                    step.note("claudeCodeVersion", Note::text(version));
                }
                serde_json::to_value(reading.observation).map_err(|_| QuotaErrorReason::MalformedResult)
            }
            Err(error) => {
                if let Some(refusal) = error.startup_refusal {
                    step.note("claudeStartupFailureReason", refusal);
                }
                Err(error.reason)
            }
        };
        if answer == Err(QuotaErrorReason::Aborted) {
            return Err(RunFailure::Stopped);
        }
        self.store_answer(answer, now, run.follows_a_stop).await
    }

    /// The time of the reading that is made now. A clock that was set back would date it before the last one. The
    /// provider is not asked until the clock is past that one again, and what is stored is shown meanwhile: how many
    /// observations.
    async fn when_to_ask(&self) -> Result<ControlFlow<u64, Timestamp>, RunFailure> {
        let (key, clock) = (self.key(), self.host.clock);
        let look = move |writer: &mut StoreWriter| {
            // The store may have been busy for long with the rows of a collection, and a limit may have been reset since.
            let now = clock.now();
            let last = last_asked(writer, &key)?.success;
            if last.is_some_and(|last| last > now) {
                return latest_observations(writer, &key).map(ControlFlow::Break);
            }
            Ok(ControlFlow::Continue(now))
        };
        self.host.write(self.source(), look).await
    }

    fn key(&self) -> QuotaSourceKey {
        let provider = self.quota.provider();
        QuotaSourceKey {
            provider_key: provider.key.to_owned(),
            machine_id: self.host.machine.current().id,
            source_key: provider.source_key.to_owned(),
        }
    }

    /// Stores what the provider said and that it was asked, and says what there is to show now. All of it goes to the
    /// store at once, or an engine that stops meanwhile could leave a reading that the next one does not know the date of.
    ///
    /// An observation that the store refuses is a failure of the provider, as far as its operator can tell: the last good
    /// one stays.
    async fn store_answer(
        &self,
        answer: Result<Value, QuotaErrorReason>,
        now: Timestamp,
        follows_a_stop: bool,
    ) -> Result<Refreshed, RunFailure> {
        let key = self.key();
        let mut failure = answer.as_ref().err().copied();
        let store = move |writer: &mut StoreWriter| {
            let last = last_asked(writer, &key)?;
            let (has_stored, is_refused) = match answer.map(|observation| {
                let batch = batch_of(observation, now);
                import_answer(writer, &batch, &key, LIVE_READING)
            }) {
                Ok(Ok(imported)) => (imported.inserted + imported.coalesced > 0, false),
                Ok(Err(_)) => (false, true),
                Err(_) => (false, false),
            };
            if failure.is_some() || is_refused {
                record_attempt(writer, &key, LIVE_READING, false, now)?;
            }
            Ok((last, has_stored, is_refused, latest_observations(writer, &key)?))
        };
        let (last, has_stored, is_refused, latest) = self.host.write(self.source(), store).await?;
        if is_refused {
            failure = Some(QuotaErrorReason::MalformedResult);
        }
        if follows_a_stop {
            let missed = last.missed(now, self.source().definition().cadence);
            if missed > 0 {
                report::source_missed(self.source(), Miss::EngineStopped, missed);
            }
        }
        Ok(Refreshed {
            latest,
            failure,
            has_stored,
        })
    }
}

/// What there is to show after the provider was asked.
struct Refreshed {
    /// How many observations.
    latest: u64,
    /// Why the provider gave none.
    failure: Option<QuotaErrorReason>,
    has_stored: bool,
}

impl Refreshed {
    /// Whoever is not signed in, or has no such client, asked for nothing that failed.
    fn outcome(&self) -> Outcome {
        match self.failure {
            None | Some(QuotaErrorReason::AuthRequired | QuotaErrorReason::Unsupported) => Outcome::Success,
            Some(_) if self.latest > 0 => Outcome::Degraded,
            Some(_) => Outcome::Failure,
        }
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

fn batch_of(observation: Value, now: Timestamp) -> QuotaBatch {
    QuotaBatch {
        items: vec![QuotaItem {
            observation,
            source_event_key: None,
        }],
        cursors: Vec::new(),
        imported_at: now,
    }
}

/// When the provider was asked last, by this engine or by one before it, and when it answered last.
#[derive(Clone, Copy, Default)]
struct Asked {
    attempt: Option<Timestamp>,
    success: Option<Timestamp>,
}

impl Asked {
    /// How many readings were due since the last attempt, before the one that is made now.
    fn missed(self, now: Timestamp, cadence: Duration) -> u64 {
        let Some(attempt) = self.attempt else {
            return 0;
        };
        let since = u64::try_from(now.duration_since(attempt).as_secs()).unwrap_or(0);
        (since / cadence.as_secs().max(1)).saturating_sub(self.failures(cadence).clamp(1, LONGEST_BACK_OFF).into())
    }

    /// How many attempts had no answer, at least: the second one comes no sooner than two cadences after the last answer.
    /// The engine that made them took their number with it. When too much time went by to tell, it is taken for the one
    /// that waited the longest, so that no reading is called missed that was not due.
    fn failures(self, cadence: Duration) -> u32 {
        let (Some(attempt), Some(success)) = (self.attempt, self.success) else {
            return LONGEST_BACK_OFF;
        };
        let answered = Duration::try_from(attempt.duration_since(success)).unwrap_or_default();
        if answered.is_zero() {
            0
        } else if answered < cadence * 2 {
            1
        } else {
            LONGEST_BACK_OFF
        }
    }
}

fn last_asked(writer: &mut StoreWriter, key: &QuotaSourceKey) -> Result<Asked, StoreError> {
    writer.transaction("readLastQuotaAttempt", |transaction| {
        let mut statement = transaction.prepare_cached(
            "SELECT last_attempt_at, last_success_at FROM provider_quota_source_state
             WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND cursor_key = ?",
        )?;
        let mut rows = statement.query([&key.provider_key, &key.machine_id, &key.source_key, LIVE_READING])?;
        let Some(row) = rows.next()? else {
            return Ok(Asked::default());
        };
        let (attempt, success): (Option<String>, Option<String>) = (row.get(0)?, row.get(1)?);
        // A date nobody can read is no reason to stop asking.
        let read = |date: Option<String>| date.and_then(|date| date.parse().ok());
        Ok(Asked {
            attempt: read(attempt),
            success: read(success),
        })
    })
}

/// How many observations of the provider this machine shows: one for each account. One that no reader takes is none.
fn latest_observations(writer: &mut StoreWriter, key: &QuotaSourceKey) -> Result<u64, StoreError> {
    let filter = QuotaFilter {
        machine_id: Some(&key.machine_id),
        provider_key: Some(&key.provider_key),
    };
    let latest = writer.transaction("queryLatestProviderQuotaObservations", |transaction| {
        latest_observations_in(transaction, filter, &time_zone::of_host())
    })?;
    Ok(u64::try_from(latest.observations.len()).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use ai_usage_platform::clock::Clock;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};

    #[tokio::test]
    async fn a_provider_is_not_asked_before_its_last_answer() {
        let machine = Fixture::new().await;
        // Codex was used here, and is gone: whoever asks it fails.
        std::fs::create_dir_all(machine.path(".codex/sessions")).unwrap();
        let source = |now: &str| Arc::new(UsageLimits::new(LiveQuota::Codex, machine.at(now)));
        let noon: Timestamp = "2026-07-15T12:00:00Z".parse().unwrap();
        let key = source("2026-07-15T12:00:00Z").key();
        let succeed = move |writer: &mut StoreWriter| record_attempt(writer, &key, LIVE_READING, true, noon);
        machine.host.store.write(succeed).await.unwrap();

        for (now, is_asked) in [
            ("2026-07-15T11:05:00Z", false),
            ("2026-07-15T12:00:00Z", true),
            ("2026-07-15T12:00:01Z", true),
        ] {
            let (run, _progress) = run_of(SourceId::CodexUsageLimits);
            let report = source(now).run(run).await.unwrap();
            assert_eq!(report.has_to_back_off, is_asked, "{now}");
        }
    }

    /// A limit that was reset during the wait would be told with what was used before.
    #[tokio::test]
    async fn a_reading_that_waits_for_the_store_is_as_old_as_its_question() {
        let machine = Fixture::new().await;
        std::fs::create_dir_all(machine.path(".codex/sessions")).unwrap();
        let clock = Clock::from_environment().unwrap();
        let source = Arc::new(UsageLimits::new(LiveQuota::Codex, machine.with(clock)));
        let key = source.key();
        // The rows of a long collection are being stored.
        let (release, is_released) = std::sync::mpsc::channel();
        let storing = machine.host.store.write(move |_| {
            is_released.recv().unwrap();
            Ok(())
        });
        let (run, _progress) = run_of(SourceId::CodexUsageLimits);
        let releasing = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let released = clock.now();
            release.send(()).unwrap();
            released
        };
        let (stored, report, released) = tokio::join!(storing, source.run(run), releasing);
        stored.unwrap();
        report.unwrap();
        let asked = machine.host.store.write(move |writer| last_asked(writer, &key));
        let asked = asked.await.unwrap().attempt.unwrap();
        assert!(
            asked.as_millisecond() >= released.as_millisecond(),
            "{asked} {released}"
        );
    }

    #[tokio::test]
    async fn an_answer_that_the_store_refuses_is_a_failure_of_the_provider() {
        let machine = Fixture::new().await;
        let source = UsageLimits::new(LiveQuota::Codex, machine.at("2026-07-15T12:00:00Z"));
        let now = source.host.clock.now();
        let answer = Ok(serde_json::json!({ "no": "observation" }));
        let refreshed = source.store_answer(answer, now, false).await.unwrap();
        assert_eq!(refreshed.failure, Some(QuotaErrorReason::MalformedResult));
        assert_eq!((refreshed.latest, refreshed.has_stored), (0, false));
        let key = source.key();
        let asked = machine.host.store.write(move |writer| last_asked(writer, &key));
        let asked = asked.await.unwrap();
        assert_eq!((asked.attempt, asked.success), (Some(now), None));
    }

    #[test]
    fn a_reading_was_missed_when_another_one_was_due_after_it() {
        let cadence = Duration::from_secs(300);
        let last: Timestamp = "2026-07-15T10:00:00Z".parse().unwrap();
        let asked = |success: Option<Timestamp>| Asked {
            attempt: Some(last),
            success,
        };
        let before = |seconds| Some(last - jiff::SignedDuration::from_secs(seconds));
        for (seconds, missed, missed_after_failures) in [
            (-60, 0, 0),
            (0, 0, 0),
            (599, 0, 0),
            (600, 1, 0),
            (899, 1, 0),
            (900, 2, 1),
            (86_400, 287, 286),
        ] {
            let now = last + jiff::SignedDuration::from_secs(seconds);
            // After one failure the next reading is due as soon as after an answer.
            for success in [before(0), before(301), before(599)] {
                assert_eq!(asked(success).missed(now, cadence), missed, "{seconds}");
            }
            for success in [None, before(602), before(86_400)] {
                assert_eq!(asked(success).missed(now, cadence), missed_after_failures, "{seconds}");
            }
        }
        assert_eq!(Asked::default().missed(last, cadence), 0);
    }
}
