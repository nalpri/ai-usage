//! How a source of Sessions reads the histories of its harness, and what it stores of them.
//!
//! The rows are one transaction, and the Sessions to retire another one after it. So the report that an engine publishes
//! when it starts never has a part of the rows, however the one before ended. The Skills that the Sessions used are a third
//! one. What they asked and whom they launched come last, and no report shows it.

use std::collections::BTreeSet;
use std::ops::ControlFlow;
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{Progress, ProgressPhase};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::launch_evidence::LaunchEvidence;
use ai_usage_domain::skill_observation::SkillEvidence;
use ai_usage_domain::source_turn::{HeldRow, ReproducedRow, TurnRules};
use ai_usage_sources::warning::CollectionWarning;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::launches::{MAX_SESSIONS, record_launches};
use ai_usage_store_writer::rows::import::import_collection;
use ai_usage_store_writer::rows::retire::retire_sessions;
use ai_usage_store_writer::rows::supersede::supersede_reproduced;
use ai_usage_store_writer::rows::turns::{HeldImport, import_held};
use ai_usage_store_writer::skills::record_skills;
use tokio_util::sync::CancellationToken;

use super::codex_work::CodexWork;
use super::recorded_skills::RecordedSkills;
use super::{Host, Run, RunFailure, RunReport, RunResult, blocking, warnings};

/// Sessions that a collector gives a row to and wants to retire at once.
pub(super) const EMITTED_AND_RETIRED: &str = "rowRetirement.emittedAndRetired";
/// Sessions to retire whose row breaks a rule of the store.
pub(super) const NOT_RETIRED: &str = "rowRetirement.storeRefused";
/// Rows that others replace, but which break a rule of the store or whose record does.
pub(super) const NOT_SUPERSEDED: &str = "rowSupersession.storeRefused";
/// Sessions whose launches the store cannot name.
pub(super) const LAUNCHES_REFUSED: &str = "launchEvidence.storeRefused";

/// What a source knows of its runs before, for as long as the engine runs.
#[derive(Clone, Default)]
pub(super) struct Memory {
    unpublished: Unpublished,
    skills: RecordedSkills,
}

/// What a source changed that no publication was asked for yet. A run that stops after it stored the rows asks for none,
/// so the next one that ends well does.
#[derive(Clone, Default)]
pub(super) struct Unpublished(Arc<Mutex<Changes>>);

#[derive(Clone, Copy, Default)]
pub(super) struct Changes {
    /// A Session is new, says something else or counts no more, or something else is known of its Skills or savings.
    pub(super) has_other_facts: bool,
    /// The report shows the machine, or when it was last seen, in another way.
    pub(super) has_other_machine: bool,
}

impl Unpublished {
    pub(super) fn note(&self, changes: Changes) {
        let mut noted = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        noted.has_other_facts |= changes.has_other_facts;
        noted.has_other_machine |= changes.has_other_machine;
    }

    pub(super) fn take(&self) -> Changes {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// What a collector read.
pub(super) struct Collected<Batches> {
    /// Each made when it is asked for, on the thread of the store.
    pub(super) batches: Batches,
    /// In all batches.
    pub(super) row_count: usize,
    pub(super) harness_key: &'static str,
    /// For a harness whose turns can be told apart, when they were read. Then each row comes with its own.
    pub(super) turns: Option<TurnRules>,
    /// Rows that it gave before, and whose turns others have now.
    pub(super) reproduced: Vec<ReproducedRow>,
    pub(super) retired_session_ids: Vec<String>,
    /// Which Sessions each one started, for a harness that says so.
    pub(super) launches: Vec<LaunchEvidence>,
    /// `None` for a harness of which nobody looks whether it says so. Then no reader takes it for one that used none.
    pub(super) skills: Option<SkillEvidence>,
    /// `None` for a harness that does not record what a Session asks.
    pub(super) work: Option<CodexWork>,
    /// The worst ones first.
    pub(super) warnings: Vec<CollectionWarning>,
}

/// Reads what is on the disk with `read`, on a thread that may wait.
pub(super) async fn read_beside<Found: Send + 'static, Failure: Into<RunFailure> + Send + 'static>(
    source: SourceId,
    run: &Run,
    read: impl FnOnce(&CancellationToken) -> Result<Found, Failure> + Send + 'static,
) -> Result<Found, RunFailure> {
    run.progress.tell(Progress {
        completed: None,
        message: None,
        phase: ProgressPhase::Reading,
        total: None,
    });
    let cancellation = run.cancellation.clone();
    let read = blocking(source, move || read(&cancellation)).await?;
    run.go_on()?;
    read.map_err(Into::into)
}

/// Reads the histories of a harness with `read`, on a thread that may wait, and stores what it gives. It gives nothing when
/// there is no history any more, and then every row stays.
pub(super) async fn collect<Row, Batches, Failure>(
    source: SourceId,
    host: &Arc<Host>,
    run: Run,
    memory: &Memory,
    read: impl FnOnce(Instant, &CancellationToken) -> Result<Option<Collected<Batches>>, Failure> + Send + 'static,
) -> RunResult
where
    Row: Into<HeldRow>,
    Batches: Iterator<Item = Vec<Row>> + Send + 'static,
    Failure: Into<RunFailure> + Send + 'static,
{
    let now = Instant::from(host.clock.now());
    let read = move |cancellation: &CancellationToken| read(now, cancellation);
    let collected = read_beside(source, &run, read).await?.ok_or(RunFailure::InputGone)?;
    collected.store(source, host, &run, memory).await
}

/// The rows are in the store.
struct Imported {
    row_count: u64,
    /// Without the Sessions that have a row.
    to_retire: Vec<String>,
    emitted_and_retired: u64,
    not_superseded: usize,
}

impl<Row: Into<HeldRow>, Batches: Iterator<Item = Vec<Row>> + Send + 'static> Collected<Batches> {
    /// Stores the rows, then retires what the collector takes back.
    async fn store(mut self, source: SourceId, host: &Arc<Host>, run: &Run, memory: &Memory) -> RunResult {
        let Memory {
            unpublished,
            skills: recorded,
        } = memory;
        let definition = source.definition();
        let (row_count, harness_key) = (count(self.row_count), self.harness_key);
        let mut warnings = std::mem::take(&mut self.warnings);
        let launches = std::mem::take(&mut self.launches);
        let skills = self.skills.take();
        let (reproduced, turns) = (std::mem::take(&mut self.reproduced), self.turns);
        let work = self.work.take();
        let tell = |phase, completed, message| {
            run.progress.tell(Progress {
                completed: Some(completed),
                message,
                phase,
                total: Some(row_count),
            });
        };
        tell(ProgressPhase::Normalizing, row_count, None);
        tell(ProgressPhase::Importing, 0, None);
        let (sharing, noting, cancellation) = (Arc::clone(host), unpublished.clone(), run.cancellation.clone());
        let import = move |writer: &mut StoreWriter| self.import(writer, (&sharing, &noting), &cancellation);
        let imported = match host.write(import).await? {
            ControlFlow::Continue(imported) => imported,
            ControlFlow::Break(stopped) => return Err(stopped),
        };
        let Imported {
            row_count: stored,
            to_retire,
            emitted_and_retired,
            not_superseded,
        } = imported;
        let (sharing, noting, cancellation) = (Arc::clone(host), unpublished.clone(), run.cancellation.clone());
        let retire = move |writer: &mut StoreWriter| {
            // Asked where nothing comes between the answer and the retirement.
            if cancellation.is_cancelled() {
                return Ok(None);
            }
            let machine = sharing.machine.of_rows();
            let retired = retire_sessions(writer, &machine, harness_key, &to_retire, sharing.clock.now())?;
            noting.note(Changes {
                has_other_facts: retired.retired > 0,
                has_other_machine: false,
            });
            Ok(Some(retired))
        };
        let retired = host.write(retire).await?.ok_or(RunFailure::Stopped)?;
        if retired.retired > 0 {
            let sessions = if retired.retired == 1 { "session" } else { "sessions" };
            let message = format!(
                "Retired {} {sessions} the collector no longer counts as {}.",
                retired.retired, definition.label
            );
            tell(ProgressPhase::Importing, stored, Some(message));
        }
        let mut not_superseded = [not_superseded, 0];
        if !reproduced.is_empty() {
            let (sharing, noting, cancellation) = (Arc::clone(host), unpublished.clone(), run.cancellation.clone());
            let supersede = move |writer: &mut StoreWriter| {
                // Asked here for the same reason as above.
                if cancellation.is_cancelled() {
                    return Ok(None);
                }
                let machine = sharing.machine.of_rows();
                let (version, now) = (turns.map(|turns| turns.key_version), sharing.clock.now());
                let superseded = supersede_reproduced(writer, &machine, harness_key, version, &reproduced, now)?;
                noting.note(Changes {
                    has_other_facts: superseded.superseded > 0,
                    has_other_machine: false,
                });
                Ok(Some(superseded.skipped))
            };
            not_superseded[1] = host.write(supersede).await?.ok_or(RunFailure::Stopped)?;
        }
        if let Some(mut skills) = skills {
            let (sharing, noting, cancellation) = (Arc::clone(host), unpublished.clone(), run.cancellation.clone());
            let recorded = recorded.clone();
            let record = move |writer: &mut StoreWriter| {
                // Asked here for the same reason as above.
                if cancellation.is_cancelled() {
                    return Ok(None);
                }
                let digests = recorded.leave_out_known(&mut skills);
                let machine = sharing.machine.of_rows();
                let has_other_facts = record_skills(writer, &machine.id, harness_key, &skills, sharing.clock.now())?;
                recorded.remember(digests);
                noting.note(Changes {
                    has_other_facts,
                    has_other_machine: false,
                });
                Ok(Some(()))
            };
            host.write(record).await?.ok_or(RunFailure::Stopped)?;
        }
        if let Some(work) = work {
            work.store(host, run).await?;
        }
        let launches_refused = store_launches(host, run, harness_key, launches).await?;
        let refused = |operation, sessions: u64| {
            (sessions > 0).then(|| CollectionWarning {
                operation,
                rejected_records: Some(sessions),
                ..CollectionWarning::default()
            })
        };
        warnings.extend(refused(EMITTED_AND_RETIRED, emitted_and_retired));
        warnings.extend(refused(NOT_RETIRED, count(retired.skipped)));
        // The store looks at those that it knows the turns of, and at those that the collector made again.
        warnings.extend(
            not_superseded
                .into_iter()
                .filter_map(|rows| refused(NOT_SUPERSEDED, count(rows))),
        );
        warnings.extend(refused(LAUNCHES_REFUSED, launches_refused));
        let warnings = warnings::told(definition.label, warnings, host.clock.now());
        // Nobody listens to a run that was stopped, so what it changed has to be told by another one.
        run.go_on()?;
        let Changes {
            has_other_facts,
            has_other_machine,
        } = unpublished.take();
        Ok(RunReport {
            input_count: row_count,
            output_count: row_count,
            warnings,
            has_changed: has_other_facts || has_other_machine,
            has_stored: has_other_facts,
            ..RunReport::default()
        })
    }
}

impl<Row: Into<HeldRow>, Batches: Iterator<Item = Vec<Row>>> Collected<Batches> {
    /// Stores every row or none.
    fn import(
        self,
        writer: &mut StoreWriter,
        (host, unpublished): (&Host, &Unpublished),
        cancellation: &CancellationToken,
    ) -> Result<ControlFlow<RunFailure, Imported>, StoreError> {
        let mut imported = Imported {
            row_count: 0,
            to_retire: Vec::new(),
            emitted_and_retired: 0,
            not_superseded: 0,
        };
        let mut to_retire: BTreeSet<String> = self.retired_session_ids.into_iter().collect();
        let mut batches = self.batches;
        let next = || {
            if cancellation.is_cancelled() {
                return Some(ControlFlow::Break(RunFailure::Stopped));
            }
            let rows: Vec<HeldRow> = batches.next()?.into_iter().map(Into::into).collect();
            for id in rows
                .iter()
                .filter_map(|held| held.row.source.source_session_id.as_ref())
            {
                // It was seen as work, so it stays.
                imported.emitted_and_retired += u64::from(to_retire.remove(id));
            }
            imported.row_count += count(rows.len());
            Some(ControlFlow::Continue(rows))
        };
        let (machine, now, batches) = (host.machine.of_rows(), host.clock.now(), std::iter::from_fn(next));
        let stored = match self.turns {
            Some(turns) => import_held(writer, &machine, self.harness_key, turns, batches, now)?,
            None => {
                let rows = |held: Vec<HeldRow>| held.into_iter().map(|held| held.row).collect();
                let stored = import_collection(writer, &machine, batches.map(|batch| batch.map_continue(rows)), now)?;
                stored.map_continue(|rows| HeldImport {
                    rows,
                    ..HeldImport::default()
                })
            }
        };
        Ok(match stored {
            ControlFlow::Break(ended) => ControlFlow::Break(ended),
            ControlFlow::Continue(HeldImport {
                rows,
                superseded,
                reactivated,
                skipped,
            }) => {
                unpublished.note(Changes {
                    has_other_facts: rows.inserted + rows.updated + superseded + reactivated > 0,
                    has_other_machine: rows.is_fleet_changed,
                });
                imported.not_superseded = skipped;
                imported.to_retire = to_retire.into_iter().collect();
                ControlFlow::Continue(imported)
            }
        })
    }
}

/// Stores the launches, and gives the number of Sessions whose launches were refused. A run that is stopped in between left
/// a part of them, and the next one stores them all again.
async fn store_launches(
    host: &Arc<Host>,
    run: &Run,
    harness_key: &'static str,
    launches: Vec<LaunchEvidence>,
) -> Result<u64, RunFailure> {
    let mut launches = launches.into_iter();
    let observed_at = host.clock.now();
    let mut refused = 0;
    loop {
        let batch: Vec<LaunchEvidence> = launches.by_ref().take(MAX_SESSIONS).collect();
        if batch.is_empty() {
            return Ok(refused);
        }
        run.go_on()?;
        let sharing = Arc::clone(host);
        let record = move |writer: &mut StoreWriter| {
            record_launches(writer, &sharing.machine.of_rows().id, harness_key, &batch, observed_at)
        };
        refused += count(host.write(record).await?);
    }
}

pub(super) fn count(length: usize) -> u64 {
    u64::try_from(length).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::launch_evidence::LaunchKind;
    use ai_usage_domain::skill_observation::{Sighting, SkillObservation, Tier};
    use ai_usage_domain::usage_row::UsageRow;
    use serde_json::json;

    use super::*;
    use crate::sources::RunFailure;
    use crate::sources::fixture::{Fixture, run_of};

    const SOURCE: SourceId = SourceId::CodexSessions;

    /// What a source keeps between its runs.
    struct Collector {
        machine: Fixture,
        memory: Memory,
        skills: Option<SkillEvidence>,
    }

    impl Collector {
        async fn new() -> Self {
            Self {
                machine: Fixture::new().await,
                memory: Memory::default(),
                skills: None,
            }
        }

        async fn store<Batches>(&self, batches: Batches, retired: &[&str], run: &Run) -> RunResult
        where
            Batches: Iterator<Item = Vec<UsageRow>> + Send + 'static,
        {
            self.store_all(batches, retired, Vec::new(), run).await
        }

        async fn store_all<Batches>(
            &self,
            batches: Batches,
            retired: &[&str],
            launches: Vec<LaunchEvidence>,
            run: &Run,
        ) -> RunResult
        where
            Batches: Iterator<Item = Vec<UsageRow>> + Send + 'static,
        {
            let unreadable = CollectionWarning {
                operation: "malformedHistoryLine",
                rejected_records: Some(1),
                ..CollectionWarning::default()
            };
            let deleting = CollectionWarning {
                operation: "claude.settings",
                ..CollectionWarning::default()
            };
            let collected = Collected {
                batches,
                row_count: 2,
                harness_key: "codex",
                turns: None,
                reproduced: Vec::new(),
                retired_session_ids: retired.iter().copied().map(str::to_owned).collect(),
                launches,
                skills: self.skills.clone(),
                work: None,
                warnings: vec![unreadable, deleting],
            };
            collected.store(SOURCE, &self.machine.host, run, &self.memory).await
        }

        fn connect(&self) -> rusqlite::Connection {
            rusqlite::Connection::open(self.machine.path("store/usage.sqlite")).unwrap()
        }

        fn launch_count(&self) -> usize {
            let count = "SELECT count(*) FROM session_launch_edges";
            self.connect().query_row(count, [], |row| row.get(0)).unwrap()
        }

        /// How often it is known what a pass over the histories missed: once, or never.
        fn skill_state_count(&self) -> usize {
            let count = "SELECT count(*) FROM skill_observation_collection_state";
            self.connect().query_row(count, [], |row| row.get(0)).unwrap()
        }

        /// Each Session with a Skill that it used.
        fn skills_used(&self) -> Vec<String> {
            let store = self.connect();
            let query = "SELECT session_id || ' ' || skill_name FROM skill_observations ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }

        /// The Sessions that count.
        fn active(&self) -> Vec<String> {
            let store = self.connect();
            let query = "SELECT source_session_id FROM usage_rows WHERE status = 'active' ORDER BY 1";
            let mut statement = store.prepare(query).unwrap();
            let rows = statement.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        }
    }

    /// Of as many Sessions, each of which started another one.
    fn launches(count: usize) -> Vec<LaunchEvidence> {
        let session = |index| {
            let mut session = LaunchEvidence::new(&format!("session-{index}"), true);
            session.add("call", LaunchKind::Spawn, Instant::from_ms(0).unwrap(), Some("agent"));
            session
        };
        (0..count).map(session).collect()
    }

    /// They are stored in as many parts as it takes, and what each part says of them counts.
    #[tokio::test]
    async fn the_refused_launches_of_every_part_are_told() {
        let collector = Collector::new().await;
        let mut of_two_parts = launches(MAX_SESSIONS + 9);
        for place in [0, 1, MAX_SESSIONS + 3] {
            of_two_parts.get_mut(place).unwrap().parent_session_id = " ".to_owned();
        }
        let (run, _progress) = run_of(SOURCE);
        let rows = batches(["one", "two"]);
        let report = collector.store_all(rows, &[], of_two_parts, &run).await.unwrap();
        let refused = report.warnings.iter().find(|warning| warning.code == LAUNCHES_REFUSED);
        let message = refused.and_then(|warning| warning.message.as_deref()).unwrap();
        assert!(message.contains("the launch evidence of 3 session(s)"), "{message}");
        assert_eq!(collector.launch_count(), MAX_SESSIONS + 6);
        let first = "SELECT min(first_observed_at), max(first_observed_at) FROM session_launch_edges";
        let dates: (String, String) = collector
            .connect()
            .query_row(first, [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        let now = format!("{:.3}", collector.machine.host.clock.now());
        assert_eq!(dates, (now.clone(), now));
    }

    fn codes(report: &RunReport) -> Vec<&str> {
        report.warnings.iter().map(|warning| warning.code.as_str()).collect()
    }

    fn row(id: &str) -> UsageRow {
        serde_json::from_value(json!({
            "calls": 1, "costActual": null, "costApprox": 0.5, "costKnown": true, "date": "2026-06-01T09:00:00.000Z",
            "durationMs": 60_000, "endDate": "2026-06-01T09:01:00.000Z", "harness": "Codex", "linesAdded": null,
            "linesDeleted": null, "model": "gpt-5", "name": "Synthetic", "project": "ai-usage", "provider": "OpenAI",
            "source": { "harnessKey": "codex", "sourceSessionId": id }, "tokCr": 0, "tokCw": 0, "tokIn": 100,
            "tokOut": 10, "tools": 0, "turns": 1,
        }))
        .unwrap()
    }

    fn batches(ids: [&str; 2]) -> impl Iterator<Item = Vec<UsageRow>> + Send + 'static {
        ids.map(|id| vec![row(id)]).into_iter()
    }

    #[tokio::test]
    async fn a_session_is_retired_unless_it_was_collected_too() {
        let collector = Collector::new().await;
        let (first, _progress) = run_of(SOURCE);
        let report = collector
            .store(batches(["one", "two"]), &["two", "unknown"], &first)
            .await
            .unwrap();
        assert_eq!(collector.active(), ["one", "two"]);
        assert_eq!((report.input_count, report.output_count), (2, 2));
        assert_eq!(
            codes(&report),
            ["claude.settings", EMITTED_AND_RETIRED, "malformedHistoryLine"]
        );

        let (second, mut progress) = run_of(SOURCE);
        let report = collector
            .store(batches(["one", "one"]), &["two"], &second)
            .await
            .unwrap();
        assert_eq!(collector.active(), ["one"]);
        assert_eq!(
            (report.has_changed, codes(&report)),
            (true, vec!["claude.settings", "malformedHistoryLine"])
        );
        let mut told = Vec::new();
        while let Ok((_, progress)) = progress.try_recv() {
            assert_eq!(progress.total, Some(2));
            told.push((progress.phase, progress.completed.unwrap(), progress.message));
        }
        let retired = "Retired 1 session the collector no longer counts as Codex sessions.".to_owned();
        let expected = [
            (ProgressPhase::Normalizing, 2, None),
            (ProgressPhase::Importing, 0, None),
            (ProgressPhase::Importing, 2, Some(retired)),
        ];
        assert_eq!(told, expected);
    }

    #[tokio::test]
    async fn a_session_that_the_store_does_not_retire_is_a_warning() {
        let collector = Collector::new().await;
        let (first, _progress) = run_of(SOURCE);
        collector.store(batches(["one", "two"]), &[], &first).await.unwrap();
        let damage = "UPDATE usage_rows SET row_json = '{}' WHERE source_session_id = 'two'";
        collector.connect().execute_batch(damage).unwrap();
        let (second, _progress) = run_of(SOURCE);
        let report = collector
            .store(batches(["one", "one"]), &["two"], &second)
            .await
            .unwrap();
        assert_eq!(codes(&report), ["claude.settings", NOT_RETIRED, "malformedHistoryLine"]);
        assert_eq!(collector.active(), ["one", "two"]);
    }

    /// No report shows them, so nothing is published for them.
    #[tokio::test]
    async fn launches_are_stored_and_make_no_report() {
        let collector = Collector::new().await;
        let (first, _progress) = run_of(SOURCE);
        collector.store(batches(["one", "one"]), &[], &first).await.unwrap();
        let mut launches = launches(MAX_SESSIONS + 1);
        launches.push(LaunchEvidence::new("no\nid", true));
        let (second, _progress) = run_of(SOURCE);
        let report = collector
            .store_all(batches(["one", "one"]), &[], launches, &second)
            .await
            .unwrap();
        assert_eq!(
            (report.has_changed, codes(&report)),
            (false, vec!["claude.settings", LAUNCHES_REFUSED, "malformedHistoryLine"])
        );
        assert_eq!(collector.launch_count(), MAX_SESSIONS + 1);
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_between_the_launches_leaves_the_others_to_the_next_one() {
        let collector = Collector::new().await;
        let (before, _progress) = run_of(SOURCE);
        collector.store(batches(["one", "two"]), &[], &before).await.unwrap();
        let count = 5 * MAX_SESSIONS;
        let (stopped, mut progress) = run_of(SOURCE);
        let mut storing = Box::pin(collector.store_all(batches(["one", "one"]), &["two"], launches(count), &stopped));
        // The last thing that is told before them.
        let is_retirement = |progress: &Progress| progress.message.is_some();
        let turn = collector
            .machine
            .until_it_tells(is_retirement, &mut storing, &mut progress)
            .await;
        stopped.cancellation.cancel();
        turn.end().await;
        assert_eq!(storing.await, Err(RunFailure::Stopped));
        // The first part was asked for when the run was stopped.
        assert_eq!(collector.launch_count(), MAX_SESSIONS);
        let (next, _progress) = run_of(SOURCE);
        let report = collector
            .store_all(batches(["one", "one"]), &[], launches(count), &next)
            .await
            .unwrap();
        // The retirement of the one that was stopped is published by this one.
        assert!(report.has_changed);
        assert_eq!(collector.launch_count(), count);
    }

    /// The machines are shown with when they were last seen. That says nothing new of a Session.
    #[tokio::test]
    async fn a_row_that_is_seen_in_another_hour_is_published() {
        let mut collector = Collector::new().await;
        for (now, has_changed, has_stored) in [
            ("10:00", true, true),
            ("10:59", false, false),
            ("11:00", true, false),
            ("11:01", false, false),
        ] {
            collector.machine.host = collector.machine.at(&format!("2026-07-15T{now}:00Z"));
            let (run, _progress) = run_of(SOURCE);
            let report = collector.store(batches(["one", "one"]), &[], &run).await.unwrap();
            assert_eq!(
                (report.has_changed, report.has_stored),
                (has_changed, has_stored),
                "{now}"
            );
        }
    }

    #[tokio::test]
    async fn a_run_that_is_stopped_stores_every_row_or_none_and_retires_nothing() {
        // The engine is told to stop while a batch is stored, or after the last one.
        for (stopped_at, stored) in [(1, vec!["three"]), (2, vec!["three"]), (3, vec!["one", "three", "two"])] {
            let collector = Collector::new().await;
            let (before, _progress) = run_of(SOURCE);
            let report = collector
                .store(batches(["three", "three"]), &[], &before)
                .await
                .unwrap();
            assert!(report.has_changed);
            let (stopped, _progress) = run_of(SOURCE);
            let cancellation = stopped.cancellation.clone();
            let mut rows = batches(["one", "two"]);
            let mut asked = 0;
            let stopping = std::iter::from_fn(move || {
                asked += 1;
                if asked == stopped_at {
                    cancellation.cancel();
                }
                rows.next()
            });
            let result = collector.store(stopping, &["three"], &stopped).await;
            assert_eq!(result, Err(RunFailure::Stopped));
            assert_eq!(collector.active(), stored);

            // What it stored is published by the next one, which finds the same rows.
            for has_changed in [stored.len() > 1, false] {
                let (next, _progress) = run_of(SOURCE);
                let report = collector.store(batches(["three", "three"]), &[], &next).await.unwrap();
                assert_eq!(report.has_changed, has_changed);
            }
        }
    }

    /// The engine is told to stop after one write of the run, while the next one waits for its turn.
    #[tokio::test]
    async fn a_run_that_is_stopped_between_two_writes_leaves_the_next_one() {
        // After the rows, before the retirement. And after that one, before the Skills.
        for (turns, active) in [(1, vec!["one", "three", "two"]), (2, vec!["one", "two"])] {
            let mut collector = Collector::new().await;
            let (before, _progress) = run_of(SOURCE);
            let report = collector.store(batches(["three", "three"]), &[], &before).await;
            assert!(report.unwrap().has_changed);

            collector.skills = Some(evidence_of(&[used("one", "1", "alpha")]));
            let (stopped, _progress) = run_of(SOURCE);
            let (reach_the_end, at_the_end) = tokio::sync::oneshot::channel();
            let (go_on, may_go_on) = std::sync::mpsc::channel();
            let mut rows = batches(["one", "two"]);
            let mut reach_the_end = Some(reach_the_end);
            let waiting = std::iter::from_fn(move || {
                let batch = rows.next();
                if batch.is_none()
                    && let Some(reach) = reach_the_end.take()
                {
                    reach.send(()).unwrap();
                    may_go_on.recv().unwrap();
                }
                batch
            });
            let stopping = async {
                at_the_end.await.unwrap();
                let mut turn = collector.machine.turn().await;
                go_on.send(()).unwrap();
                turn.begin().await;
                for _ in 1..turns {
                    // Behind the write that waits now.
                    let next = collector.machine.turn().await;
                    turn.end().await;
                    turn = next;
                    turn.begin().await;
                }
                stopped.cancellation.cancel();
                turn.end().await;
            };
            let (result, ()) = tokio::join!(collector.store(waiting, &["three"], &stopped), stopping);
            assert_eq!(result, Err(RunFailure::Stopped));
            assert_eq!(collector.active(), active);
            assert_eq!((collector.skill_state_count(), collector.skills_used()), (0, vec![]));

            let (next, _progress) = run_of(SOURCE);
            collector
                .store(batches(["one", "two"]), &["three"], &next)
                .await
                .unwrap();
            let used = vec!["one alpha".to_owned()];
            assert_eq!((collector.skill_state_count(), collector.skills_used()), (1, used));
        }
    }

    fn used(session_id: &str, key: &str, skill: &str) -> SkillObservation {
        let sighting = Sighting {
            session_id,
            tier: Tier::Declared,
            key,
            skill,
            at: Instant::from_ms(0).unwrap(),
            project_path: None,
            resolved_path: None,
            has_arguments: None,
            has_succeeded: None,
        };
        sighting.observation().unwrap()
    }

    fn evidence_of(uses: &[SkillObservation]) -> SkillEvidence {
        let mut evidence = SkillEvidence::default();
        evidence.observations = uses.to_vec();
        evidence
    }

    /// A run that finds these uses, and which Skills it writes: none of them when it fails.
    type Step<'a> = (&'a str, &'a [&'a SkillObservation], Option<&'a [&'a str]>);

    /// What is stored of Skills is taken away before each run. So what is there after it was written by it.
    #[tokio::test]
    async fn a_run_writes_only_the_skills_that_it_did_not_write_before() {
        const REFUSE: &str = "CREATE TRIGGER refused BEFORE INSERT ON skill_observation_collection_state
                              BEGIN SELECT RAISE(ABORT, 'refused'); END";
        let mut collector = Collector::new().await;
        let (one, delta) = (&used("one", "1", "alpha"), &used("one", "1", "delta"));
        let (two, other) = (&used("two", "1", "beta"), &used("two", "2", "gamma"));
        // Each of them differs in one thing from the one before it.
        let changed = |known: &SkillObservation, change: fn(&mut SkillObservation)| {
            let mut changed = known.clone();
            change(&mut changed);
            changed
        };
        let ended = &changed(delta, |used| used.has_succeeded = Some(true));
        let dated = &changed(ended, |used| used.at = Instant::from_ms(1).unwrap());
        let placed = &changed(dated, |used| used.project_path = Some("/work".to_owned()));
        let found = &changed(placed, |used| used.resolved_path = Some("/work".to_owned()));
        let asked = &changed(found, |used| used.has_arguments = Some(true));
        let steps: [Step<'_>; 16] = [
            ("the first run", &[one, two], Some(&["one alpha", "two beta"])),
            ("nothing new", &[one, two], Some(&[])),
            (
                "a Session went on",
                &[one, two, other],
                Some(&["two beta", "two gamma"]),
            ),
            ("a run that fails", &[delta, two, other], None),
            ("the next one", &[delta, two, other], Some(&["one delta"])),
            ("a Session is not found", &[two, other], Some(&[])),
            ("it is back", &[delta, two, other], Some(&["one delta"])),
            ("its result", &[ended, two, other], Some(&["one delta"])),
            ("its date", &[dated, two, other], Some(&["one delta"])),
            ("its place", &[placed, two, other], Some(&["one delta"])),
            ("the place of the Skill", &[found, two, other], Some(&["one delta"])),
            ("its arguments", &[asked, two, other], Some(&["one delta"])),
            // The last one counts, and each run writes both.
            ("told in two ways", &[one, delta, two], Some(&["one delta", "two beta"])),
            ("and again", &[one, delta, two], Some(&["one delta"])),
            ("told twice in one way", &[delta, delta, two], Some(&["one delta"])),
            ("and that again", &[delta, delta, two], Some(&[])),
        ];
        for (name, uses, written) in steps {
            let uses: Vec<_> = uses.iter().copied().cloned().collect();
            let store = collector.connect();
            let forget = "DELETE FROM skill_observations; DELETE FROM skill_observation_collection_state;
                          DROP TRIGGER IF EXISTS refused";
            store.execute_batch(forget).unwrap();
            if written.is_none() {
                store.execute_batch(REFUSE).unwrap();
            }
            collector.skills = Some(evidence_of(&uses));
            let (run, _progress) = run_of(SOURCE);
            let result = collector.store(batches(["one", "two"]), &[], &run).await;
            assert_eq!(result.is_ok(), written.is_some(), "{name}: {result:?}");
            assert_eq!(collector.skills_used(), written.unwrap_or_default(), "{name}");
            // When the histories were looked at is written each time.
            assert_eq!(collector.skill_state_count(), usize::from(written.is_some()), "{name}");
        }
    }

    #[tokio::test]
    async fn a_store_that_refuses_a_batch_stores_nothing_and_fails_the_run() {
        let collector = Collector::new().await;
        let refuse = "CREATE TRIGGER refused BEFORE INSERT ON usage_rows WHEN NEW.source_session_id = 'two'
                      BEGIN SELECT RAISE(ABORT, 'refused'); END";
        collector.connect().execute_batch(refuse).unwrap();
        let (failing, _progress) = run_of(SOURCE);
        let result = collector.store(batches(["one", "two"]), &["one"], &failing).await;
        assert!(matches!(result, Err(RunFailure::Failed(_))), "{result:?}");
        assert_eq!(collector.active(), [""; 0]);
    }
}
