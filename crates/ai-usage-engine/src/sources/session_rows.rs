//! What a source of Sessions stores of a collection.
//!
//! Each batch is one transaction. A run that stops between two of them leaves what is stored, and the next one collects
//! everything again: a row that did not change is not written again.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_sources::warning::CollectionWarning;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::import::import_batch;
use ai_usage_store_writer::rows::retire::retire_sessions;
use jiff::Timestamp;

use super::{Host, Run, RunReport, RunResult, warnings};

/// Sessions that a collector gives a row to and wants to retire at once.
pub(super) const EMITTED_AND_RETIRED: &str = "rowRetirement.emittedAndRetired";
/// Sessions to retire whose row breaks a rule of the store.
pub(super) const NOT_RETIRED: &str = "rowRetirement.storeRefused";

/// Whether a source stored something that no publication was asked for yet. A run that fails after some of its batches
/// asks for none, so the next one that ends well does.
#[derive(Clone, Default)]
pub(super) struct Unpublished(Arc<AtomicBool>);

impl Unpublished {
    fn note(&self, is_changed: bool) {
        self.0.fetch_or(is_changed, Ordering::Relaxed);
    }

    fn take(&self) -> bool {
        self.0.swap(false, Ordering::Relaxed)
    }
}

/// What a collector read.
pub(super) struct Collected<Batches> {
    /// Each made when it is asked for, on the thread of the store.
    pub(super) batches: Batches,
    /// In all batches.
    pub(super) row_count: usize,
    pub(super) harness_key: &'static str,
    pub(super) retired_session_ids: Vec<String>,
    /// The worst ones first.
    pub(super) warnings: Vec<CollectionWarning>,
}

/// What is left to store.
struct Rest<Batches> {
    batches: Batches,
    to_retire: BTreeSet<String>,
    emitted_and_retired: u64,
}

impl<Batches: Iterator<Item = Vec<UsageRow>>> Rest<Batches> {
    /// How many rows the next batch had, or `None` after the last one.
    fn store_next(
        &mut self,
        writer: &mut StoreWriter,
        (host, unpublished): (&Host, &Unpublished),
        now: Timestamp,
    ) -> Result<Option<usize>, StoreError> {
        let Some(rows) = self.batches.next() else {
            return Ok(None);
        };
        for id in rows.iter().filter_map(|row| row.source.source_session_id.as_ref()) {
            // It was seen as work, so it stays.
            self.emitted_and_retired += u64::from(self.to_retire.remove(id));
        }
        let count = rows.len();
        let import = import_batch(writer, &host.machine.of_rows(), rows, now)?;
        unpublished.note(import.inserted > 0 || import.updated > 0 || import.is_fleet_changed);
        Ok(Some(count))
    }
}

impl<Batches: Iterator<Item = Vec<UsageRow>> + Send + 'static> Collected<Batches> {
    /// Stores the rows, then retires what the collector takes back.
    pub(super) async fn store(
        self,
        source: SourceId,
        host: &Arc<Host>,
        run: &Run,
        unpublished: &Unpublished,
    ) -> RunResult {
        let definition = source.definition();
        let row_count = count(self.row_count);
        let tell = |completed: u64, message: Option<String>| {
            run.progress.tell(Progress {
                completed: Some(completed),
                message,
                phase: ProgressPhase::Importing,
                total: Some(row_count),
            });
        };
        let now = host.clock.now();
        let mut rest = Rest {
            batches: self.batches,
            to_retire: self.retired_session_ids.into_iter().collect(),
            emitted_and_retired: 0,
        };
        let mut stored = 0;
        loop {
            tell(stored, None);
            run.go_on()?;
            let (sharing, noting) = (Arc::clone(host), unpublished.clone());
            let next = move |writer: &mut StoreWriter| {
                let batch = rest.store_next(writer, (&sharing, &noting), now)?;
                Ok((rest, batch))
            };
            let batch;
            (rest, batch) = host.write(source, next).await?;
            let Some(batch) = batch else {
                break;
            };
            stored += count(batch);
        }
        run.go_on()?;
        let to_retire: Vec<String> = rest.to_retire.into_iter().collect();
        let (sharing, noting) = (Arc::clone(host), unpublished.clone());
        let retire = move |writer: &mut StoreWriter| {
            let machine = sharing.machine.of_rows();
            let retired = retire_sessions(writer, &machine, self.harness_key, &to_retire, sharing.clock.now())?;
            noting.note(retired.retired > 0);
            Ok(retired)
        };
        let retired = host.write(source, retire).await?;
        if retired.retired > 0 {
            let sessions = if retired.retired == 1 { "session" } else { "sessions" };
            let message = format!(
                "Retired {} {sessions} the collector no longer counts as {}.",
                retired.retired, definition.label
            );
            tell(stored, Some(message));
        }
        let refused = |operation, sessions: u64| {
            (sessions > 0).then(|| CollectionWarning {
                operation,
                rejected_records: Some(sessions),
                ..CollectionWarning::default()
            })
        };
        // Before those of the collector, which may be as many as a source has room for.
        let own = [
            refused(EMITTED_AND_RETIRED, rest.emitted_and_retired),
            refused(NOT_RETIRED, count(retired.skipped)),
        ];
        let warnings = own.into_iter().flatten().chain(self.warnings);
        let warnings = warnings::told(definition.label, warnings, host.clock.now());
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        Ok(RunReport {
            input_count: row_count,
            output_count: row_count,
            warnings,
            has_changed: unpublished.take(),
            has_to_back_off: false,
        })
    }
}

fn count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}
