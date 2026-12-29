//! The sources of the catalogue, one module for each kind. A source finds out whether its input is there, reads it and
//! stores what it read. When it runs is up to the [schedule](crate::schedule).
//!
//! To add one: write its module, then name it in [`source`].

mod checkouts;
mod claude_sessions;
mod codex_limits;
mod codex_sessions;
mod codex_work;
mod cursor_sessions;
mod desktop_sessions;
mod desktop_targets;
mod executor_capabilities;
#[cfg(test)]
mod fixture;
mod jira_issues;
mod opencode_sessions;
mod pull_requests;
mod recorded_skills;
mod rtk_savings;
mod session_rows;
mod usage_limits;
mod warnings;

use std::path::PathBuf;
use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_control::source_control::{Availability, LastOutcome, Progress, Reason, ReasonCode, Warning};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::{Cause, Within};
use ai_usage_sources::input::HistoryError;
use ai_usage_sources::quota::{LiveQuota, QuotaHost};
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use futures_util::future::BoxFuture;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::own_machine::OwnMachine;
use crate::store::{Store, WriteError};
use crate::{events, report};
use checkouts::Checkouts;
use claude_sessions::ClaudeSessions;
use codex_sessions::CodexSessions;
use cursor_sessions::CursorSessions;
use desktop_sessions::DesktopSessions;
use desktop_targets::LookedAt;
use executor_capabilities::ExecutorCapabilities;
use jira_issues::JiraIssues;
use opencode_sessions::OpencodeSessions;
use pull_requests::PullRequests;
use rtk_savings::RtkSource;
use usage_limits::UsageLimits;

/// What the sources share.
pub(crate) struct Host {
    pub(crate) clock: Clock,
    pub(crate) files: ConfigFiles,
    /// Below it the harnesses keep their histories.
    pub(crate) home: PathBuf,
    pub(crate) machine: OwnMachine,
    pub(crate) quota: QuotaHost,
    pub(crate) store: Store,
}

/// Every source, in the order of the catalogue.
pub(crate) fn all(host: &Arc<Host>) -> Vec<Arc<dyn Source>> {
    let looked_at = LookedAt::default();
    SourceId::ALL
        .map(|id| source(id, Arc::clone(host), looked_at.clone()))
        .to_vec()
}

fn source(id: SourceId, host: Arc<Host>, looked_at: LookedAt) -> Arc<dyn Source> {
    match id {
        SourceId::ClaudeSessions => Arc::new(ClaudeSessions::new(host)),
        SourceId::CodexSessions => Arc::new(CodexSessions::new(host)),
        SourceId::OpencodeSessions => Arc::new(OpencodeSessions::new(host)),
        SourceId::CursorSessions => Arc::new(CursorSessions::new(host)),
        SourceId::ClaudeDesktopSessions => Arc::new(DesktopSessions::new(host, looked_at)),
        SourceId::CodexUsageLimits => Arc::new(UsageLimits::new(LiveQuota::Codex, host)),
        SourceId::ClaudeUsageLimits => Arc::new(UsageLimits::new(LiveQuota::Claude, host)),
        SourceId::OpencodeUsageLimits => Arc::new(UsageLimits::new(LiveQuota::OpenCode, host)),
        SourceId::ExecutorsCapabilities => Arc::new(ExecutorCapabilities::new(host)),
        SourceId::RtkSavings => Arc::new(RtkSource::new(host)),
        SourceId::CheckoutsStatus => Arc::new(Checkouts::new(host, looked_at)),
        SourceId::GithubPullRequests => Arc::new(PullRequests::new(host, looked_at)),
        SourceId::JiraIssues => Arc::new(JiraIssues::new(host, looked_at)),
    }
}

impl Host {
    /// Whether one of these files or directories is there, where this platform or another one keeps it.
    fn has_any<const N: usize>(&self, paths: [fn(HarnessPaths) -> PathBuf; N]) -> bool {
        let mut candidates = paths.iter().flat_map(|path| HarnessPaths::candidates(&self.home, path));
        candidates.any(|path| path.exists())
    }

    fn has_used_claude(&self) -> bool {
        self.has_any([|paths| paths.claude.projects, |paths| paths.claude.history])
    }

    fn has_used_codex(&self) -> bool {
        self.has_any([|paths| paths.codex.sessions, |paths| paths.codex.session_index])
    }

    fn has_used_opencode(&self) -> bool {
        self.has_any([|paths| paths.opencode.live, |paths| paths.opencode.stable])
    }

    async fn write<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut StoreWriter) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, RunFailure> {
        self.store.write(work).await.map_err(|error| match &error {
            WriteError::Closed => RunFailure::Stopped,
            WriteError::Store(_) => RunFailure::Failed(events::of_write(&error)),
        })
    }

    /// The same for a run that may have been stopped. This is asked where nothing comes between the answer and the change.
    async fn write_unless_stopped<T: Send + 'static>(
        &self,
        run: &Run,
        work: impl FnOnce(&mut StoreWriter) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, RunFailure> {
        let cancellation = run.cancellation.clone();
        let written = self.write(move |writer| {
            if cancellation.is_cancelled() {
                return Ok(None);
            }
            work(writer).map(Some)
        });
        written.await?.ok_or(RunFailure::Stopped)
    }
}

/// Does work that waits for the disk, on a thread where it holds nobody up.
async fn blocking<T: Send + 'static>(
    source: SourceId,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, RunFailure> {
    tokio::task::spawn_blocking(work).await.map_err(|error| {
        if error.is_panic() {
            report::source_panicked(source, "collector-panicked");
            return RunFailure::Failed(events::panicked());
        }
        RunFailure::Stopped
    })
}

pub(crate) trait Source: Send + Sync {
    fn id(&self) -> SourceId;

    fn lane(&self) -> Lane;

    /// Whether there is something to collect. It may look at files, so it is called on a blocking thread.
    fn detect(&self) -> Detection;

    /// Collects once. When the run is cancelled, it ends what it started and returns soon.
    ///
    /// A run that takes long stores what it reads in bounded batches, each one a call of [`Store::write`], and works on
    /// blocking threads. So whatever else is due is served between two batches.
    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult>;
}

/// Sources of one lane run one after the other, and the lanes run beside each other.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Lane {
    /// Asks a provider or an installed client, and waits for it most of the time. A long scan does not keep it from being
    /// asked in time.
    Provider,
    /// Reads histories. One is enough for the disk, the processor and the memory.
    Heavy,
}

impl Lane {
    pub(crate) const ALL: [Self; 2] = [Self::Provider, Self::Heavy];
}

pub(crate) struct Run {
    pub(crate) cancellation: CancellationToken,
    pub(crate) progress: ProgressReport,
    /// Where the parts of the run belong that the log of events tells.
    pub(crate) within: Within,
}

impl Run {
    /// Fails once the run is cancelled.
    fn go_on(&self) -> Result<(), RunFailure> {
        if self.cancellation.is_cancelled() {
            return Err(RunFailure::Stopped);
        }
        Ok(())
    }
}

/// Tells how far a run is.
#[derive(Clone)]
pub(crate) struct ProgressReport {
    pub(crate) source: SourceId,
    pub(crate) told: mpsc::Sender<(SourceId, Progress)>,
}

impl ProgressReport {
    pub(crate) fn tell(&self, progress: Progress) {
        // What comes too fast is left out, and nobody listens any more when the engine stops.
        drop(self.told.try_send((self.source, progress)));
    }
}

pub(crate) type RunResult = Result<RunReport, RunFailure>;

/// A run that did what it could.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct RunReport {
    pub(crate) input_count: u64,
    pub(crate) output_count: u64,
    pub(crate) warnings: Vec<Warning>,
    /// The report may say something else now, so it is published. A quota reading never changes it.
    pub(crate) has_changed: bool,
    /// Something was read that the store did not have, whether a report shows it or not. That the same was seen again is
    /// nothing new.
    pub(crate) has_stored: bool,
    /// What was asked did not answer. It is asked less often while that lasts.
    pub(crate) has_to_back_off: bool,
    /// It left something that nobody has tried yet, and nothing keeps the next run from it.
    pub(crate) continues_soon: bool,
    /// Its input went away while it ran, and why there is nothing to collect. What it found until then is told all the same.
    pub(crate) unavailable: Option<(ReasonCode, &'static str)>,
    /// The sources that have something to look at now which they did not know of.
    pub(crate) wakes: Vec<SourceId>,
}

impl RunReport {
    /// What the run came to, in a word.
    pub(crate) fn outcome(&self) -> LastOutcome {
        if self.unavailable.is_some() {
            LastOutcome::Skipped
        } else if self.warnings.is_empty() {
            LastOutcome::Success
        } else {
            LastOutcome::Warning
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RunFailure {
    /// There is nothing to collect, and why.
    Unavailable(ReasonCode, &'static str),
    /// The run reads settings that make no sense, or cannot be read. Somebody has to put them right. What failed is for the
    /// log of events.
    Misconfigured(Cause),
    /// Why, for the log of events. The journal knows it already.
    Failed(Cause),
    TimedOut,
    /// The run was cancelled.
    Stopped,
}

impl RunFailure {
    /// The input was there when the source was detected, and is not any more.
    pub(crate) const INPUT_GONE: Self = Self::Unavailable(
        ReasonCode::RunUnavailable,
        "The supported local input is no longer available.",
    );
}

impl From<ConfigError> for RunFailure {
    fn from(error: ConfigError) -> Self {
        Self::Misconfigured(events::of_configuration(&error))
    }
}

impl From<HistoryError> for RunFailure {
    fn from(error: HistoryError) -> Self {
        Self::Failed(events::of_history(&error))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Detection {
    pub(crate) availability: Availability,
    pub(crate) reason: Reason,
}

impl Detection {
    pub(crate) fn of(is_detected: bool) -> Self {
        Self::with(if is_detected {
            Availability::Detected
        } else {
            Availability::NotDetected
        })
    }

    fn with(availability: Availability) -> Self {
        Self {
            availability,
            reason: Self::reason_for(availability),
        }
    }

    pub(crate) fn is_detected(&self) -> bool {
        self.availability == Availability::Detected
    }

    pub(crate) fn reason_for(availability: Availability) -> Reason {
        let (code, message) = match availability {
            Availability::Detected => (ReasonCode::None, None),
            Availability::NotDetected => (ReasonCode::InputMissing, Some("No supported local input was found.")),
            Availability::Unsupported => (
                ReasonCode::UnsupportedPlatform,
                Some("This source is not supported on the current platform."),
            ),
            Availability::Misconfigured => (ReasonCode::Misconfigured, Some("The source configuration is invalid.")),
        };
        Reason {
            code,
            message: message.map(str::to_owned),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixture::Fixture;
    use super::*;

    #[tokio::test]
    async fn every_source_of_the_catalogue_is_told_once_and_in_its_order() {
        let machine = Fixture::new().await;
        let sources = all(&machine.host);
        let ids: Vec<SourceId> = sources.iter().map(|source| source.id()).collect();
        assert_eq!(ids, SourceId::ALL);
        for source in sources {
            assert!(!source.detect().is_detected(), "{}", source.id());
        }
    }
}
