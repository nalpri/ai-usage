//! The schedule with sources that do what a test says, on a clock that the test moves.
#![allow(clippy::unwrap_used, reason = "helpers of the tests below")]

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use ai_usage_config::sections::source_policies::SourcePolicies;
use ai_usage_control::identity::InstanceId;
use ai_usage_control::source_control::{Availability, Lifecycle, ProgressPhase, PublicationState};
use ai_usage_platform::event_log::Cause;
use futures_util::future::BoxFuture;
use tokio::sync::Semaphore;

use super::*;
use crate::publication::demand::Publications;
use crate::publication::demand::tests::publication;
use crate::sources::RunReport;

const CADENCE: Duration = Duration::from_secs(300);
/// More than a run needs, and less than anything that is waited for.
pub(super) const MOMENT: Duration = Duration::from_millis(1);

type Behaviour = Box<dyn Fn(Run) -> BoxFuture<'static, RunResult> + Send + Sync>;

pub(super) struct Fake {
    pub(super) id: SourceId,
    lane: Lane,
    pub(super) is_there: AtomicBool,
    started: AtomicUsize,
    behaviour: Behaviour,
}

impl Fake {
    pub(super) fn new(
        id: SourceId,
        lane: Lane,
        behaviour: impl Fn(Run) -> BoxFuture<'static, RunResult> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            id,
            lane,
            is_there: AtomicBool::new(true),
            started: AtomicUsize::new(0),
            behaviour: Box::new(behaviour),
        })
    }

    pub(super) fn started(&self) -> usize {
        self.started.load(Ordering::SeqCst)
    }
}

impl Source for Fake {
    fn id(&self) -> SourceId {
        self.id
    }

    fn lane(&self) -> Lane {
        self.lane
    }

    fn detect(&self) -> Detection {
        Detection::of(self.is_there.load(Ordering::SeqCst))
    }

    fn run(self: Arc<Self>, run: Run) -> BoxFuture<'static, RunResult> {
        self.started.fetch_add(1, Ordering::SeqCst);
        (self.behaviour)(run)
    }
}

fn answering(result: impl Fn() -> RunResult + Send + Sync + 'static) -> Arc<Fake> {
    Fake::new(SourceId::ClaudeUsageLimits, Lane::Provider, move |_| {
        let result = result();
        Box::pin(async { result })
    })
}

/// A source whose runs end when the test lets them, one permit for each, or when they are cancelled.
fn held(id: SourceId, lane: Lane, permits: &Arc<Semaphore>) -> Arc<Fake> {
    let permits = Arc::clone(permits);
    Fake::new(id, lane, move |run| {
        let permits = Arc::clone(&permits);
        Box::pin(async move {
            tokio::select! {
                permit = permits.acquire() => {
                    permit.unwrap().forget();
                    Ok(RunReport::default())
                }
                () = run.cancellation.cancelled() => Err(RunFailure::Stopped),
            }
        })
    })
}

/// Publications that end as a test says.
pub(super) struct Reports {
    /// When each began.
    pub(super) began: Mutex<Vec<Instant>>,
    /// How the next ones end. After those they succeed.
    pub(super) results: Mutex<VecDeque<Result<(), PublicationFailure>>>,
    /// One permit for each.
    pub(super) permits: Semaphore,
}

impl Reports {
    pub(super) fn new(results: impl IntoIterator<Item = Result<(), PublicationFailure>>) -> Self {
        Self {
            began: Mutex::default(),
            results: Mutex::new(results.into_iter().collect()),
            permits: Semaphore::new(1_000),
        }
    }

    async fn publish(&self) -> Result<Publication, PublicationFailure> {
        self.began.lock().unwrap().push(Instant::now());
        self.permits.acquire().await.unwrap().forget();
        let result = self.results.lock().unwrap().pop_front();
        result.unwrap_or(Ok(())).map(|()| publication())
    }

    pub(super) fn count(&self) -> usize {
        self.began.lock().unwrap().len()
    }
}

/// How a schedule starts, when it is not as in the engine.
pub(super) struct Start {
    pub(super) collecting: Collecting,
    /// Every state takes so long to be told.
    pub(super) delay: Duration,
    pub(super) log: EventLog,
    pub(super) publications: Publications,
    pub(super) reports: Arc<Reports>,
}

impl Default for Start {
    fn default() -> Self {
        Self {
            collecting: Collecting::AtItsCadence,
            delay: Duration::ZERO,
            log: EventLog::none(),
            publications: Publications::after_a_start(),
            reports: Arc::new(Reports::new([])),
        }
    }
}

pub(super) struct Scheduled {
    pub(super) schedule: Schedule,
    pub(super) serving: JoinHandle<()>,
    pub(super) closing: CancellationToken,
    pub(super) stopping: CancellationToken,
    pub(super) told: Arc<Mutex<Vec<Snapshot>>>,
    slept: Arc<Mutex<Duration>>,
}

impl Scheduled {
    async fn new(sources: Vec<Arc<Fake>>) -> Self {
        Self::start(Start::default(), sources).await
    }

    async fn collecting(collecting: Collecting, sources: Vec<Arc<Fake>>) -> Self {
        let start = Start {
            collecting,
            ..Start::default()
        };
        Self::start(start, sources).await
    }

    pub(super) async fn start(start: Start, sources: Vec<Arc<Fake>>) -> Self {
        let Start {
            collecting,
            delay,
            log,
            publications,
            reports,
        } = start;
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let state = State::new(
            InstanceId::parse("engine-one").unwrap(),
            &SourcePolicies::default(),
            publications,
            clock.now(),
        );
        let told = Arc::new(Mutex::new(Vec::new()));
        let slept = Arc::new(Mutex::new(Duration::from_secs(60)));
        let (closing, stopping) = (CancellationToken::new(), CancellationToken::new());
        let (schedule, serving) = Schedule::start(Setup {
            clock,
            closing: closing.clone(),
            collecting,
            log,
            publish: Box::new(move |event| {
                let reports = Arc::clone(&reports);
                Box::pin(async move {
                    let published = reports.publish().await;
                    event.end(Outcome::Success, None);
                    published
                })
            }),
            slept: Box::new({
                let slept = Arc::clone(&slept);
                move || *slept.lock().unwrap()
            }),
            sources: sources.into_iter().map(|source| source as Arc<dyn Source>).collect(),
            state,
            stopping: stopping.clone(),
            tell: Box::new({
                let told = Arc::clone(&told);
                move |snapshot| {
                    std::thread::sleep(delay);
                    told.lock().unwrap().push(snapshot);
                }
            }),
        })
        .await;
        Self {
            schedule,
            serving,
            closing,
            stopping,
            told,
            slept,
        }
    }

    pub(super) fn publication(&self) -> PublicationState {
        self.told.lock().unwrap().last().unwrap().publication.clone()
    }

    pub(super) fn generations(&self) -> Vec<u64> {
        self.told.lock().unwrap().iter().map(|told| told.generation).collect()
    }

    pub(super) fn entry(&self, id: SourceId) -> SourceEntry {
        let told = self.told.lock().unwrap();
        entry_in(told.last().unwrap(), id).clone()
    }

    pub(super) async fn ask(&self, demand: Demand) -> Vec<Ended> {
        self.schedule.ask(demand).await.unwrap()
    }

    /// Asks for one source. Says why it was not read.
    async fn run(&self, id: SourceId) -> Option<Uncollected> {
        self.ask(Demand::Run(id)).await.pop().unwrap().uncollected
    }
}

fn entry_in(snapshot: &Snapshot, id: SourceId) -> &SourceEntry {
    snapshot.sources.iter().find(|entry| entry.id == id).unwrap()
}

pub(super) async fn pass(time: Duration) {
    tokio::time::sleep(time).await;
}

#[tokio::test(start_paused = true)]
async fn a_source_runs_when_it_is_detected_and_then_at_its_cadence() {
    let source = answering(|| Ok(RunReport::default()));
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    assert_eq!(source.started(), 1);
    let due = scheduled.entry(source.id).next_due_at.unwrap();
    assert_eq!(due.as_str(), "2026-07-15T10:05:00.000Z");
    pass(CADENCE - 2 * MOMENT).await;
    assert_eq!(source.started(), 1);
    pass(2 * MOMENT).await;
    assert_eq!(source.started(), 2);

    // Somebody who asks gets a reading at once, and the cadence begins again.
    let ended = scheduled.ask(Demand::Run(source.id)).await;
    assert!(ended.iter().all(|ended| ended.uncollected.is_none()));
    assert_eq!(source.started(), 3);
    pass(CADENCE - MOMENT).await;
    assert_eq!(source.started(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_provider_that_keeps_failing_is_asked_less_often_until_it_answers() {
    let is_failing = Arc::new(AtomicBool::new(true));
    let source = answering({
        let is_failing = Arc::clone(&is_failing);
        move || {
            Ok(RunReport {
                has_to_back_off: is_failing.load(Ordering::SeqCst),
                ..RunReport::default()
            })
        }
    });
    let _scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    let mut started = Vec::new();
    let mut note = async |cadences: u32| {
        for _ in 0..cadences {
            pass(CADENCE).await;
            started.push(source.started());
        }
    };
    pass(MOMENT).await;
    note(5).await;
    is_failing.store(false, Ordering::SeqCst);
    note(4).await;
    assert_eq!(started, [2, 2, 3, 3, 4, 4, 5, 6, 7]);
}

/// Runs of a source that say one after the other whether they left something, and then that they did not.
fn leaving(left: impl IntoIterator<Item = bool>) -> Arc<Fake> {
    let left: Mutex<VecDeque<bool>> = Mutex::new(left.into_iter().collect());
    Fake::new(SourceId::JiraIssues, Lane::Heavy, move |_| {
        let continues_soon = left.lock().unwrap().pop_front().unwrap_or_default();
        Box::pin(async move {
            Ok(RunReport {
                continues_soon,
                ..RunReport::default()
            })
        })
    })
}

#[tokio::test(start_paused = true)]
async fn a_run_that_left_something_is_followed_by_the_next_one_after_a_second() {
    const SECOND: Duration = Duration::from_secs(1);
    let source = leaving([true, true, false, true]);
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    let due = || scheduled.entry(source.id).next_due_at.unwrap();
    pass(MOMENT).await;
    for started in [1, 2] {
        assert_eq!(
            (source.started(), due().as_str()),
            (started, "2026-07-15T10:00:01.000Z")
        );
        pass(SECOND - 2 * MOMENT).await;
        assert_eq!(source.started(), started);
        pass(2 * MOMENT).await;
    }
    // Then it goes on at its cadence.
    let cadence = source.id.definition().cadence;
    assert_eq!((source.started(), due().as_str()), (3, "2026-07-15T10:02:00.000Z"));
    pass(cadence - 2 * MOMENT).await;
    assert_eq!(source.started(), 3);
    pass(2 * MOMENT).await;
    assert_eq!((source.started(), due().as_str()), (4, "2026-07-15T10:00:01.000Z"));
    pass(SECOND).await;
    assert_eq!((source.started(), due().as_str()), (5, "2026-07-15T10:02:00.000Z"));
}

/// One that ends is such an engine too.
#[tokio::test(start_paused = true)]
async fn an_engine_that_does_what_it_is_asked_for_leaves_what_a_run_left() {
    let source = leaving([true, true]);
    let scheduled = Scheduled::collecting(Collecting::OnDemand, vec![Arc::clone(&source)]).await;
    scheduled.run(source.id).await;
    assert_eq!(scheduled.entry(source.id).next_due_at, None);
    pass(CADENCE).await;
    assert_eq!(source.started(), 1);

    let source = leaving([true, true, true]);
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    scheduled.closing.cancel();
    pass(CADENCE).await;
    assert_eq!(source.started(), 1);
    scheduled.run(source.id).await;
    pass(CADENCE).await;
    assert_eq!(source.started(), 2);
}

/// It does not wait for its cadence then. One that runs is not queued for a second time.
#[tokio::test(start_paused = true)]
async fn a_source_that_another_one_found_something_for_runs_at_once() {
    for collecting in [Collecting::AtItsCadence, Collecting::OnDemand] {
        let permits = Arc::new(Semaphore::new(0));
        let woken = held(SourceId::CheckoutsStatus, Lane::Provider, &permits);
        let finder = Fake::new(SourceId::ClaudeDesktopSessions, Lane::Heavy, |_| {
            let report = RunReport {
                wakes: vec![SourceId::CheckoutsStatus],
                ..RunReport::default()
            };
            Box::pin(async { Ok(report) })
        });
        let scheduled = Scheduled::collecting(collecting, vec![Arc::clone(&finder), Arc::clone(&woken)]).await;
        if collecting == Collecting::OnDemand {
            // Now it is known that it has an input.
            permits.add_permits(1);
            scheduled.run(woken.id).await;
        }
        let mut started = Vec::new();
        for ends in [0, 1] {
            permits.add_permits(ends);
            pass(MOMENT).await;
            scheduled.run(finder.id).await;
            pass(MOMENT).await;
            started.push(woken.started());
        }
        // An engine that ends does what it is asked for, and nothing else.
        permits.add_permits(1);
        scheduled.closing.cancel();
        pass(MOMENT).await;
        scheduled.run(finder.id).await;
        pass(MOMENT).await;
        started.push(woken.started());
        let expected = if collecting == Collecting::AtItsCadence {
            [1, 2, 2]
        } else {
            [1; 3]
        };
        assert_eq!(started, expected, "{collecting:?}");
    }
}

/// Only a provider is spared: what is on this machine can be asked at its cadence.
#[tokio::test(start_paused = true)]
async fn a_failed_run_puts_off_the_next_one_of_a_quota_alone() {
    for (id, runs) in [(SourceId::ClaudeUsageLimits, 3), (SourceId::ExecutorsCapabilities, 5)] {
        let source = Fake::new(id, Lane::Provider, |_| {
            Box::pin(async { Err(RunFailure::Failed(events::panicked())) })
        });
        let _scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
        pass(MOMENT).await;
        for _ in 0..4 {
            pass(id.definition().cadence).await;
        }
        assert_eq!(source.started(), runs, "{id}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_that_fails_is_told_to_whoever_asked() {
    for (result, uncollected) in [
        (Err(RunFailure::Failed(events::panicked())), Some(Uncollected::Failed)),
        (
            Err(RunFailure::Misconfigured(Cause::new("LocalHistoryError"))),
            Some(Uncollected::Failed),
        ),
        (Err(RunFailure::TimedOut), Some(Uncollected::TimedOut)),
        (Err(RunFailure::INPUT_GONE), None),
        (Ok(RunReport::default()), None),
    ] {
        let source = answering(move || result.clone());
        let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
        let ended = scheduled.ask(Demand::Run(source.id)).await;
        let ended: Vec<_> = ended.iter().map(|ended| ended.uncollected).collect();
        assert_eq!(ended, [uncollected]);
    }
}

#[tokio::test(start_paused = true)]
async fn demands_for_a_source_that_has_a_job_join_it() {
    let permits = Arc::new(Semaphore::new(0));
    let source = held(SourceId::ClaudeUsageLimits, Lane::Provider, &permits);
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    assert_eq!(scheduled.entry(source.id).lifecycle, Lifecycle::Running);

    let given_up = tokio::time::timeout(MOMENT, scheduled.ask(Demand::Run(source.id))).await;
    assert!(given_up.is_err());
    let (first, all, _) = tokio::join!(
        scheduled.ask(Demand::Run(source.id)),
        scheduled.ask(Demand::RunAllEnabled),
        async {
            pass(MOMENT).await;
            permits.add_permits(1);
        }
    );
    // The one that gave up did not take the run from the others.
    assert_eq!((first.len(), all.len()), (1, 1));
    assert_eq!(source.started(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_long_scan_does_not_hold_a_provider_up() {
    let permits = Arc::new(Semaphore::new(0));
    let scan = held(SourceId::ClaudeSessions, Lane::Heavy, &permits);
    let other_scan = held(SourceId::CodexSessions, Lane::Heavy, &permits);
    let quota = answering(|| Ok(RunReport::default()));
    let scheduled = Scheduled::new(vec![Arc::clone(&scan), Arc::clone(&other_scan), Arc::clone(&quota)]).await;
    pass(CADENCE + MOMENT).await;
    assert_eq!((scan.started(), other_scan.started(), quota.started()), (1, 0, 2));
    assert_eq!(scheduled.entry(other_scan.id).lifecycle, Lifecycle::Queued);
    permits.add_permits(1);
    pass(MOMENT).await;
    assert_eq!((scan.started(), other_scan.started()), (1, 1));
}

/// What is taken in during a turn is in every run that is asked for afterwards, and is not published half.
#[tokio::test(start_paused = true)]
async fn no_history_is_read_and_nothing_is_published_during_a_turn() {
    let permits = Arc::new(Semaphore::new(0));
    let scan = held(SourceId::CursorSessions, Lane::Heavy, &permits);
    let quota = answering(|| Ok(RunReport::default()));
    let reports = Arc::new(Reports::new([]));
    let start = Start {
        reports: Arc::clone(&reports),
        ..Start::default()
    };
    let scheduled = Scheduled::start(start, vec![Arc::clone(&scan), Arc::clone(&quota)]).await;
    pass(MOMENT).await;
    let published = reports.count();
    // Whoever gives up is not waited for.
    let given_up = tokio::time::timeout(MOMENT, scheduled.schedule.turn()).await;
    assert!(given_up.is_err());
    let mut waiting = std::pin::pin!(scheduled.schedule.turn());
    assert!(tokio::time::timeout(MOMENT, &mut waiting).await.is_err());
    permits.add_permits(1);
    let turn = waiting.await.unwrap();
    assert_eq!(scan.started(), 1);

    let meanwhile = async {
        pass(CADENCE + MOMENT).await;
        assert_eq!((scan.started(), quota.started(), reports.count()), (1, 2, published));
        drop(turn);
        pass(MOMENT).await;
        assert_eq!((scan.started(), reports.count()), (2, published));
        permits.add_permits(1);
    };
    let (ended, asked, ()) = tokio::join!(
        scheduled.run(scan.id),
        scheduled.schedule.ask(Demand::Publish),
        meanwhile
    );
    assert_eq!((ended, asked.is_ok()), (None, true));
    assert_eq!((scan.started(), reports.count()), (2, published + 1));

    let turn = scheduled.schedule.turn().await.unwrap();
    scheduled.stopping.cancel();
    pass(MOMENT).await;
    assert!(!scheduled.serving.is_finished());
    drop(turn);
    scheduled.serving.await.unwrap();
    assert!(matches!(scheduled.schedule.turn().await, Err(Unanswered::Stopped)));
}

#[tokio::test(start_paused = true)]
async fn a_source_that_must_not_run_answers_at_once() {
    let source = answering(|| Ok(RunReport::default()));
    source.is_there.store(false, Ordering::SeqCst);
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    for id in [source.id, SourceId::ClaudeSessions] {
        assert_eq!(scheduled.run(id).await, Some(Uncollected::NotDetected), "{id}");
    }
    assert!(scheduled.ask(Demand::RunAllEnabled).await.is_empty());
    assert_eq!(source.started(), 0);

    // It is looked for again when somebody asks for that.
    source.is_there.store(true, Ordering::SeqCst);
    assert_eq!(scheduled.ask(Demand::DetectAll).await.len(), 1);
    assert_eq!(source.started(), 1);

    scheduled.ask(Demand::SetEnabled(source.id, false)).await;
    assert_eq!(scheduled.run(source.id).await, Some(Uncollected::Disabled));
    pass(3 * CADENCE).await;
    assert_eq!(source.started(), 1);
    assert_eq!(scheduled.ask(Demand::SetEnabled(source.id, true)).await.len(), 1);
    assert_eq!(source.started(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_run_that_takes_too_long_is_cancelled_and_one_that_panics_has_failed() {
    let was_cancelled = Arc::new(AtomicBool::new(false));
    let endless = Fake::new(SourceId::ClaudeUsageLimits, Lane::Provider, {
        let was_cancelled = Arc::clone(&was_cancelled);
        move |run| {
            let was_cancelled = Arc::clone(&was_cancelled);
            Box::pin(async move {
                run.cancellation.cancelled().await;
                was_cancelled.store(true, Ordering::SeqCst);
                // It does not end even now.
                std::future::pending().await
            })
        }
    });
    let scheduled = Scheduled::new(vec![Arc::clone(&endless)]).await;
    let ended = scheduled.ask(Demand::Run(endless.id)).await.pop().unwrap();
    assert_eq!(ended.entry.last_outcome, LastOutcome::TimedOut);
    assert!(was_cancelled.load(Ordering::SeqCst));

    let broken = answering(|| panic!("broken"));
    let scheduled = Scheduled::new(vec![Arc::clone(&broken)]).await;
    pass(MOMENT).await;
    assert_eq!(scheduled.entry(broken.id).last_outcome, LastOutcome::Failed);
    assert!(scheduled.entry(broken.id).next_due_at.is_some());
}

#[tokio::test(start_paused = true)]
async fn a_schedule_that_stops_ends_its_runs_and_starts_none() {
    let permits = Arc::new(Semaphore::new(0));
    let running = held(SourceId::ClaudeUsageLimits, Lane::Provider, &permits);
    let queued = held(SourceId::OpencodeUsageLimits, Lane::Provider, &permits);
    let scheduled = Scheduled::new(vec![Arc::clone(&running), Arc::clone(&queued)]).await;
    pass(MOMENT).await;
    let (asked, ()) = tokio::join!(scheduled.schedule.ask(Demand::RunAllEnabled), async {
        pass(MOMENT).await;
        scheduled.stopping.cancel();
    });
    assert!(asked.is_err());
    let told = Arc::clone(&scheduled.told);
    scheduled.serving.await.unwrap();
    assert_eq!((running.started(), queued.started()), (1, 0));
    let last = told.lock().unwrap().pop().unwrap();
    assert_eq!((last.queue_depth, last.running_count), (0, 0));
    assert_eq!(entry_in(&last, running.id).last_outcome, LastOutcome::Skipped);
    assert_eq!(entry_in(&last, running.id).next_due_at, None);
    assert!(scheduled.schedule.ask(Demand::RunAllEnabled).await.is_err());
}

/// A command that ran when the engine was told to end still needs its sources and its report.
#[tokio::test(start_paused = true)]
async fn a_schedule_that_closes_only_does_what_it_is_asked_for() {
    let permits = Arc::new(Semaphore::new(1));
    let resting = held(SourceId::ClaudeUsageLimits, Lane::Provider, &permits);
    let running = held(SourceId::ClaudeSessions, Lane::Heavy, &permits);
    let scheduled = Scheduled::new(vec![Arc::clone(&resting), Arc::clone(&running)]).await;
    pass(MOMENT).await;
    assert!(scheduled.entry(resting.id).next_due_at.is_some());
    scheduled.closing.cancel();
    permits.add_permits(9);
    pass(3 * CADENCE).await;
    assert_eq!((resting.started(), running.started()), (1, 1));
    let ended = scheduled.entry(running.id);
    assert_eq!((ended.last_outcome, ended.next_due_at), (LastOutcome::Success, None));

    assert_eq!(scheduled.run(resting.id).await, None);
    assert!(scheduled.ask(Demand::Publish).await.is_empty());
    assert_eq!(resting.started(), 2);
}

/// The report of a command is behind them in the queue, and the engine does not wait for ever.
#[tokio::test(start_paused = true)]
async fn what_the_engine_queued_by_itself_does_not_run_once_it_ends() {
    for is_joined in [false, true] {
        let permits = Arc::new(Semaphore::new(0));
        let running = held(SourceId::ClaudeSessions, Lane::Heavy, &permits);
        let queued = held(SourceId::CodexSessions, Lane::Heavy, &permits);
        let scheduled = Scheduled::new(vec![Arc::clone(&running), Arc::clone(&queued)]).await;
        pass(MOMENT).await;
        assert_eq!((running.started(), queued.started()), (1, 0));
        let ending = async {
            pass(MOMENT).await;
            scheduled.closing.cancel();
            permits.add_permits(2);
        };
        if is_joined {
            let enabling = scheduled.ask(Demand::SetEnabled(queued.id, true));
            let (ended, ()) = tokio::join!(enabling, ending);
            assert_eq!(ended.first().unwrap().uncollected, None);
        } else {
            // The command that asked for this run was stopped.
            drop(scheduled.schedule.demand(Demand::Run(queued.id)).await);
            let (published, ()) = tokio::join!(scheduled.ask(Demand::Publish), ending);
            assert!(published.is_empty());
        }
        let entry = scheduled.entry(queued.id);
        if is_joined {
            assert_eq!((queued.started(), entry.last_outcome), (1, LastOutcome::Success));
        } else {
            assert_eq!((queued.started(), entry.last_outcome), (0, LastOutcome::NotRun));
            assert_eq!((entry.lifecycle, entry.next_due_at), (Lifecycle::Scheduled, None));
        }
        let told = scheduled.told.lock().unwrap();
        assert_eq!(told.last().unwrap().queue_depth, 0);
    }
}

/// Whoever gave up, or was stopped by the end itself, leaves its runs in the queue.
#[tokio::test(start_paused = true)]
async fn what_a_command_queued_that_is_gone_does_not_run_once_the_engine_ends() {
    let permits = Arc::new(Semaphore::new(2));
    let running = held(SourceId::ClaudeSessions, Lane::Heavy, &permits);
    let queued = held(SourceId::CodexSessions, Lane::Heavy, &permits);
    let scheduled = Scheduled::new(vec![Arc::clone(&running), Arc::clone(&queued)]).await;
    pass(MOMENT).await;
    assert_eq!((running.started(), queued.started()), (1, 1));
    let of_all = scheduled.schedule.demand(Demand::RunAllEnabled).await.unwrap();
    pass(MOMENT).await;
    assert_eq!((running.started(), queued.started()), (2, 1));
    let ending = async {
        pass(MOMENT).await;
        drop(of_all);
        scheduled.closing.cancel();
        permits.add_permits(2);
    };
    let (published, ()) = tokio::join!(scheduled.ask(Demand::Publish), ending);
    assert!(published.is_empty());
    assert_eq!((running.started(), queued.started()), (2, 1));
    assert_eq!(scheduled.entry(queued.id).last_outcome, LastOutcome::Success);
    assert_eq!(scheduled.told.lock().unwrap().last().unwrap().queue_depth, 0);
}

#[tokio::test(start_paused = true)]
async fn a_run_that_does_not_end_does_not_hold_the_stop_up() {
    let endless = Fake::new(SourceId::ClaudeUsageLimits, Lane::Provider, |_| {
        Box::pin(std::future::pending())
    });
    let scheduled = Scheduled::new(vec![endless]).await;
    pass(MOMENT).await;
    scheduled.stopping.cancel();
    tokio::time::timeout(2 * ENDING, scheduled.serving)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_source_that_is_disabled_while_it_runs_is_not_run_again() {
    let permits = Arc::new(Semaphore::new(0));
    let source = held(SourceId::ClaudeUsageLimits, Lane::Provider, &permits);
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    assert!(scheduled.ask(Demand::SetEnabled(source.id, false)).await.is_empty());
    assert_eq!(scheduled.entry(source.id).lifecycle, Lifecycle::Pausing);
    assert_eq!(scheduled.run(source.id).await, Some(Uncollected::Disabled));

    // Enabling it waits for the run that is still there, and enabling it twice asks for nothing.
    let (enabled, ()) = tokio::join!(scheduled.ask(Demand::SetEnabled(source.id, true)), async {
        pass(MOMENT).await;
        permits.add_permits(1);
    });
    assert_eq!(enabled.len(), 1);
    assert!(scheduled.ask(Demand::SetEnabled(source.id, true)).await.is_empty());
    assert_eq!(source.started(), 1);
}

#[tokio::test(start_paused = true)]
async fn every_state_is_told_once_and_in_order() {
    let source = Fake::new(SourceId::ClaudeUsageLimits, Lane::Provider, |run| {
        Box::pin(async move {
            run.progress.tell(Progress {
                completed: None,
                message: None,
                phase: ProgressPhase::Reading,
                total: None,
            });
            pass(MOMENT).await;
            Ok(RunReport::default())
        })
    });
    let scheduled = Scheduled::new(vec![source]).await;
    pass(2 * CADENCE).await;
    let told = scheduled.told.lock().unwrap();
    assert!(told.is_sorted_by(|earlier, later| earlier.generation < later.generation));
    assert!(told.iter().any(|snapshot| {
        let entry = entry_in(snapshot, SourceId::ClaudeUsageLimits);
        entry.progress.is_some() && entry.lifecycle == Lifecycle::Running
    }));
}

#[tokio::test(start_paused = true)]
async fn a_source_that_was_due_while_the_machine_slept_is_read_once_soon_after() {
    let source = answering(|| Ok(RunReport::default()));
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    *scheduled.slept.lock().unwrap() += 20 * CADENCE;
    pass(LOOK).await;
    assert_eq!(source.started(), 2);
    pass(CADENCE - LOOK).await;
    assert_eq!(source.started(), 2);

    // A sleep that ends before the source is due brings it nearer by as much as the clock on the wall went on.
    let source = answering(|| Ok(RunReport::default()));
    let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
    pass(MOMENT).await;
    *scheduled.slept.lock().unwrap() += CADENCE / 2;
    pass(CADENCE / 2 - LOOK).await;
    assert_eq!(source.started(), 1);
    pass(LOOK + MOMENT).await;
    assert_eq!(source.started(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_reading_during_which_the_machine_slept_is_not_made_again_at_once() {
    for slept in [100 * CADENCE, CADENCE - LOOK] {
        let permits = Arc::new(Semaphore::new(0));
        let source = held(SourceId::ClaudeUsageLimits, Lane::Provider, &permits);
        let scheduled = Scheduled::new(vec![Arc::clone(&source)]).await;
        pass(MOMENT).await;
        assert_eq!(source.started(), 1);
        // The end of the run is the first thing that the engine hears of after it woke.
        *scheduled.slept.lock().unwrap() += slept;
        permits.add_permits(2);
        pass(CADENCE - MOMENT).await;
        assert_eq!(source.started(), 1, "{slept:?}");
        pass(2 * MOMENT).await;
        assert_eq!(source.started(), 2, "{slept:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_engine_for_one_command_reads_what_it_is_asked_for_and_nothing_else() {
    let quota = answering(|| Ok(RunReport::default()));
    let permits = Arc::new(Semaphore::new(9));
    let sessions = held(SourceId::ClaudeSessions, Lane::Heavy, &permits);
    let scheduled = Scheduled::collecting(Collecting::OnDemand, vec![Arc::clone(&quota), Arc::clone(&sessions)]).await;
    pass(2 * CADENCE).await;
    assert_eq!((quota.started(), sessions.started()), (0, 0));

    let ended = scheduled.ask(Demand::Run(quota.id)).await.pop().unwrap();
    assert_eq!((ended.uncollected, ended.entry.next_due_at), (None, None));
    pass(2 * CADENCE).await;
    // It was found, queued, begun and ended, and each of these is told.
    assert_eq!(scheduled.generations(), [0, 1, 2, 3, 4]);
    assert_eq!((quota.started(), sessions.started()), (1, 0));

    // Each demand looks for the input again.
    quota.is_there.store(false, Ordering::SeqCst);
    assert_eq!(scheduled.run(quota.id).await, Some(Uncollected::NotAdmitted));
    assert_eq!(scheduled.ask(Demand::RunAllEnabled).await.len(), 1);
    assert_eq!((quota.started(), sessions.started()), (1, 1));

    scheduled.ask(Demand::SetEnabled(quota.id, false)).await;
    quota.is_there.store(true, Ordering::SeqCst);
    assert_eq!(scheduled.ask(Demand::SetEnabled(quota.id, true)).await.len(), 1);
    assert!(scheduled.ask(Demand::SetEnabled(quota.id, true)).await.is_empty());
    assert_eq!(quota.started(), 2);

    // Both are found and queued by one demand.
    assert_eq!(scheduled.ask(Demand::DetectAll).await.len(), 2);
    assert_eq!((quota.started(), sessions.started()), (3, 2));
    // None was told together with the next one.
    let last = scheduled.generations().last().copied().unwrap();
    assert_eq!(scheduled.generations(), (0..=last).collect::<Vec<_>>());
}

/// A command that ended is answered with the status, which has to know what the command did.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn whoever_is_answered_finds_it_in_the_status() {
    let quota = answering(|| Ok(RunReport::default()));
    quota.is_there.store(false, Ordering::SeqCst);
    let start = Start {
        collecting: Collecting::OnDemand,
        delay: Duration::from_millis(50),
        ..Start::default()
    };
    let scheduled = Scheduled::start(start, vec![Arc::clone(&quota)]).await;

    assert_eq!(scheduled.run(quota.id).await, Some(Uncollected::NotAdmitted));
    assert_eq!(scheduled.entry(quota.id).availability, Availability::NotDetected);
    quota.is_there.store(true, Ordering::SeqCst);
    assert_eq!(scheduled.run(quota.id).await, None);
    assert_eq!(scheduled.entry(quota.id).last_outcome, LastOutcome::Success);
    scheduled.ask(Demand::SetEnabled(quota.id, false)).await;
    assert_eq!(scheduled.entry(quota.id).policy, Policy::Disabled);
}

#[test]
fn whoever_gave_up_is_not_remembered() {
    let mut waiting = Vec::new();
    let stays = join(&mut waiting);
    for _ in 0..1000 {
        drop(join(&mut waiting));
    }
    assert_eq!(waiting.len(), 2);
    drop(stays);
}
