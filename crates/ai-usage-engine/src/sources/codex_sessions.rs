//! The Sessions of Codex, from the histories that it keeps on this machine.
//!
//! What a history says of requests and of Skills has no place in the store of this engine yet, so it is left out.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::instant::Instant;
use ai_usage_sources::codex_sessions::{Budget, CodexCollection, CodexPlaces, collect};
use ai_usage_sources::input::HistoryError;
use futures_util::future::BoxFuture;

use super::session_rows::{Collected, Unpublished};
use super::{Detection, Host, Lane, Run, RunFailure, RunResult, Source};
use crate::report;

const SOURCE: SourceId = SourceId::CodexSessions;

pub(super) struct CodexSessions {
    host: Arc<Host>,
    places: CodexPlaces,
    unpublished: Unpublished,
}

impl CodexSessions {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            places: CodexPlaces::below(&host.home),
            unpublished: Unpublished::default(),
            host,
        }
    }

    /// `None` when there is no history any more.
    fn read(&self, run: &Run) -> Result<Option<CodexCollection>, HistoryError> {
        if !self.host.has_used_codex() {
            return Ok(None);
        }
        let now = Instant::from(self.host.clock.now());
        collect(&self.places, &Budget::default(), now, &run.cancellation).map(Some)
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        run.progress.tell(Progress {
            completed: None,
            message: None,
            phase: ProgressPhase::Reading,
            total: None,
        });
        let source = Arc::clone(&self);
        let reading = tokio::task::spawn_blocking(move || (source.read(&run), run));
        let (read, run) = reading.await.map_err(|error| {
            if error.is_panic() {
                report::source_failed(SOURCE, "collector-panicked");
                return RunFailure::Failed;
            }
            RunFailure::Stopped
        })?;
        run.go_on()?;
        let collection = read.map_err(|error| {
            report::source_failed(SOURCE, error.reason());
            RunFailure::Failed
        })?;
        let mut collection = collection.ok_or(RunFailure::InputGone)?;
        let collected = Collected {
            row_count: collection.row_count(),
            harness_key: "codex",
            retired_session_ids: std::mem::take(&mut collection.retired_session_ids),
            warnings: std::mem::take(&mut collection.warnings),
            batches: collection,
        };
        collected.store(SOURCE, &self.host, &run, &self.unpublished).await
    }
}

impl Source for CodexSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.host.has_used_codex())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::sources::fixture::{Fixture, run_of};
    use crate::sources::ported;

    #[tokio::test]
    async fn a_machine_without_a_history_has_nothing_to_collect() {
        let machine = Fixture::new().await;
        let source = Arc::new(CodexSessions::new(Arc::clone(&machine.host)));
        assert!(!source.detect().is_detected());
        // The histories went away since the source was detected.
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(Arc::clone(&source).run(run).await, Err(RunFailure::InputGone));
        // Codex was used here, though no history is left.
        fs::create_dir(machine.path(".codex")).unwrap();
        fs::write(machine.path(".codex/session_index.jsonl"), "").unwrap();
        assert!(source.detect().is_detected());
        let (run, _progress) = run_of(SOURCE);
        assert_eq!(source.run(run).await.unwrap().output_count, 0);
    }

    #[tokio::test]
    async fn a_long_scan_does_not_keep_a_provider_from_being_asked() {
        let machine = Fixture::new().await;
        for source in ported(&machine.host) {
            let is_provider = source.lane() == Lane::Provider;
            assert_eq!(is_provider, source.id() != SOURCE);
        }
    }
}
