//! What Claude Desktop keeps of its Sessions on this machine, for the Work view. A report takes the titles of it.

use std::sync::Arc;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::instant::Instant;
use ai_usage_sources::desktop_sessions::{self, DesktopPlaces};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::desktop_sessions::{begin_sweep, import_sweep};
use futures_util::future::BoxFuture;

use super::session_rows::{Changes, Unpublished, count, read_beside};
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source, warnings};

const SOURCE: SourceId = SourceId::ClaudeDesktopSessions;

pub(super) struct DesktopSessions {
    host: Arc<Host>,
    places: DesktopPlaces,
    unpublished: Unpublished,
}

impl DesktopSessions {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            places: DesktopPlaces::below(&host.home),
            unpublished: Unpublished::default(),
            host,
        }
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let now = self.host.clock.now();
        let collected_at = Instant::from(now);
        let machine_id = self.host.machine.of_rows().id;
        let begin = {
            let machine_id = machine_id.clone();
            move |writer: &mut StoreWriter| begin_sweep(writer, &machine_id, collected_at)
        };
        self.host.write(SOURCE, begin).await?;
        let read = {
            let (source, machine_id) = (Arc::clone(&self), machine_id.clone());
            move |cancellation: &_| {
                source.places.registry().map_or(Ok(None), |_| {
                    desktop_sessions::collect(&source.places, &machine_id, collected_at, cancellation).map(Some)
                })
            }
        };
        let sweep = read_beside(SOURCE, &run, read).await?.ok_or(RunFailure::InputGone)?;
        let session_count = count(sweep.sessions.len());
        for (phase, completed) in [
            (ProgressPhase::Normalizing, session_count),
            (ProgressPhase::Importing, 0),
        ] {
            run.progress.tell(Progress {
                completed: Some(completed),
                message: None,
                phase,
                total: Some(session_count),
            });
        }
        let (sessions, coverage) = (sweep.sessions, sweep.coverage);
        let (noting, cancellation) = (self.unpublished.clone(), run.cancellation.clone());
        let import = move |writer: &mut StoreWriter| {
            // Asked where nothing comes between the answer and the import.
            if cancellation.is_cancelled() {
                return Ok(None);
            }
            let has_other_titles = import_sweep(writer, &machine_id, (&sessions, &coverage), collected_at)?;
            noting.note(Changes {
                has_other_sessions: has_other_titles,
                has_other_machine: false,
            });
            Ok(Some(()))
        };
        self.host.write(SOURCE, import).await?.ok_or(RunFailure::Stopped)?;
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        let has_other_titles = self.unpublished.take().has_other_sessions;
        Ok(RunReport {
            input_count: coverage.files_seen,
            output_count: session_count,
            warnings: warnings::told(SOURCE.definition().label, sweep.warnings, now),
            has_changed: has_other_titles,
            has_stored: has_other_titles,
            has_to_back_off: false,
        })
    }
}

impl Source for DesktopSessions {
    fn id(&self) -> SourceId {
        SOURCE
    }

    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.places.registry().is_some())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}
