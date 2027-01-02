//! The limits of a subscription, asked of the client that the person installed.
//!
//! What was read is stored at once and shows in the Quotas panel. It asks for no publication: no report depends on it.
//! The rollouts of Codex also hold readings of the past. They are read after the client was asked, whatever it answered.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::machine::Machine;
use ai_usage_control::source_control::{Progress, ProgressPhase, Warning};
use ai_usage_domain::quota::reading::{Provider, Reading};
use ai_usage_platform::event_log::{Note, Outcome, Step};
use ai_usage_platform::time_zone;
use ai_usage_sources::quota::{LiveQuota, QuotaErrorReason};
use ai_usage_store::StoreError;
use ai_usage_store::quota_read::{QuotaFilter, latest_observations_in};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{
    QuotaBatch, QuotaItem, QuotaSourceKey, import_answer, read_cursors, record_attempt,
};
use futures_util::future::BoxFuture;
use jiff::Timestamp;
use serde_json::Value;

use super::codex_limits::Backfill;
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source};
use crate::events;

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
            return Err(RunFailure::INPUT_GONE);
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
            Err(RunFailure::Failed(_) | RunFailure::Misconfigured(_)) => step.end(Outcome::Failure),
            // It was interrupted.
            Err(RunFailure::Unavailable(..) | RunFailure::TimedOut | RunFailure::Stopped) => drop(step),
        }
        let refreshed = refreshed?;
        let warning = |message| Warning {
            code: "provider-warning".to_owned(),
            message: Some(message),
        };
        Ok(RunReport {
            input_count: refreshed.latest,
            output_count: refreshed.latest,
            warnings: refreshed.warnings(&self.quota.provider()).map(warning).collect(),
            has_changed: false,
            has_stored: refreshed.has_stored || refreshed.backfill.has_stored,
            has_to_back_off: refreshed.failure.is_some(),
            ..RunReport::default()
        })
    }

    /// Asks the provider, unless the clock says that it cannot be told when. Then reads what a history holds.
    async fn refresh(&self, run: &Run, step: &mut Step) -> Result<Refreshed, RunFailure> {
        let Beginning {
            key,
            machine,
            now,
            is_due,
            has_forgotten,
        } = self.begin().await?;
        let (failure, has_stored) = if is_due {
            let answer = self.ask(&machine, now, run, step).await?;
            self.store_answer(answer, key.clone(), now).await?
        } else {
            (None, false)
        };
        let backfill = match self.quota {
            LiveQuota::Codex => Backfill::go_on(&self.host, run, machine, now).await?,
            LiveQuota::Claude | LiveQuota::OpenCode => Backfill::default(),
        };
        let latest = move |writer: &mut StoreWriter| latest_observations(writer, &key);
        Ok(Refreshed {
            latest: self.host.write(latest).await?,
            failure,
            has_stored,
            has_forgotten: has_forgotten || backfill.has_forgotten,
            backfill,
        })
    }

    async fn ask(
        &self,
        machine: &Machine,
        now: Timestamp,
        run: &Run,
        step: &mut Step,
    ) -> Result<Result<Value, QuotaErrorReason>, RunFailure> {
        let host = &self.host;
        let reading = Reading {
            account_scope: None,
            machine_id: machine.id.clone(),
            machine_label: Some(machine.label.clone()),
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
        Ok(answer)
    }

    async fn begin(&self) -> Result<Beginning, RunFailure> {
        let (clock, own, quota) = (self.host.clock, self.host.machine.clone(), self.quota);
        let look = move |writer: &mut StoreWriter| {
            // All that one run reads has one name of the machine. The operator changes it on this thread, so this is the
            // one that the store has now, and another one comes after the run began.
            let machine = own.current();
            let key = key_of(quota, &machine);
            // The store may have been busy for long with the rows of a collection, and a limit may have been reset since.
            let now = clock.now();
            // Nothing is read from this one. It is only looked whether somebody left there what nobody can read.
            let place = read_cursors(writer, &key, &[LIVE_READING.to_owned()], now)?;
            let last = last_answered(writer, &key)?;
            Ok(Beginning {
                key,
                machine,
                now,
                is_due: last.is_none_or(|last| last <= now),
                has_forgotten: place.has_forgotten,
            })
        };
        self.host.write(look).await
    }

    /// Stores what the provider said and that it was asked. Tells why there is no reading of now, and whether there was
    /// something to store. All of it goes to the store at once, or an engine that stops meanwhile could leave a reading that
    /// the next one does not know the date of.
    ///
    /// An observation that the store refuses is a failure of the provider, as far as its operator can tell: the last good
    /// one stays.
    async fn store_answer(
        &self,
        answer: Result<Value, QuotaErrorReason>,
        key: QuotaSourceKey,
        now: Timestamp,
    ) -> Result<(Option<QuotaErrorReason>, bool), RunFailure> {
        let mut failure = answer.as_ref().err().copied();
        let store = move |writer: &mut StoreWriter| {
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
            Ok((has_stored, is_refused))
        };
        let (has_stored, is_refused) = self.host.write(store).await?;
        if is_refused {
            failure = Some(QuotaErrorReason::MalformedResult);
        }
        Ok((failure, has_stored))
    }
}

fn key_of(quota: LiveQuota, machine: &Machine) -> QuotaSourceKey {
    let provider = quota.provider();
    QuotaSourceKey {
        provider_key: provider.key.to_owned(),
        machine_id: machine.id.clone(),
        source_key: provider.source_key.to_owned(),
    }
}

/// What is known before the provider is asked.
struct Beginning {
    key: QuotaSourceKey,
    machine: Machine,
    /// The time of the reading that is made now.
    now: Timestamp,
    /// A clock that was set back would date it before the last one. The provider is not asked until the clock is past that
    /// one again, and what is stored is shown meanwhile.
    is_due: bool,
    has_forgotten: bool,
}

/// What there is to show after the provider was asked.
struct Refreshed {
    /// How many observations.
    latest: u64,
    /// Why the provider gave none.
    failure: Option<QuotaErrorReason>,
    has_stored: bool,
    /// Whether it was noted somewhere how far something was read, and could not be told any more.
    has_forgotten: bool,
    backfill: Backfill,
}

impl Refreshed {
    /// Whoever is not signed in, or has no such client, asked for nothing that failed.
    fn outcome(&self) -> Outcome {
        let has_answered = matches!(
            self.failure,
            None | Some(QuotaErrorReason::AuthRequired | QuotaErrorReason::Unsupported)
        );
        if has_answered && !self.backfill.has_failed {
            Outcome::Success
        } else if self.latest > 0 {
            Outcome::Degraded
        } else {
            Outcome::Failure
        }
    }

    fn warnings(&self, provider: &Provider) -> impl Iterator<Item = String> {
        let failure = self.failure.map(|reason| reason.warning(provider));
        let forgotten = self
            .has_forgotten
            .then(|| format!("{} quota cursor could not be read and was reset.", provider.label));
        failure.into_iter().chain(self.backfill.warnings()).chain(forgotten)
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
            observation: observation.into(),
            source_event_key: None,
        }],
        cursors: Vec::new(),
        imported_at: now,
    }
}

/// When the provider answered last, this engine or one before it. A date nobody can read is no reason to stop asking.
fn last_answered(writer: &mut StoreWriter, key: &QuotaSourceKey) -> Result<Option<Timestamp>, StoreError> {
    writer.transaction("readLastQuotaAnswer", |transaction| {
        let mut statement = transaction.prepare_cached(
            "SELECT last_success_at FROM provider_quota_source_state
             WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND cursor_key = ?",
        )?;
        let mut rows = statement.query([&key.provider_key, &key.machine_id, &key.source_key, LIVE_READING])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let answered: Option<String> = row.get(0)?;
        Ok(answered.and_then(|date| date.parse().ok()))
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
    use std::time::Duration;

    use ai_usage_platform::clock::Clock;
    use futures_util::poll;
    use tokio::time::timeout;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};

    /// When the provider was asked last, and when it answered last.
    async fn attempts(machine: &Fixture, key: QuotaSourceKey) -> (Option<Timestamp>, Option<Timestamp>) {
        let read = move |writer: &mut StoreWriter| {
            writer.transaction("readAttempts", |transaction| {
                Ok(transaction.query_row(
                    "SELECT last_attempt_at, last_success_at FROM provider_quota_source_state WHERE source_key = ?",
                    [&key.source_key],
                    |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?)),
                )?)
            })
        };
        let (asked, answered) = machine.host.store.write(read).await.unwrap();
        let date = |date: Option<String>| date.map(|date| date.parse().unwrap());
        (date(asked), date(answered))
    }

    /// A client that was never used here would show its first questions, and wait for somebody to answer them.
    #[tokio::test]
    async fn a_client_that_was_never_used_here_is_not_started() {
        // It writes down that it was started.
        let client = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs/acli");
        for (quota, source, name, history) in [
            (
                LiveQuota::Claude,
                SourceId::ClaudeUsageLimits,
                "claude",
                ".claude/projects",
            ),
            (
                LiveQuota::OpenCode,
                SourceId::OpencodeUsageLimits,
                "opencode",
                ".local/share/opencode/opencode.db",
            ),
        ] {
            let machine = Fixture::new().await;
            for directory in ["empty", "programs"] {
                std::fs::create_dir(machine.path(directory)).unwrap();
            }
            std::os::unix::fs::symlink(&client, machine.path("programs").join(name)).unwrap();
            let was_started = || machine.path("programs/asked").exists();
            let run = async |programs: &str| {
                let source_of_it = Arc::new(UsageLimits::new(quota, machine.with_programs(programs)));
                let found = source_of_it.detect();
                let (run, _progress) = run_of(source);
                (
                    found.is_detected(),
                    timeout(Duration::from_secs(60), source_of_it.run(run)).await.unwrap(),
                )
            };
            let is_gone = |ended: &RunResult| matches!(ended, Err(RunFailure::Unavailable(..)));

            let (is_found, ended) = run("programs").await;
            assert!(!is_found && is_gone(&ended) && !was_started(), "{name}");

            let history = machine.path(history);
            std::fs::create_dir_all(history.parent().unwrap()).unwrap();
            std::fs::create_dir(&history).unwrap();
            let (is_found, ended) = run("empty").await;
            assert!(!is_found && is_gone(&ended), "{name}");
            let (is_found, ended) = run("programs").await;
            assert!(is_found && !is_gone(&ended) && was_started(), "{name}");
        }
    }

    #[tokio::test]
    async fn a_provider_is_not_asked_before_its_last_answer() {
        let machine = Fixture::new().await;
        // Codex was used here, and is gone: whoever asks it fails.
        std::fs::create_dir_all(machine.path(".codex/sessions")).unwrap();
        let source = |now: &str| Arc::new(UsageLimits::new(LiveQuota::Codex, machine.at(now)));
        let noon: Timestamp = "2026-07-15T12:00:00Z".parse().unwrap();
        let key = key_of(LiveQuota::Codex, &machine.host.machine.current());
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
        let key = key_of(LiveQuota::Codex, &machine.host.machine.current());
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
        let (asked, _) = attempts(&machine, key).await;
        let asked = asked.unwrap();
        assert!(
            asked.as_millisecond() >= released.as_millisecond(),
            "{asked} {released}"
        );
    }

    /// The operator gives it on the thread of the store, before the run has looked there first or after it.
    #[tokio::test]
    async fn all_that_a_run_reads_has_the_name_that_the_machine_had_when_it_began() {
        let line = r#"{"timestamp":"2026-07-15T09:00:00Z","payload":{"rate_limits":{"primary":{"used_percent":10}}}}"#;
        for is_renamed_before in [true, false] {
            let machine = Fixture::new().await;
            std::fs::create_dir_all(machine.path(".codex/sessions")).unwrap();
            std::fs::write(machine.path(".codex/sessions/rollout-one.jsonl"), format!("{line}\n")).unwrap();
            let host = machine.with_program("codex");
            let own = host.machine.clone();
            let first_name = own.current().label;
            let (files, clock) = (host.files.clone(), host.clock);
            let rename = move |writer: &mut StoreWriter| {
                own.rename("Another name", writer, &files, &clock).unwrap();
                Ok(())
            };
            let mut renaming = Box::pin(machine.host.store.write(rename));
            let (run, _progress) = run_of(SourceId::CodexUsageLimits);
            let mut running = Arc::new(UsageLimits::new(LiveQuota::Codex, host)).run(run);

            // Both wait for the store, one behind the other.
            let turn = machine.turn().await;
            if is_renamed_before {
                assert!(poll!(renaming.as_mut()).is_pending());
            }
            timeout(Duration::from_millis(200), &mut running).await.unwrap_err();
            if !is_renamed_before {
                assert!(poll!(renaming.as_mut()).is_pending());
            }
            turn.end().await;
            renaming.await.unwrap();
            // It goes on only now, and has not asked Codex yet.
            assert_eq!(running.await.unwrap().warnings, []);

            assert_eq!(machine.host.machine.current().label, "Another name");
            let labels = |writer: &mut StoreWriter| {
                writer.transaction("labels", |transaction| {
                    let labels =
                        "SELECT source_mode, machine_label FROM provider_quota_observations ORDER BY source_mode";
                    let mut statement = transaction.prepare(labels)?;
                    let labels = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
                    Ok(labels.collect::<Result<Vec<(String, String)>, _>>()?)
                })
            };
            let expected = if is_renamed_before { "Another name" } else { &first_name };
            // The one out of the rollout, and the one that Codex gave itself.
            let expected = ["backfill", "poll"].map(|mode| (mode.to_owned(), expected.to_owned()));
            assert_eq!(
                machine.host.store.write(labels).await.unwrap(),
                expected,
                "{is_renamed_before}"
            );
        }
    }

    #[tokio::test]
    async fn only_codex_has_limits_in_its_history() {
        let machine = Fixture::new().await;
        std::fs::create_dir_all(machine.path(".codex/sessions")).unwrap();
        std::fs::write(machine.path(".codex/sessions/rollout-one.jsonl.zst"), "no archive").unwrap();
        for (quota, is_read) in [
            (LiveQuota::Codex, true),
            (LiveQuota::Claude, false),
            (LiveQuota::OpenCode, false),
        ] {
            let source = UsageLimits::new(quota, machine.at("2026-07-15T12:00:00Z"));
            let (run, _progress) = run_of(source.source());
            let mut step = run.within.step(events::REFRESH_QUOTA);
            let refreshed = source.refresh(&run, &mut step).await.unwrap();
            assert_eq!(refreshed.backfill.has_failed, is_read, "{:?}", source.source());
        }
    }

    #[test]
    fn a_history_that_was_not_read_is_told_beside_what_the_provider_said() {
        let refreshed = |failure, has_failed, latest| Refreshed {
            latest,
            failure,
            has_stored: false,
            has_forgotten: true,
            backfill: Backfill {
                has_failed,
                unlisted: 1,
                ..Backfill::default()
            },
        };
        for (failure, has_failed, latest, outcome) in [
            (None, false, 0, Outcome::Success),
            (Some(QuotaErrorReason::Unsupported), false, 0, Outcome::Success),
            (None, true, 1, Outcome::Degraded),
            (None, true, 0, Outcome::Failure),
            (Some(QuotaErrorReason::MalformedResult), false, 1, Outcome::Degraded),
        ] {
            assert_eq!(refreshed(failure, has_failed, latest).outcome(), outcome);
        }
        let told = refreshed(Some(QuotaErrorReason::Unsupported), true, 1);
        let told: Vec<String> = told.warnings(&LiveQuota::Codex.provider()).collect();
        let beginnings = [
            "The Codex CLI is unavailable",
            "Codex backfill read only",
            "Codex backfill could not advance",
            "Codex quota cursor could not be read",
        ];
        assert_eq!(told.len(), beginnings.len());
        for (told, beginning) in told.iter().zip(beginnings) {
            assert!(told.starts_with(beginning), "{told}");
        }
    }

    #[tokio::test]
    async fn an_answer_that_the_store_refuses_is_a_failure_of_the_provider() {
        let machine = Fixture::new().await;
        let source = UsageLimits::new(LiveQuota::Codex, machine.at("2026-07-15T12:00:00Z"));
        let now = source.host.clock.now();
        let answer = Ok(serde_json::json!({ "no": "observation" }));
        let key = key_of(LiveQuota::Codex, &machine.host.machine.current());
        let stored = source.store_answer(answer, key.clone(), now).await.unwrap();
        assert_eq!(stored, (Some(QuotaErrorReason::MalformedResult), false));
        assert_eq!(attempts(&machine, key).await, (Some(now), None));
    }
}
