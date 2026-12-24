//! When each source runs: once it is detected, at its cadence, and when somebody asks.
//!
//! One task holds the [state](state) and all that follows from it, so nothing about it needs a lock. The cadence is kept
//! on the monotonic clock: a wall clock that is set back or forward moves no run, only the date that is told.
//!
//! That clock stands still while the machine sleeps. So what is due is looked at again after a sleep: a source whose time
//! came meanwhile is read once, soon after the machine woke, and what it would have been told in between stays unknown.
//!
//! A demand for a source that has a job joins it. Whoever asked can stop waiting, and the run goes on for the others.

pub(crate) mod state;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{LONGEST_SOURCE_RUN, LastOutcome, Policy, Progress, Snapshot, SourceEntry};
use ai_usage_platform::clock::Clock;
use futures_util::FutureExt as _;
use jiff::{SignedDuration, Timestamp};
use tokio::sync::{mpsc, oneshot};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::report::{self, Miss};
use crate::sources::{Detection, Lane, ProgressReport, Run, RunFailure, RunResult, Source};
use state::{Job, Start, State};

/// How long a run may take to end once it was stopped. Then it is dropped, which kills what it started.
const ENDING: Duration = Duration::from_secs(10);
const DEMANDS: usize = 16;
const PROGRESS: usize = 32;
/// A provider that keeps failing is asked at every second cadence. That is as slow as it gets: one that answers again is
/// then never without a reading for three cadences.
pub(crate) const LONGEST_BACK_OFF: u32 = 2;

/// How often it is looked whether the machine slept. A provider is best not asked right when it wakes: the network needs
/// longer.
const LOOK: Duration = Duration::from_secs(30);
/// A shorter sleep moves nothing.
const SHORTEST_SLEEP: Duration = Duration::from_secs(1);

/// When sources run without being asked.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Collecting {
    /// Once they are detected, and then at their cadence.
    AtItsCadence,
    /// Never. A source is detected when somebody asks for it.
    OnDemand,
}

/// What a client may ask of the sources.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Demand {
    Run(SourceId),
    RunAllEnabled,
    /// Looks for the input of every source again, and runs those that have one.
    DetectAll,
    SetEnabled(SourceId, bool),
}

/// How what was asked for ended.
#[derive(Debug)]
pub(crate) struct Ended {
    /// The source afterwards.
    pub(crate) entry: SourceEntry,
    /// `false` when the source is not collected here, disabled, not detected, or was disabled before its turn.
    pub(crate) has_run: bool,
}

impl Ended {
    pub(crate) fn has_failed(&self) -> bool {
        self.has_run && matches!(self.entry.last_outcome, LastOutcome::Failed | LastOutcome::TimedOut)
    }
}

#[derive(Clone, Copy, Debug, thiserror::Error)]
#[error("the usage engine is stopping")]
pub(crate) struct Stopped;

type Waiting = oneshot::Receiver<Ended>;

struct Request {
    demand: Demand,
    answer: oneshot::Sender<Vec<Waiting>>,
}

/// What a schedule starts with.
pub(crate) struct Setup {
    pub(crate) clock: Clock,
    pub(crate) collecting: Collecting,
    /// How long the machine slept until now, since any moment before.
    pub(crate) slept: Box<dyn Fn() -> Duration + Send>,
    pub(crate) sources: Vec<Arc<dyn Source>>,
    pub(crate) state: State,
    /// Ends the schedule, and every run with it.
    pub(crate) stopping: CancellationToken,
    /// Is given every state, in order.
    pub(crate) tell: Box<dyn Fn(Snapshot) + Send>,
}

#[derive(Clone)]
pub(crate) struct Schedule(mpsc::Sender<Request>);

impl Schedule {
    /// Looks for the input of every source and queues those that have one, unless they wait for a demand. The task ends
    /// after `stopping`, once nothing runs any more.
    pub(crate) async fn start(setup: Setup) -> (Self, JoinHandle<()>) {
        let (progress, progress_told) = mpsc::channel(PROGRESS);
        let mut scheduler = Scheduler {
            clock: setup.clock,
            collecting: setup.collecting,
            failures: BTreeMap::new(),
            first: BTreeSet::new(),
            lanes: Lane::ALL.map(|_| LaneState::default()),
            progress,
            runs: JoinSet::new(),
            slept_before: (setup.slept)(),
            slept: setup.slept,
            sources: setup.sources,
            state: setup.state,
            stopping: setup.stopping,
            tell: setup.tell,
            timers: BTreeMap::new(),
            told_generation: None,
            waiting: BTreeMap::new(),
        };
        if setup.collecting == Collecting::AtItsCadence {
            scheduler.detect_all().await;
            scheduler.first = scheduler.ids().filter(|id| scheduler.state.is_busy(*id)).collect();
        }
        scheduler.tell();
        let (requests, received) = mpsc::channel(DEMANDS);
        (Self(requests), tokio::spawn(scheduler.serve(received, progress_told)))
    }

    /// Waits until everything asked for has ended.
    pub(crate) async fn ask(&self, demand: Demand) -> Result<Vec<Ended>, Stopped> {
        let (answer, answered) = oneshot::channel();
        self.0.send(Request { demand, answer }).await.map_err(|_| Stopped)?;
        let mut ended = Vec::new();
        for waiting in answered.await.map_err(|_| Stopped)? {
            ended.push(waiting.await.map_err(|_| Stopped)?);
        }
        Ok(ended)
    }
}

/// Waits with the others. Whoever gave up meanwhile is forgotten.
fn join(waiting: &mut Vec<oneshot::Sender<Ended>>) -> Waiting {
    waiting.retain(|waiter| !waiter.is_closed());
    let (waiter, joined) = oneshot::channel();
    waiting.push(waiter);
    joined
}

#[derive(Default)]
struct LaneState {
    is_running: bool,
    queue: VecDeque<Queued>,
}

struct Queued {
    job: Job,
    at: Instant,
    /// Only of a job whose cadence came.
    due: Option<Due>,
}

/// When a source is to be read again.
#[derive(Clone, Copy)]
struct Due {
    at: Instant,
    /// How long the machine slept after that.
    asleep: Duration,
}

impl Due {
    /// The clock stood still for so long.
    fn advance(&mut self, slept: Duration) {
        self.at = self.at.checked_sub(slept).unwrap_or_else(Instant::now);
        self.asleep += slept.min(self.at.elapsed());
    }

    /// Why nothing was read for a cadence or longer after it was due, and for how many. What was not read is unknown.
    fn miss(self, cadence: Duration, queued_for: Duration) -> Option<(Miss, u64)> {
        let late = self.at.elapsed();
        let missed = late.as_secs() / cadence.as_secs().max(1);
        // A nap does not explain a morning.
        let miss = if self.asleep >= late / 2 {
            Miss::MachineAsleep
        } else if queued_for >= cadence {
            Miss::LaneBusy
        } else {
            Miss::EngineHeldUp
        };
        (missed > 0).then_some((miss, missed))
    }
}

struct EndedRun {
    lane: Lane,
    result: RunResult,
    source: SourceId,
}

struct Scheduler {
    clock: Clock,
    collecting: Collecting,
    /// How many times in a row each source got no answer.
    failures: BTreeMap<SourceId, u32>,
    /// Those that were queued by the start and did not run yet.
    first: BTreeSet<SourceId>,
    lanes: [LaneState; Lane::ALL.len()],
    progress: mpsc::Sender<(SourceId, Progress)>,
    runs: JoinSet<EndedRun>,
    slept: Box<dyn Fn() -> Duration + Send>,
    /// What `slept` said last.
    slept_before: Duration,
    sources: Vec<Arc<dyn Source>>,
    state: State,
    stopping: CancellationToken,
    tell: Box<dyn Fn(Snapshot) + Send>,
    /// When each source that waits for its cadence is due.
    timers: BTreeMap<SourceId, Due>,
    told_generation: Option<u64>,
    waiting: BTreeMap<SourceId, Vec<oneshot::Sender<Ended>>>,
}

impl Scheduler {
    async fn serve(
        mut self,
        mut requests: mpsc::Receiver<Request>,
        mut progress: mpsc::Receiver<(SourceId, Progress)>,
    ) {
        loop {
            self.note_sleep();
            self.start_runs();
            self.tell();
            let next_due = self.timers.values().map(|due| due.at).min();
            let next_look = next_due.map(|due| due.min(Instant::now() + LOOK));
            tokio::select! {
                biased;
                () = self.stopping.cancelled() => break,
                () = tokio::time::sleep_until(next_look.unwrap_or_else(Instant::now)), if next_look.is_some() => {
                    self.admit_due();
                }
                // Before the end of the run, or the next run would show it.
                Some((source, progress)) = progress.recv() => self.state.progress(source, progress, self.clock.now()),
                Some(ended) = self.runs.join_next() => self.note_end(ended),
                Some(request) = requests.recv() => self.answer(request).await,
            }
        }
        self.stop().await;
    }

    async fn answer(&mut self, Request { demand, answer }: Request) {
        let is_on_demand = self.collecting == Collecting::OnDemand;
        let has_to_look = |source| match demand {
            Demand::Run(_) => is_on_demand,
            Demand::SetEnabled(_, true) => is_on_demand && self.state.entry(source).policy == Policy::Disabled,
            Demand::SetEnabled(_, false) | Demand::RunAllEnabled | Demand::DetectAll => false,
        };
        if let Demand::Run(source) | Demand::SetEnabled(source, _) = demand
            && has_to_look(source)
        {
            self.detect(source).await;
        }
        let waiting = match demand {
            Demand::Run(source) if self.state.is_eligible(source) => vec![self.demand(source)],
            Demand::Run(source) => vec![self.refuse(source)],
            Demand::RunAllEnabled if !is_on_demand => {
                let eligible = self
                    .ids()
                    .filter(|id| self.state.is_eligible(*id) || self.state.is_busy(*id));
                let eligible: Vec<SourceId> = eligible.collect();
                eligible.into_iter().map(|source| self.demand(source)).collect()
            }
            Demand::RunAllEnabled | Demand::DetectAll => {
                self.detect_all().await;
                let busy: Vec<SourceId> = self.ids().filter(|id| self.state.is_busy(*id)).collect();
                busy.into_iter().map(|source| self.demand(source)).collect()
            }
            Demand::SetEnabled(source, is_enabled) => {
                let has_changed = self.state.set_enabled(source, is_enabled, self.clock.now());
                if !is_enabled {
                    self.timers.remove(&source);
                }
                let has_to_run = has_changed && self.state.is_eligible(source);
                if is_enabled && (has_to_run || self.state.is_busy(source)) {
                    vec![self.demand(source)]
                } else {
                    Vec::new()
                }
            }
        };
        // Whoever is answered finds this in the status. It may also have given up.
        self.tell();
        drop(answer.send(waiting));
    }

    /// Joins the job of the source, or queues one.
    fn demand(&mut self, source: SourceId) -> Waiting {
        if !self.state.is_busy(source) && !self.admit(source, None) {
            return self.refuse(source);
        }
        join(self.waiting.entry(source).or_default())
    }

    /// Answers at once for a source that must not run.
    fn refuse(&self, source: SourceId) -> Waiting {
        let (waiter, waiting) = oneshot::channel();
        let entry = self.state.entry(source);
        drop(waiter.send(Ended { entry, has_run: false }));
        waiting
    }

    fn admit(&mut self, source: SourceId, due: Option<Due>) -> bool {
        let Some(job) = self.state.admit(source, self.clock.now()) else {
            return false;
        };
        self.timers.remove(&source);
        self.queue(job, due);
        true
    }

    fn queue(&mut self, job: Job, due: Option<Due>) {
        if let Some(lane) = self.source(job.source).map(|source| source.lane()) {
            let at = Instant::now();
            self.lane(lane).queue.push_back(Queued { job, at, due });
        }
    }

    /// Moves what is due by the time the machine slept since the last look.
    fn note_sleep(&mut self) {
        let slept = (self.slept)();
        let slept_now = slept.saturating_sub(self.slept_before);
        if slept_now < SHORTEST_SLEEP {
            return;
        }
        self.slept_before = slept;
        let queued = self.lanes.iter_mut().flat_map(|lane| &mut lane.queue);
        let queued = queued.filter_map(|queued| queued.due.as_mut());
        for due in self.timers.values_mut().chain(queued) {
            due.advance(slept_now);
        }
    }

    fn admit_due(&mut self) {
        let now = Instant::now();
        let is_due = |(source, due): (&SourceId, &Due)| (due.at <= now).then_some((*source, *due));
        let due: Vec<(SourceId, Due)> = self.timers.iter().filter_map(is_due).collect();
        for (source, due) in due {
            self.timers.remove(&source);
            self.admit(source, Some(due));
        }
    }

    /// Starts the next job of each lane where nothing runs.
    fn start_runs(&mut self) {
        for lane in Lane::ALL {
            while !self.lane(lane).is_running
                && let Some(Queued { job, at, due }) = self.lane(lane).queue.pop_front()
            {
                match self.state.start(job, self.clock.now()) {
                    Start::Run => {
                        // A history can still be read later. What a provider would have said is gone.
                        let cadence = job.source.definition().cadence;
                        if lane == Lane::Provider
                            && let Some((miss, missed)) = due.and_then(|due| due.miss(cadence, at.elapsed()))
                        {
                            report::source_missed(job.source, miss, missed);
                        }
                        self.run(job.source, lane);
                    }
                    Start::Skip { again: Some(job) } => self.queue(job, None),
                    Start::Skip { again: None } => self.release(job.source, false),
                }
            }
        }
    }

    fn run(&mut self, id: SourceId, lane: Lane) {
        let Some(source) = self.source(id).cloned() else {
            return;
        };
        self.lane(lane).is_running = true;
        let cancellation = self.stopping.child_token();
        let run = Run {
            cancellation: cancellation.clone(),
            follows_a_stop: self.first.remove(&id),
            progress: ProgressReport {
                source: id,
                told: self.progress.clone(),
            },
        };
        self.runs.spawn(async move {
            let mut run = Box::pin(AssertUnwindSafe(async { source.run(run).await }).catch_unwind());
            let ended = tokio::select! {
                biased;
                ended = &mut run => Ok(ended),
                () = cancellation.cancelled() => Err(RunFailure::Stopped),
                () = tokio::time::sleep(LONGEST_SOURCE_RUN) => Err(RunFailure::TimedOut),
            };
            let result = match ended {
                Ok(ended) => ended.unwrap_or_else(|_| {
                    report::source_failed(id, "panicked");
                    Err(RunFailure::Failed)
                }),
                Err(failure) => {
                    cancellation.cancel();
                    // Its last words do not count any more, but it is to end what it started.
                    drop(tokio::time::timeout(ENDING, run).await);
                    Err(failure)
                }
            };
            EndedRun {
                lane,
                result,
                source: id,
            }
        });
    }

    fn note_end(&mut self, ended: Result<EndedRun, tokio::task::JoinError>) {
        // A run neither panics nor is aborted: its panic was caught above.
        let Ok(EndedRun { lane, result, source }) = ended else {
            return;
        };
        self.lane(lane).is_running = false;
        // A sleep during the run is over, and moves nothing that is set from here on.
        self.note_sleep();
        let now = self.clock.now();
        self.state.finish(source, &result, now);
        self.schedule_next(source, lane, &result, now);
        self.release(source, true);
    }

    fn schedule_next(&mut self, source: SourceId, lane: Lane, result: &RunResult, now: Timestamp) {
        if self.collecting == Collecting::OnDemand {
            return;
        }
        let due_in = self.next_delay(source, lane, result);
        let due_at = now.checked_add(SignedDuration::try_from(due_in).unwrap_or(SignedDuration::MAX));
        if !self.stopping.is_cancelled() && self.state.schedule(source, due_at.unwrap_or(now), now) {
            let due = Due {
                at: Instant::now() + due_in,
                asleep: Duration::ZERO,
            };
            self.timers.insert(source, due);
        }
    }

    /// The cadence of the source, or more for a provider that keeps failing.
    fn next_delay(&mut self, source: SourceId, lane: Lane, result: &RunResult) -> Duration {
        let cadence = source.definition().cadence;
        let has_failed = match result {
            Ok(report) => report.has_to_back_off,
            Err(RunFailure::Failed | RunFailure::TimedOut) => lane == Lane::Provider,
            Err(RunFailure::InputGone | RunFailure::Stopped) => false,
        };
        if !has_failed {
            self.failures.remove(&source);
            return cadence;
        }
        let failures = self.failures.entry(source).or_default();
        *failures = failures.saturating_add(1);
        cadence * (*failures).min(LONGEST_BACK_OFF)
    }

    /// Answers whoever waits for the source. The state that says so is told first, so that a client which is told of the
    /// end finds it in the status.
    fn release(&mut self, source: SourceId, has_run: bool) {
        self.tell();
        for waiter in self.waiting.remove(&source).unwrap_or_default() {
            let entry = self.state.entry(source);
            drop(waiter.send(Ended { entry, has_run }));
        }
    }

    async fn detect_all(&mut self) {
        let ids: Vec<SourceId> = self.ids().collect();
        for id in ids {
            self.detect(id).await;
        }
    }

    /// Looks for the input of a source, and queues the source when it has one. It does nothing once the engine stops.
    async fn detect(&mut self, id: SourceId) {
        let Some(source) = self.source(id).cloned() else {
            return;
        };
        let detecting = tokio::task::spawn_blocking(move || source.detect());
        let detection = tokio::select! {
            biased;
            () = self.stopping.cancelled() => return,
            detected = detecting => detected.unwrap_or_else(|_| {
                report::source_failed(id, "detection-panicked");
                Detection::of(false)
            }),
        };
        self.state.detect(id, &detection, self.clock.now());
        if detection.is_detected() {
            self.admit(id, None);
        } else {
            self.timers.remove(&id);
        }
    }

    /// The runs were told to stop with the schedule.
    async fn stop(&mut self) {
        let now = self.clock.now();
        for lane in Lane::ALL {
            while let Some(Queued { job, .. }) = self.lane(lane).queue.pop_front() {
                self.state.withdraw(job, now);
            }
        }
        self.timers.clear();
        self.waiting.clear();
        while let Some(ended) = self.runs.join_next().await {
            self.note_end(ended);
        }
        self.tell();
    }

    fn tell(&mut self) {
        let snapshot = self.state.snapshot();
        if self.told_generation != Some(snapshot.generation) {
            self.told_generation = Some(snapshot.generation);
            (self.tell)(snapshot);
        }
    }

    fn ids(&self) -> impl Iterator<Item = SourceId> {
        self.sources.iter().map(|source| source.id())
    }

    fn source(&self, id: SourceId) -> Option<&Arc<dyn Source>> {
        self.sources.iter().find(|source| source.id() == id)
    }

    fn lane(&mut self, lane: Lane) -> &mut LaneState {
        let [provider, heavy] = &mut self.lanes;
        match lane {
            Lane::Provider => provider,
            Lane::Heavy => heavy,
        }
    }
}
