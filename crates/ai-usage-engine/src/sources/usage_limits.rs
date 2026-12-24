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
use ai_usage_domain::quota::reading::Reading;
use ai_usage_domain::quota::status::{QuotaHead, without_superseded_heads};
use ai_usage_platform::event_log::{Note, Outcome, Step};
use ai_usage_platform::time_zone;
use ai_usage_sources::quota::{LiveQuota, QuotaErrorReason};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, QuotaSourceKey, import_answer, record_attempt};
use futures_util::future::BoxFuture;
use jiff::Timestamp;
use serde_json::Value;

use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source};
use crate::events;
use crate::report::{self, Miss};
use crate::schedule::LONGEST_BACK_OFF;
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
        let now = host.clock.now();
        if let Some(latest) = self.read_later(now).await? {
            return Ok(Refreshed {
                latest,
                failure: None,
                has_stored: false,
            });
        }
        let reading = Reading {
            account_scope: None,
            machine_id: host.machine.id.clone(),
            machine_label: Some(host.machine.label.clone()),
            observed_at: now,
            time_zone: time_zone::of_host(),
        };
        let answer = match self.quota.read(&host.quota, reading, &run.cancellation).await {
            Ok(reading) => {
                if let Some(version) = &reading.client_version {
                    step.note("claudeCodeVersion", Note::code(version));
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

    /// A clock that was set back would date a new reading before the last one. The provider is not asked until the clock
    /// is past that one again, and what is stored is shown meanwhile: how many observations, or `None` to go on.
    async fn read_later(&self, now: Timestamp) -> Result<Option<u64>, RunFailure> {
        let key = self.key();
        let look = move |writer: &mut StoreWriter| {
            let last = last_asked(writer, &key)?.success;
            if last.is_some_and(|last| last > now) {
                return latest_observations(writer, &key).map(Some);
            }
            Ok(None)
        };
        self.write(look).await
    }

    fn key(&self) -> QuotaSourceKey {
        let provider = self.quota.provider();
        QuotaSourceKey {
            provider_key: provider.key.to_owned(),
            machine_id: self.host.machine.id.clone(),
            source_key: provider.source_key.to_owned(),
        }
    }

    async fn write<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut StoreWriter) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, RunFailure> {
        self.host.store.write(work).await.map_err(|error| match &error {
            WriteError::Closed => RunFailure::Stopped,
            WriteError::Store(_) => {
                report::source_failed(self.source(), error.reason());
                RunFailure::Failed(events::of_write(&error))
            }
        })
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
            let (has_stored, refused) = match answer.map(|observation| {
                let batch = batch_of(observation, now);
                import_answer(writer, &batch, &key, LIVE_READING)
            }) {
                Ok(Ok(imported)) => (imported.inserted + imported.coalesced > 0, None),
                Ok(Err(error)) => (false, Some(error)),
                Err(_) => (false, None),
            };
            if failure.is_some() || refused.is_some() {
                record_attempt(writer, &key, LIVE_READING, false, now)?;
            }
            Ok((last, has_stored, refused, latest_observations(writer, &key)?))
        };
        let (last, has_stored, refused, latest) = self.write(store).await?;
        if let Some(error) = refused {
            report::source_failed(self.source(), error.reason().as_str());
            failure = Some(QuotaErrorReason::MalformedResult);
        }
        if let Some(reason) = failure {
            report::source_failed(self.source(), reason.as_str());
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
    let latest = without_superseded_heads(heads, &time_zone::of_host(), |head| QuotaHead {
        account_scope: head.account_scope.as_deref(),
        last_observed_at: &head.last_observed_at,
        machine_id: &head.machine_id,
        provider_key: &head.provider_key,
    });
    Ok(u64::try_from(latest.len()).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use ai_usage_config::files::ConfigFiles;
    use ai_usage_config::machine::Machine;
    use ai_usage_config::paths::RuntimePaths;
    use ai_usage_platform::clock::Clock;
    use ai_usage_platform::event_log::Within;
    use ai_usage_platform::process::environment::Environment;
    use ai_usage_sources::quota::QuotaHost;
    use tokio::sync::mpsc;
    use tokio_util::sync::CancellationToken;

    use super::*;
    use crate::sources::ProgressReport;
    use crate::store::Store;

    #[tokio::test]
    async fn a_provider_is_not_asked_before_its_last_answer() {
        let place = tempfile::tempdir().unwrap();
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        // Codex was used here, and is gone: whoever asks it fails.
        std::fs::create_dir_all(place.path().join(".codex/sessions")).unwrap();
        let store = Store::open(place.path().join("store/usage.sqlite"), clock)
            .await
            .unwrap();
        let home = place.path().as_os_str().to_owned();
        let environment = ai_usage_config::paths::Environment {
            variable: &|name| (name == "AI_USAGE_HOME").then(|| home.clone()),
            system_home: None,
            working_directory: Some(place.path().to_owned()),
        };
        let paths = RuntimePaths::resolve(&environment, None).unwrap();
        let machine = ConfigFiles::of(&paths).ensure_machine(&clock).unwrap();
        let source = |now: &str| {
            let host = sources_host(place.path(), &store, now, &machine);
            Arc::new(UsageLimits::new(LiveQuota::Codex, host))
        };
        let noon: Timestamp = "2026-07-15T12:00:00Z".parse().unwrap();
        let key = source("2026-07-15T12:00:00Z").key();
        let succeed = move |writer: &mut StoreWriter| record_attempt(writer, &key, LIVE_READING, true, noon);
        store.write(succeed).await.unwrap();

        for (now, is_asked) in [
            ("2026-07-15T11:05:00Z", false),
            ("2026-07-15T12:00:00Z", true),
            ("2026-07-15T12:00:01Z", true),
        ] {
            let (told, _progress) = mpsc::channel(1);
            let run = Run {
                cancellation: CancellationToken::new(),
                follows_a_stop: false,
                progress: ProgressReport {
                    source: SourceId::CodexUsageLimits,
                    told,
                },
                within: Within::default(),
            };
            let report = source(now).run(run).await.unwrap();
            assert_eq!(report.has_to_back_off, is_asked, "{now}");
        }
    }

    fn sources_host(home: &std::path::Path, store: &Store, now: &str, machine: &Machine) -> Arc<Host> {
        Arc::new(Host {
            clock: Clock::frozen(now.parse().unwrap()),
            home: home.to_owned(),
            machine: machine.clone(),
            quota: QuotaHost {
                environment: Environment::default(),
                empty_directory: home.to_owned(),
            },
            store: store.clone(),
        })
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
