//! When each source runs: once it is detected, at its cadence, and when somebody asks. And when the report is published:
//! once a run changed what is stored, and when somebody asks.
//!
//! One task holds the [state](state) and all that follows from it, so nothing about it needs a lock. The cadence is kept
//! on the monotonic clock: a wall clock that is set back or forward moves no run, only the date that is told.
//!
//! That clock stands still while the machine sleeps. So what is due is looked at again after a sleep: a source whose time
//! came meanwhile is read once, soon after the machine woke, and what it would have been told in between stays unknown.
//!
//! A demand for a source that has a job joins it. Whoever asked can stop waiting, and the run goes on for the others.
//!
//! A publication has its turn among the sources that read histories, for it reads what they write. One that follows a
//! change lets those that are due go first, so that their changes are published with it. And whenever Sessions changed,
//! RTK is asked what it saved in them before they are published.

#[cfg(test)]
mod event_tests;
#[cfg(test)]
mod publication_tests;
pub(crate) mod state;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_control::output::Publication;
use ai_usage_control::source_control::{
    Availability, LONGEST_SOURCE_RUN, LastOutcome, Policy, Progress, Snapshot, SourceEntry,
};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::event_log::{EventLog, Execution, Outcome};
use futures_util::FutureExt as _;
use futures_util::future::BoxFuture;
use jiff::{SignedDuration, Timestamp};
use tokio::sync::{mpsc, oneshot};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::events::{self, Trigger};
use crate::publication::PublicationFailure;
use crate::publication::demand::{Attempt, Next, Owed};
use crate::report::{self, Miss};
use crate::sources::{Detection, Lane, ProgressReport, Run, RunFailure, RunResult, Source};
use state::{Finish, Job, Start, State};

/// How long a run may take to end once it was stopped. Then it is dropped, which kills what it started.
const ENDING: Duration = Duration::from_secs(10);
const DEMANDS: usize = 16;
const PROGRESS: usize = 32;
/// A provider that keeps failing is asked at every second cadence. That is as slow as it gets: one that answers again is
/// then never without a reading for three cadences.
pub(crate) const LONGEST_BACK_OFF: u32 = 2;

/// How many times a publication that follows a change lets the sources go first that are queued or due soon.
const PATIENCE: u8 = 2;
/// How soon that is.
const SOON: Duration = Duration::from_secs(5);
/// A source that is due now has this long to be queued.
const SHORTEST_WAIT: Duration = Duration::from_millis(250);

/// How often it is looked whether the machine slept. A provider is best not asked right when it wakes: the network needs
/// longer.
const LOOK: Duration = Duration::from_secs(30);
/// A shorter sleep moves nothing.
const SHORTEST_SLEEP: Duration = Duration::from_secs(1);

/// Whether the source asks a provider for the limits of a subscription.
fn is_quota(source: SourceId) -> bool {
    source.definition().group == SourceGroup::ProviderUsage
}

/// When sources run without being asked.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Collecting {
    /// Once they are detected, and then at their cadence.
    AtItsCadence,
    /// Never. A source is detected when somebody asks for it.
    OnDemand,
}

/// What a client may ask for. A run that changes what is stored is over once that is published.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Demand {
    /// Looks whether this engine leaves out the input of a source, and runs nothing.
    Look(SourceId),
    Publish,
    /// Publishes, unless the report has every change and answers every request.
    PublishOwed,
    Run(SourceId),
    RunAllEnabled,
    /// Looks for the input of every source again, and runs those that have one.
    DetectAll,
    /// Runs a source that is enabled, and publishes.
    SetEnabled(SourceId, bool),
}

/// How what was asked for ended.
#[derive(Debug)]
pub(crate) struct Ended {
    /// The source afterwards.
    pub(crate) entry: SourceEntry,
    /// Why the source did not run, or its run failed.
    pub(crate) uncollected: Option<Uncollected>,
}

/// Why nothing of a source was read that somebody asked for.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Uncollected {
    Disabled,
    NotDetected,
    /// Its turn came to nothing, for it was disabled meanwhile. Or it was not taken, by an engine that looks for its input
    /// only then.
    NotAdmitted,
    Failed,
    TimedOut,
}

impl Uncollected {
    /// How a source did that ran.
    fn of_run(entry: &SourceEntry) -> Option<Self> {
        match entry.last_outcome {
            LastOutcome::Failed => Some(Self::Failed),
            LastOutcome::TimedOut => Some(Self::TimedOut),
            LastOutcome::NotRun | LastOutcome::Skipped | LastOutcome::Success | LastOutcome::Warning => None,
        }
    }
}

impl Ended {
    pub(crate) fn has_failed(&self) -> bool {
        matches!(self.uncollected, Some(Uncollected::Failed | Uncollected::TimedOut))
    }
}

/// Why whoever asked is not told how it ended.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum Unanswered {
    #[error("the usage engine is stopping")]
    Stopped,
    #[error("the usage report could not be published")]
    NotPublished(PublicationFailure),
}

type Published = Result<(), PublicationFailure>;
type Waiter = oneshot::Sender<Result<Ended, PublicationFailure>>;

struct Request {
    demand: Demand,
    answer: oneshot::Sender<Asked>,
}

/// What a demand led to, which may still run.
#[derive(Default)]
pub(crate) struct Asked {
    runs: Vec<oneshot::Receiver<Result<Ended, PublicationFailure>>>,
    publication: Option<oneshot::Receiver<Published>>,
}

/// Publishes what is stored, and ends the event of that. It is left to its end, whatever happens meanwhile.
pub(crate) type Publish = Box<dyn Fn(Execution) -> BoxFuture<'static, Result<Publication, PublicationFailure>> + Send>;

/// What a schedule starts with.
pub(crate) struct Setup {
    pub(crate) clock: Clock,
    /// From then on nothing is read that nobody waits for.
    pub(crate) closing: CancellationToken,
    pub(crate) collecting: Collecting,
    pub(crate) log: EventLog,
    pub(crate) publish: Publish,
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
            awaiting: Vec::new(),
            clock: setup.clock,
            closing: setup.closing,
            collecting: setup.collecting,
            failures: BTreeMap::new(),
            first: BTreeSet::new(),
            lanes: Lane::ALL.map(|_| LaneState::default()),
            log: setup.log,
            progress,
            publication_due: None,
            publication_queued_at: setup.clock.now(),
            publish: setup.publish,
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
        // The one before the start may have failed.
        scheduler.retry_publication_after(scheduler.state.publications().retry_after());
        if setup.collecting == Collecting::AtItsCadence {
            scheduler.detect_all(Trigger::Detection).await;
            scheduler.first = scheduler.ids().filter(|id| scheduler.state.is_busy(*id)).collect();
        }
        scheduler.tell();
        let (requests, received) = mpsc::channel(DEMANDS);
        (Self(requests), tokio::spawn(scheduler.serve(received, progress_told)))
    }

    /// Has the schedule do it, and waits for nothing that this leads to.
    pub(crate) async fn demand(&self, demand: Demand) -> Result<Asked, Unanswered> {
        let (answer, answered) = oneshot::channel();
        let asked = self.0.send(Request { demand, answer }).await;
        asked.map_err(|_| Unanswered::Stopped)?;
        answered.await.map_err(|_| Unanswered::Stopped)
    }

    pub(crate) async fn ask(&self, demand: Demand) -> Result<Vec<Ended>, Unanswered> {
        self.demand(demand).await?.ended().await
    }
}

impl Asked {
    /// Waits until everything asked for has ended, and the report has it.
    pub(crate) async fn ended(self) -> Result<Vec<Ended>, Unanswered> {
        let Self { runs, publication } = self;
        let mut ended = Vec::with_capacity(runs.len());
        for waiting in runs {
            let run = waiting.await.map_err(|_| Unanswered::Stopped)?;
            ended.push(run.map_err(Unanswered::NotPublished)?);
        }
        if let Some(waiting) = publication {
            let published = waiting.await.map_err(|_| Unanswered::Stopped)?;
            published.map_err(Unanswered::NotPublished)?;
        }
        Ok(ended)
    }
}

/// Waits with the others. Whoever gave up meanwhile is forgotten.
fn join(waiting: &mut Vec<Waiter>) -> oneshot::Receiver<Result<Ended, PublicationFailure>> {
    waiting.retain(|waiter| !waiter.is_closed());
    let (waiter, joined) = oneshot::channel();
    waiting.push(waiter);
    joined
}

/// Whether a report lacks the source though its input is there. Whoever disables a source does not expect it.
pub(crate) fn is_left_out(source: &SourceEntry) -> bool {
    source.policy == Policy::Enabled && source.availability == Availability::Unsupported
}

/// The answer to whoever has nothing to wait for.
fn answered(ended: Ended) -> oneshot::Receiver<Result<Ended, PublicationFailure>> {
    let (waiter, waiting) = oneshot::channel();
    drop(waiter.send(Ok(ended)));
    waiting
}

#[derive(Default)]
struct LaneState {
    is_running: bool,
    queue: VecDeque<Queued>,
}

enum Queued {
    Run(QueuedRun),
    Publication {
        /// How many times it may still let others go first.
        patience: u8,
    },
}

struct QueuedRun {
    job: Job,
    at: Instant,
    /// Only of a job whose cadence came.
    due: Option<Due>,
    trigger: Trigger,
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

/// What was not read of a provider before this reading, and why. A history can still be read later, and a client asked.
/// What a provider would have said is gone.
fn missed(source: SourceId, due: Option<Due>, queued_for: Duration) -> Option<(Miss, u64)> {
    let due = due.filter(|_| is_quota(source))?;
    due.miss(source.definition().cadence, queued_for)
}

struct EndedRun {
    event: Execution,
    lane: Lane,
    result: RunResult,
    source: SourceId,
}

/// A source that ran.
#[derive(Clone, Copy)]
struct Ran {
    /// What asks for the publication of its changes, when it made some.
    request: Option<u64>,
}

enum EndedWork {
    Run(EndedRun),
    Publication {
        attempt: Attempt,
        result: Result<Publication, PublicationFailure>,
    },
}

/// The publication is queued then, for a second time when it let others go first.
#[derive(Clone, Copy)]
struct PublicationDue {
    at: Instant,
    patience: u8,
}

/// Is told how the publication ended that has this request.
struct AwaitsPublication {
    request: u64,
    answer: Box<dyn FnOnce(Published) + Send>,
}

struct Scheduler {
    awaiting: Vec<AwaitsPublication>,
    clock: Clock,
    closing: CancellationToken,
    collecting: Collecting,
    /// How many times in a row each source got no answer.
    failures: BTreeMap<SourceId, u32>,
    /// Those that were queued by the start and did not run yet.
    first: BTreeSet<SourceId>,
    lanes: [LaneState; Lane::ALL.len()],
    log: EventLog,
    progress: mpsc::Sender<(SourceId, Progress)>,
    /// Set while a publication lets others go first, or until one that failed is tried again.
    publication_due: Option<PublicationDue>,
    /// When the publication was queued that is queued now, or the last one.
    publication_queued_at: Timestamp,
    publish: Publish,
    runs: JoinSet<EndedWork>,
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
    waiting: BTreeMap<SourceId, Vec<Waiter>>,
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
            let publication_due = self.publication_due.map(|due| due.at);
            let next_due = self.timers.values().map(|due| due.at).chain(publication_due).min();
            let next_look = next_due.map(|due| due.min(Instant::now() + LOOK));
            tokio::select! {
                biased;
                () = self.stopping.cancelled() => break,
                () = self.closing.cancelled(), if !self.timers.is_empty() => self.timers.clear(),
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
            Demand::SetEnabled(_, false)
            | Demand::Look(_)
            | Demand::Publish
            | Demand::PublishOwed
            | Demand::RunAllEnabled
            | Demand::DetectAll => false,
        };
        if let Demand::Run(source) | Demand::SetEnabled(source, _) = demand
            && has_to_look(source)
        {
            self.detect(source, Trigger::Manual).await;
        }
        let runs = match demand {
            Demand::Publish | Demand::PublishOwed => Vec::new(),
            Demand::Look(source) => vec![self.look(source).await],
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
                let trigger = if is_on_demand {
                    Trigger::Manual
                } else {
                    Trigger::Detection
                };
                self.detect_all(trigger).await;
                let busy: Vec<SourceId> = self.ids().filter(|id| self.state.is_busy(*id)).collect();
                busy.into_iter().map(|source| self.demand(source)).collect()
            }
            Demand::SetEnabled(source, is_enabled) => {
                let has_changed = self.state.set_enabled(source, is_enabled, self.clock.now());
                self.tell();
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
        // Whoever is answered finds this in the status.
        self.tell();
        let publication = match demand {
            Demand::Publish | Demand::SetEnabled(..) => Some(self.demand_publication()),
            Demand::PublishOwed => match self.state.publications().owed() {
                Owed::Nothing => None,
                Owed::Running(request) => Some(self.await_publication(request)),
                Owed::Publication => Some(self.demand_publication()),
            },
            Demand::Look(_) | Demand::Run(_) | Demand::RunAllEnabled | Demand::DetectAll => None,
        };
        // Whoever asked may have given up.
        drop(answer.send(Asked { runs, publication }));
    }

    /// Joins the job of the source, or queues one.
    fn demand(&mut self, source: SourceId) -> oneshot::Receiver<Result<Ended, PublicationFailure>> {
        if !self.state.is_busy(source) && !self.admit(source, Trigger::Manual, None) {
            return self.refuse(source);
        }
        join(self.waiting.entry(source).or_default())
    }

    /// Answers at once for a source that must not run.
    fn refuse(&self, source: SourceId) -> oneshot::Receiver<Result<Ended, PublicationFailure>> {
        let entry = self.state.entry(source);
        let uncollected = Some(match entry.policy {
            _ if self.collecting == Collecting::OnDemand => Uncollected::NotAdmitted,
            Policy::Disabled => Uncollected::Disabled,
            Policy::Enabled if entry.availability != Availability::Detected => Uncollected::NotDetected,
            Policy::Enabled => Uncollected::NotAdmitted,
        });
        answered(Ended { entry, uncollected })
    }

    /// What an engine found that reads at its cadence holds until it looks again, but an input that it leaves out may be
    /// gone. Only such an input is noted: for any other one the run looks again.
    async fn look(&mut self, source: SourceId) -> oneshot::Receiver<Result<Ended, PublicationFailure>> {
        let mut entry = self.state.entry(source);
        let was_left_out = is_left_out(&entry);
        if (was_left_out || self.collecting == Collecting::OnDemand)
            && let Some(detection) = self.find(source).await
        {
            entry.availability = detection.availability;
            if was_left_out || is_left_out(&entry) {
                self.state.detect(source, &detection, self.clock.now());
                entry = self.state.entry(source);
            }
        }
        answered(Ended {
            entry,
            uncollected: None,
        })
    }

    /// Publishes as soon as what was queued before is done.
    fn demand_publication(&mut self) -> oneshot::Receiver<Published> {
        let request = self.state.note_request(self.clock.now());
        self.tell();
        let is_held_back = self.publication_due.take().is_some() && self.state.publications().state().queued;
        if is_held_back {
            self.lane(Lane::Heavy)
                .queue
                .push_back(Queued::Publication { patience: 0 });
        } else {
            self.queue_publication(0);
        }
        self.await_publication(request)
    }

    /// The end of the publication that answers this request.
    fn await_publication(&mut self, request: u64) -> oneshot::Receiver<Published> {
        let (waiter, waiting) = oneshot::channel();
        self.awaiting.push(AwaitsPublication {
            request,
            answer: Box::new(|published| {
                // Whoever asked may have given up.
                let _is_told = waiter.send(published);
            }),
        });
        waiting
    }

    /// Queues a publication, unless there is one or none is owed.
    fn queue_publication(&mut self, patience: u8) {
        let now = self.clock.now();
        if self.state.admit_publication(now) {
            self.publication_queued_at = now;
            self.lane(Lane::Heavy).queue.push_back(Queued::Publication { patience });
            self.tell();
        }
    }

    fn retry_publication_after(&mut self, delay: Option<Duration>) {
        self.publication_due = delay.map(|delay| PublicationDue {
            at: Instant::now() + delay,
            patience: 0,
        });
    }

    fn admit(&mut self, source: SourceId, trigger: Trigger, due: Option<Due>) -> bool {
        let Some(job) = self.state.admit(source, self.clock.now()) else {
            return false;
        };
        self.tell();
        self.timers.remove(&source);
        self.queue(job, trigger, due);
        true
    }

    fn queue(&mut self, job: Job, trigger: Trigger, due: Option<Due>) {
        if let Some(lane) = self.source(job.source).map(|source| source.lane()) {
            let at = Instant::now();
            let run = QueuedRun { job, at, due, trigger };
            self.lane(lane).queue.push_back(Queued::Run(run));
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
        let queued = queued.filter_map(|queued| match queued {
            Queued::Run(run) => run.due.as_mut(),
            Queued::Publication { .. } => None,
        });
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
            self.admit(source, Trigger::Cadence, Some(due));
        }
        if let Some(PublicationDue { patience, .. }) = self.publication_due.take_if(|due| due.at <= now) {
            if self.state.publications().state().queued {
                self.lane(Lane::Heavy).queue.push_back(Queued::Publication { patience });
            } else {
                self.queue_publication(patience);
            }
        }
    }

    /// Starts the next job of each lane where nothing runs.
    fn start_runs(&mut self) {
        for lane in Lane::ALL {
            while !self.lane(lane).is_running
                && let Some(queued) = self.lane(lane).queue.pop_front()
            {
                match queued {
                    Queued::Run(run) => self.start_run(&run, lane),
                    Queued::Publication { patience } => self.start_publication(patience),
                }
                self.tell();
            }
        }
    }

    fn start_run(&mut self, &QueuedRun { job, at, due, trigger }: &QueuedRun, lane: Lane) {
        let now = self.clock.now();
        if self.closing.is_cancelled() && !self.is_awaited(job.source) {
            self.state.withdraw(job, now);
            self.release(job.source, None);
            return;
        }
        match self.state.start(job, now) {
            Start::Run => {
                if let Some((miss, cadences)) = missed(job.source, due, at.elapsed()) {
                    report::source_missed(job.source, miss, cadences);
                }
                let named = |event: Execution| {
                    let event = event.with("sourceId", job.source.as_str());
                    event.with("trigger", trigger.as_str())
                };
                let event = self.log.begin(events::SOURCE_RUN);
                let event = named(event.with("queueDelayMs", job.queue_delay(now)));
                let has_its_own = job.source == SourceId::RtkSavings;
                let enrichment = has_its_own.then(|| named(self.log.begin(events::ENRICHMENT)));
                self.run(job.source, lane, event, enrichment);
            }
            Start::Skip { again: Some(job) } => self.queue(job, trigger, None),
            Start::Skip { again: None } => self.release(job.source, None),
        }
    }

    /// Whether somebody still waits for the source to run.
    fn is_awaited(&self, source: SourceId) -> bool {
        let waiters = self.waiting.get(&source);
        waiters.is_some_and(|waiters| waiters.iter().any(|waiter| !waiter.is_closed()))
    }

    /// Publishes, unless something else is about to change the report again and nobody asked for it now.
    fn start_publication(&mut self, patience: u8) {
        if self.waits_for_savings() {
            self.lane(Lane::Heavy).queue.push_back(Queued::Publication { patience });
            return;
        }
        if let Some(patience) = patience.checked_sub(1)
            && !self.state.publications().has_request()
            && let Some(wait) = self.wait_for_others()
        {
            if wait.is_zero() {
                self.lane(Lane::Heavy).queue.push_back(Queued::Publication { patience });
            } else {
                let at = Instant::now() + wait;
                self.publication_due = Some(PublicationDue { at, patience });
            }
            return;
        }
        self.lane(Lane::Heavy).is_running = true;
        let now = self.clock.now();
        let published_generation = self.state.publications().state().published_generation;
        let attempt = self.state.start_publication(now);
        let event = self.log.begin(events::PUBLICATION);
        let event = event.with("dataTarget", attempt.changes);
        let event = event.with("previousPublishedGeneration", published_generation);
        let event = event.with("queueDelayMs", state::queue_delay(self.publication_queued_at, now));
        let publication = (self.publish)(event.with("requestTarget", attempt.requests));
        self.runs.spawn(async move {
            let published = AssertUnwindSafe(publication).catch_unwind().await;
            let result = published.unwrap_or_else(|_| {
                report::publication_failed("panicked", None);
                Err(PublicationFailure::Failed)
            });
            EndedWork::Publication { attempt, result }
        });
    }

    /// Whether RTK is queued to be asked about Sessions that changed. No report shows them without its answer, whoever
    /// asks for one.
    fn waits_for_savings(&self) -> bool {
        let [_, heavy] = &self.lanes;
        let is_savings = |queued: &Queued| matches!(queued, Queued::Run(run) if run.job.source == SourceId::RtkSavings);
        self.state.publications().awaits_savings() && heavy.queue.iter().any(is_savings)
    }

    /// How long a publication lets the sources go first that may change the report: not at all when one is queued, for
    /// it is enough to be queued behind it. `None` when none is queued or due soon.
    fn wait_for_others(&self) -> Option<Duration> {
        let [_, heavy] = &self.lanes;
        if heavy.queue.iter().any(|queued| matches!(queued, Queued::Run(_))) {
            return Some(Duration::ZERO);
        }
        let is_heavy = |id| self.source(id).is_some_and(|source| source.lane() == Lane::Heavy);
        let due = self
            .timers
            .iter()
            .filter(|(id, _)| is_heavy(**id))
            .map(|(_, due)| due.at);
        let next = due.min()?.saturating_duration_since(Instant::now());
        (next <= SOON).then_some(next.max(SHORTEST_WAIT))
    }

    fn run(&mut self, id: SourceId, lane: Lane, event: Execution, enrichment: Option<Execution>) {
        let Some(source) = self.source(id).cloned() else {
            return;
        };
        self.lane(lane).is_running = true;
        let cancellation = self.stopping.child_token();
        let execution = enrichment.as_ref().unwrap_or(&event).step(events::EXECUTE);
        let run = Run {
            cancellation: cancellation.clone(),
            follows_a_stop: self.first.remove(&id),
            progress: ProgressReport {
                source: id,
                told: self.progress.clone(),
            },
            within: execution.within(),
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
                    Err(RunFailure::Failed(events::panicked()))
                }),
                Err(failure) => {
                    cancellation.cancel();
                    // Its last words do not count any more, but it is to end what it started.
                    drop(tokio::time::timeout(ENDING, run).await);
                    Err(failure)
                }
            };
            match &result {
                Ok(_) | Err(RunFailure::InputGone) => execution.end(Outcome::Success),
                Err(RunFailure::Failed(_)) => execution.end(Outcome::Failure),
                // It was interrupted.
                Err(RunFailure::TimedOut | RunFailure::Stopped) => drop(execution),
            }
            if let Some(enrichment) = enrichment {
                events::end_enrichment(enrichment, &result);
            }
            EndedWork::Run(EndedRun {
                event,
                lane,
                result,
                source: id,
            })
        });
    }

    fn note_end(&mut self, ended: Result<EndedWork, tokio::task::JoinError>) {
        match ended {
            Ok(EndedWork::Run(run)) => self.note_run(run),
            Ok(EndedWork::Publication { attempt, result }) => self.note_publication(attempt, &result),
            // Neither panics nor is aborted: a panic was caught above.
            Err(_) => {}
        }
    }

    fn note_publication(&mut self, attempt: Attempt, result: &Result<Publication, PublicationFailure>) {
        self.lane(Lane::Heavy).is_running = false;
        let next = self.state.finish_publication(attempt, result, self.clock.now());
        match next {
            Next::Nothing => {}
            Next::AtOnce => self.queue_publication(0),
            Next::After(delay) => self.retry_publication_after(Some(delay)),
        }
        // Whoever is answered finds this in the status.
        self.tell();
        let published = result.as_ref().map(|_| ()).map_err(|failure| *failure);
        for waiter in std::mem::take(&mut self.awaiting) {
            if attempt.covers(waiter.request) || next == Next::Nothing {
                (waiter.answer)(published);
            } else {
                self.awaiting.push(waiter);
            }
        }
    }

    fn note_run(&mut self, ended: EndedRun) {
        let EndedRun {
            event,
            lane,
            result,
            source,
        } = ended;
        self.lane(lane).is_running = false;
        // A sleep during the run is over, and moves nothing that is set from here on.
        self.note_sleep();
        let now = self.clock.now();
        let Finish { request, savings } = self.state.finish(source, &result, now);
        if let Some(job) = savings {
            self.timers.remove(&job.source);
            self.queue(job, Trigger::Dependency, None);
        }
        self.tell();
        let changes = self.state.publications().state().dirty_generation;
        events::end_run(event, &result, request.map(|_| changes));
        // One that failed and is about to be tried again has this too.
        if request.is_some() && self.publication_due.is_none() {
            self.queue_publication(PATIENCE);
        }
        self.schedule_next(source, &result, now);
        self.release(source, Some(Ran { request }));
    }

    fn schedule_next(&mut self, source: SourceId, result: &RunResult, now: Timestamp) {
        if self.collecting == Collecting::OnDemand || self.closing.is_cancelled() {
            return;
        }
        let due_in = self.next_delay(source, result);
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
    fn next_delay(&mut self, source: SourceId, result: &RunResult) -> Duration {
        let cadence = source.definition().cadence;
        let has_failed = match result {
            Ok(report) => report.has_to_back_off,
            Err(RunFailure::Failed(_) | RunFailure::TimedOut) => is_quota(source),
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

    /// Answers whoever waits for the source, once the report has what a run changed. The state that says so is told first,
    /// so that a client which is told of the end finds it in the status.
    fn release(&mut self, source: SourceId, ran: Option<Ran>) {
        self.tell();
        for waiter in self.waiting.remove(&source).unwrap_or_default() {
            let entry = self.state.entry(source);
            let uncollected = match ran {
                Some(_) => Uncollected::of_run(&entry),
                None => Some(Uncollected::NotAdmitted),
            };
            let ended = Ended { entry, uncollected };
            match ran.and_then(|ran| ran.request) {
                Some(request) => self.awaiting.push(AwaitsPublication {
                    request,
                    answer: Box::new(|published| drop(waiter.send(published.map(|()| ended)))),
                }),
                None => drop(waiter.send(Ok(ended))),
            }
        }
    }

    async fn detect_all(&mut self, trigger: Trigger) {
        let ids: Vec<SourceId> = self.ids().collect();
        for id in ids {
            self.detect(id, trigger).await;
        }
    }

    /// Looks for the input of a source. It finds nothing out once the engine stops.
    async fn find(&mut self, id: SourceId) -> Option<Detection> {
        let source = Arc::clone(self.source(id)?);
        let detecting = tokio::task::spawn_blocking(move || source.detect());
        tokio::select! {
            biased;
            () = self.stopping.cancelled() => None,
            detected = detecting => Some(detected.unwrap_or_else(|_| {
                report::source_failed(id, "detection-panicked");
                Detection::of(false)
            })),
        }
    }

    /// Looks for the input of a source, and queues the source when it has one.
    async fn detect(&mut self, id: SourceId, trigger: Trigger) {
        let Some(detection) = self.find(id).await else {
            return;
        };
        self.state.detect(id, &detection, self.clock.now());
        self.tell();
        if detection.is_detected() {
            self.admit(id, trigger, None);
        } else {
            self.timers.remove(&id);
        }
    }

    /// The runs were told to stop with the schedule. A publication goes on to its end, and whoever waits for it is told.
    /// What it leaves is published by the next start.
    async fn stop(&mut self) {
        self.timers.clear();
        self.waiting.clear();
        while let Some(ended) = self.runs.join_next().await {
            self.note_end(ended);
        }
        self.awaiting.clear();
        let now = self.clock.now();
        for lane in Lane::ALL {
            while let Some(queued) = self.lane(lane).queue.pop_front() {
                if let Queued::Run(run) = queued {
                    self.state.withdraw(run.job, now);
                }
            }
        }
        self.state.withdraw_publication(now);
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
