//! What the RTK tool saved in the Sessions of this machine. It adds to the rows that the sources of Sessions stored, so
//! those are read first, and then the history of RTK.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::harness_paths::HarnessPaths;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::usage_row::RtkSavings;
use ai_usage_sources::rtk_savings::{Window, collect};
use ai_usage_store::usage_row::UsageRow;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::local::{list_local_rows, read_local_rows};
use ai_usage_store_writer::rows::savings::store_savings;
use futures_util::future::BoxFuture;

use super::session_rows::{Unpublished, count};
use super::{Detection, Host, Lane, Run, RunFailure, RunReport, RunResult, Source, blocking, warnings};

const SOURCE: SourceId = SourceId::RtkSavings;
/// How many rows the store reads or writes at once, before it serves somebody else.
const ROWS_IN_A_BATCH: usize = 500;

pub(super) struct RtkSource {
    host: Arc<Host>,
    /// The rows as the last run read them, by their key. Reading one takes far longer than finding that it is the same.
    known: Mutex<HashMap<String, KnownRow>>,
    unpublished: Unpublished,
}

struct KnownRow {
    content_hash: String,
    /// `None` for a row that breaks a rule. The inner `None` is a Session of which no place or time is known.
    window: Option<Option<Window>>,
}

/// The rows that may have savings, each with its window at the same place.
#[derive(Default)]
struct Rows {
    row_keys: Vec<String>,
    windows: Vec<Option<Window>>,
}

fn window_of(row: &UsageRow) -> Option<Window> {
    Window::of(row.source_path()?, row.date(), row.end_date())
}

impl RtkSource {
    pub(super) fn new(host: Arc<Host>) -> Self {
        Self {
            host,
            known: Mutex::default(),
            unpublished: Unpublished::default(),
        }
    }

    fn is_there(&self) -> bool {
        self.host.has_any(&[|paths| paths.rtk_history])
    }

    /// Reads the rows that changed since the last run, and lists all.
    async fn rows(&self, run: &Run) -> Result<Rows, RunFailure> {
        let machine = self.host.machine.of_rows().id;
        let id = machine.clone();
        let list = move |writer: &mut StoreWriter| list_local_rows(writer, &id);
        let listed = self.host.write(SOURCE, list).await?;
        let mut known = std::mem::take(&mut *self.known.lock().unwrap_or_else(PoisonError::into_inner));
        let is_known = |row_key: &str, content_hash: &str| {
            let known = known.get(row_key).map(|row| &row.content_hash);
            known.is_some_and(|known| !known.is_empty() && known == content_hash)
        };
        let changed: Vec<String> = listed
            .iter()
            .filter(|row| !is_known(&row.row_key, &row.content_hash))
            .map(|row| row.row_key.clone())
            .collect();
        let mut changed_rows = HashMap::with_capacity(changed.len());
        for batch in changed.chunks(ROWS_IN_A_BATCH) {
            run.go_on()?;
            let (id, batch) = (machine.clone(), batch.to_vec());
            let read = move |writer: &mut StoreWriter| read_local_rows(writer, &id, &batch, window_of);
            for (version, window) in self.host.write(SOURCE, read).await? {
                let content_hash = version.content_hash;
                changed_rows.insert(version.row_key, KnownRow { content_hash, window });
            }
        }
        let mut rows = Rows::default();
        let mut next = HashMap::with_capacity(listed.len());
        for version in listed {
            // A row that stopped to count since it was listed is in neither.
            let row = changed_rows.remove(&version.row_key).or_else(|| {
                let row = known.remove(&version.row_key)?;
                (row.content_hash == version.content_hash).then_some(row)
            });
            let Some(row) = row else {
                continue;
            };
            if let Some(window) = &row.window {
                rows.row_keys.push(version.row_key.clone());
                rows.windows.push(window.clone());
            }
            next.insert(version.row_key, row);
        }
        *self.known.lock().unwrap_or_else(PoisonError::into_inner) = next;
        Ok(rows)
    }

    async fn collect(self: Arc<Self>, run: Run) -> RunResult {
        let tell = |phase, progress: Option<(u64, u64)>| {
            run.progress.tell(Progress {
                completed: progress.map(|(completed, _)| completed),
                message: None,
                phase,
                total: progress.map(|(_, total)| total),
            });
        };
        tell(ProgressPhase::Reading, None);
        let source = Arc::clone(&self);
        if !blocking(SOURCE, move || source.is_there()).await? {
            return Err(RunFailure::InputGone);
        }
        let Rows { row_keys, windows } = self.rows(&run).await?;
        let total = count(row_keys.len());
        tell(ProgressPhase::Normalizing, Some((total, total)));
        let databases = HarnessPaths::candidates(&self.host.home, |paths| paths.rtk_history);
        let cancellation = run.cancellation.clone();
        let collection = blocking(SOURCE, move || collect(&databases, &windows, &cancellation)).await?;
        run.go_on()?;
        tell(ProgressPhase::Importing, Some((0, total)));
        let savings: Vec<(String, RtkSavings)> = collection
            .savings
            .into_iter()
            .filter_map(|(place, savings)| Some((row_keys.get(place)?.clone(), savings)))
            .collect();
        for batch in savings.chunks(ROWS_IN_A_BATCH) {
            run.go_on()?;
            let (batch, now) = (batch.to_vec(), self.host.clock.now());
            let store = move |writer: &mut StoreWriter| store_savings(writer, &batch, now);
            let import = self.host.write(SOURCE, store).await?;
            self.unpublished.note(import.is_report_changed);
        }
        let label = SOURCE.definition().label;
        let warnings = warnings::told(label, collection.warning, self.host.clock.now());
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        Ok(RunReport {
            input_count: total,
            output_count: count(savings.len()),
            warnings,
            has_changed: self.unpublished.take(),
            has_to_back_off: false,
        })
    }
}

impl Source for RtkSource {
    fn id(&self) -> SourceId {
        SOURCE
    }

    /// The one of the sources whose rows it adds to: none changes them meanwhile.
    fn lane(&self) -> Lane {
        Lane::Heavy
    }

    fn detect(&self) -> Detection {
        Detection::of(self.is_there())
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        Box::pin(self.collect(run))
    }
}
