//! When each source runs: once it is detected, at its cadence, and when somebody asks.
//!
//! One task holds the [state](state) and all that follows from it, so nothing about it needs a lock. The cadence is kept
//! on the monotonic clock: a wall clock that is set back or forward moves no run, only the date that is told.
//!
//! A demand for a source that has a job joins it. Whoever asked can stop waiting, and the run goes on for the others.

pub(crate) mod state;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, VecDeque};
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::source_control::{LONGEST_SOURCE_RUN, LastOutcome, Progress, Snapshot, SourceEntry};
use ai_usage_platform::clock::Clock;
use futures_util::FutureExt as _;
use jiff::SignedDuration;
use tokio::sync::{mpsc, oneshot};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::report;
use crate::sources::{Detection, Lane, ProgressReport, Run, RunFailure, RunResult, Source};
use state::{Job, Start, State};

/// How long a run may take to end once it was stopped. Then it is dropped, which kills what it started.
const ENDING: Duration = Duration::from_secs(10);
const DEMANDS: usize = 16;
const PROGRESS: usize = 32;
/// A provider that keeps failing is asked at every second cadence. That is as slow as it gets: one that answers again is
/// then never without a reading for three cadences.
const LONGEST_BACK_OFF: u32 = 2;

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
    /// Looks for the input of every source, and queues those that have one. The task ends after `stopping`, once nothing
    /// runs any more.
    pub(crate) async fn start(setup: Setup) -> (Self, JoinHandle<()>) {
        let (progress, progress_told) = mpsc::channel(PROGRESS);
        let mut scheduler = Scheduler {
            clock: setup.clock,
            failures: BTreeMap::new(),
            lanes: Lane::ALL.map(|_| LaneState::default()),
            progress,
            runs: JoinSet::new(),
            sources: setup.sources,
            state: setup.state,
            stopping: setup.stopping,
            tell: setup.tell,
            timers: BTreeMap::new(),
            told_generation: None,
            waiting: BTreeMap::new(),
        };
        scheduler.detect_all().await;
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
    queue: VecDeque<(Job, Instant)>,
}

struct EndedRun {
    lane: Lane,
    ran_for: Duration,
    result: RunResult,
    source: SourceId,
}

struct Scheduler {
    clock: Clock,
    /// How many times in a row each source got no answer.
    failures: BTreeMap<SourceId, u32>,
    lanes: [LaneState; Lane::ALL.len()],
    progress: mpsc::Sender<(SourceId, Progress)>,
    runs: JoinSet<EndedRun>,
    sources: Vec<Arc<dyn Source>>,
    state: State,
    stopping: CancellationToken,
    tell: Box<dyn Fn(Snapshot) + Send>,
    /// When each source that waits for its cadence is due.
    timers: BTreeMap<SourceId, Instant>,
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
            self.start_runs();
            self.tell();
            let next_due = self.timers.values().min().copied();
            tokio::select! {
                biased;
                () = self.stopping.cancelled() => break,
                () = tokio::time::sleep_until(next_due.unwrap_or_else(Instant::now)), if next_due.is_some() => {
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
        let waiting = match demand {
            Demand::Run(source) if self.state.is_eligible(source) => vec![self.demand(source)],
            Demand::Run(source) => vec![self.refuse(source)],
            Demand::RunAllEnabled => {
                let eligible = self
                    .ids()
                    .filter(|id| self.state.is_eligible(*id) || self.state.is_busy(*id));
                let eligible: Vec<SourceId> = eligible.collect();
                eligible.into_iter().map(|source| self.demand(source)).collect()
            }
            Demand::DetectAll => {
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
        // Whoever asked may have given up.
        drop(answer.send(waiting));
    }

    /// Joins the job of the source, or queues one.
    fn demand(&mut self, source: SourceId) -> Waiting {
        if !self.state.is_busy(source) && !self.admit(source) {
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

    fn admit(&mut self, source: SourceId) -> bool {
        let Some(job) = self.state.admit(source, self.clock.now()) else {
            return false;
        };
        self.timers.remove(&source);
        self.queue(job);
        true
    }

    fn queue(&mut self, job: Job) {
        if let Some(lane) = self.source(job.source).map(|source| source.lane()) {
            self.lane(lane).queue.push_back((job, Instant::now()));
        }
    }

    fn admit_due(&mut self) {
        let now = Instant::now();
        let is_due = |(source, due): (&SourceId, &Instant)| (*due <= now).then_some(*source);
        let due: Vec<SourceId> = self.timers.iter().filter_map(is_due).collect();
        for source in due {
            self.timers.remove(&source);
            self.admit(source);
        }
    }

    /// Starts the next job of each lane where nothing runs.
    fn start_runs(&mut self) {
        for lane in Lane::ALL {
            while !self.lane(lane).is_running
                && let Some((job, queued_at)) = self.lane(lane).queue.pop_front()
            {
                match self.state.start(job, queued_at.elapsed(), self.clock.now()) {
                    Start::Run => self.run(job.source, lane),
                    Start::Skip { again: Some(job) } => self.queue(job),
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
            progress: ProgressReport {
                source: id,
                told: self.progress.clone(),
            },
        };
        self.runs.spawn(async move {
            let started = Instant::now();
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
                ran_for: started.elapsed(),
                result,
                source: id,
            }
        });
    }

    fn note_end(&mut self, ended: Result<EndedRun, tokio::task::JoinError>) {
        // A run neither panics nor is aborted: its panic was caught above.
        let Ok(EndedRun {
            lane,
            ran_for,
            result,
            source,
        }) = ended
        else {
            return;
        };
        self.lane(lane).is_running = false;
        let now = self.clock.now();
        self.state.finish(source, &result, ran_for, now);
        let due_in = self.next_delay(source, lane, &result);
        let due_at = now.checked_add(SignedDuration::try_from(due_in).unwrap_or(SignedDuration::MAX));
        if !self.stopping.is_cancelled() && self.state.schedule(source, due_at.unwrap_or(now), now) {
            self.timers.insert(source, Instant::now() + due_in);
        }
        self.release(source, true);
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
        for source in self.sources.clone() {
            let id = source.id();
            let detecting = tokio::task::spawn_blocking(move || source.detect());
            let detection = tokio::select! {
                detected = detecting => detected.unwrap_or_else(|_| {
                    report::source_failed(id, "detection-panicked");
                    Detection::of(false)
                }),
                () = self.stopping.cancelled() => return,
            };
            self.state.detect(id, &detection, self.clock.now());
            if detection.is_detected() {
                self.admit(id);
            } else {
                self.timers.remove(&id);
            }
        }
    }

    /// The runs were told to stop with the schedule.
    async fn stop(&mut self) {
        let now = self.clock.now();
        for lane in Lane::ALL {
            while let Some((job, _)) = self.lane(lane).queue.pop_front() {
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
