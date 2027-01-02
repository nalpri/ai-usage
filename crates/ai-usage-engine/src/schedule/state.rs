//! What the schedule knows of each source and of the publications, and the only ways in which that changes. It holds no
//! timer and starts nothing.
//!
//! The policy of a source, its detection, how its last run ended and what it does now are apart, because each changes on
//! its own: a source can be running and disabled, or detected and failing.

use std::time::Duration;

use ai_usage_config::catalogue::{SourceGroup, SourceId};
use ai_usage_config::sections::source_policies::SourcePolicies;
use ai_usage_control::bounds::{MESSAGE, PORTABLE_ROWS};
use ai_usage_control::identity::{InstanceId, Instant};
use ai_usage_control::output::Publication;
use ai_usage_control::source_control::{
    Availability, LONGEST_QUEUE_DELAY, LastOutcome, Lifecycle, Policy, Progress, Reason, ReasonCode, Snapshot,
    SourceEntry, WARNINGS_OF_A_SOURCE, Warning,
};
use jiff::Timestamp;

use crate::publication::PublicationFailure;
use crate::publication::demand::{Attempt, Next, Publications};
use crate::sources::{Detection, RunFailure, RunResult};

/// The longest run that a status can tell, in milliseconds.
const LONGEST_RUN: u64 = 24 * 60 * 60 * 1000;

pub(crate) struct State {
    generated_at: Timestamp,
    generation: u64,
    instance_id: InstanceId,
    publications: Publications,
    queue_depth: u64,
    sources: Vec<SourceState>,
}

struct SourceState {
    id: SourceId,
    availability: Availability,
    is_enabled: bool,
    phase: JobPhase,
    /// Counts the changes of the policy, so that a job queued before one is known.
    policy_revision: u64,
    reason: Reason,
    last_outcome: LastOutcome,
    last_started_at: Option<Instant>,
    last_finished_at: Option<Instant>,
    last_success_at: Option<Instant>,
    next_due_at: Option<Instant>,
    duration_ms: Option<u64>,
    queue_delay_ms: Option<u64>,
    input_count: Option<u64>,
    output_count: Option<u64>,
    progress: Option<Progress>,
    warnings: Vec<Warning>,
}

/// A source has one job at most: queued until it starts, then running until it ends.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum JobPhase {
    None,
    Queued,
    Running { since: Timestamp },
}

/// The right to run a source once.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Job {
    pub(crate) source: SourceId,
    policy_revision: u64,
    queued_at: Timestamp,
}

impl Job {
    /// How long it waited for its turn, in milliseconds.
    pub(crate) fn queue_delay(self, now: Timestamp) -> u64 {
        queue_delay(self.queued_at, now)
    }
}

/// What became of a queued job when its turn came.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Start {
    Run,
    /// It must not run. The policy changed twice meanwhile when there is another job, which has to be queued.
    Skip {
        again: Option<Job>,
    },
}

/// What follows a run that ended.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct Finish {
    /// The number of the publication request that whoever waits for the run waits for too.
    pub(crate) request: Option<u64>,
    /// The Sessions changed, so RTK is asked what it saved there. This job has to be queued.
    pub(crate) savings: Option<Job>,
}

impl State {
    /// Nobody looked for the input of a source yet.
    pub(crate) fn new(
        instance_id: InstanceId,
        policies: &SourcePolicies,
        publications: Publications,
        now: Timestamp,
    ) -> Self {
        let source = |id: SourceId| {
            let is_enabled = policies.is_enabled(id);
            let reason = if is_enabled {
                told(ReasonCode::InputMissing, "Source detection has not completed.")
            } else {
                disabled()
            };
            SourceState {
                id,
                availability: Availability::NotDetected,
                is_enabled,
                phase: JobPhase::None,
                policy_revision: 0,
                reason,
                last_outcome: LastOutcome::NotRun,
                last_started_at: None,
                last_finished_at: None,
                last_success_at: None,
                next_due_at: None,
                duration_ms: None,
                queue_delay_ms: None,
                input_count: None,
                output_count: None,
                progress: None,
                warnings: Vec::new(),
            }
        };
        Self {
            generated_at: now,
            generation: 0,
            instance_id,
            publications,
            queue_depth: 0,
            sources: SourceId::ALL.into_iter().map(source).collect(),
        }
    }

    pub(crate) fn snapshot(&self) -> Snapshot {
        let is_running = |source: &&SourceState| matches!(source.phase, JobPhase::Running { .. });
        Snapshot {
            generated_at: self.generated_at.into(),
            generation: self.generation,
            instance_id: self.instance_id.clone(),
            publication: self.publications.state().clone(),
            queue_depth: self.queue_depth,
            running_count: u64::try_from(self.sources.iter().filter(is_running).count()).unwrap_or(u64::MAX),
            sources: self.sources.iter().map(SourceState::entry).collect(),
        }
    }

    pub(crate) fn entry(&self, id: SourceId) -> SourceEntry {
        self.source(id).entry()
    }

    /// Whether the source has a job, queued or running.
    pub(crate) fn is_busy(&self, id: SourceId) -> bool {
        self.source(id).phase != JobPhase::None
    }

    /// Whether a job of the source would run.
    pub(crate) fn is_eligible(&self, id: SourceId) -> bool {
        self.source(id).is_eligible()
    }

    /// Notes whether there is something to collect. `false` takes the next cadence away.
    pub(crate) fn detect(&mut self, id: SourceId, detection: &Detection, now: Timestamp) {
        let source = self.source_mut(id);
        source.availability = detection.availability;
        if source.is_enabled {
            source.reason = detection.reason.clone();
        }
        if detection.availability != Availability::Detected {
            source.next_due_at = None;
        }
        self.changed(now);
    }

    /// Whether Sessions changed of which RTK is still to be asked. No report shows them without its answer, whoever asks
    /// for one.
    pub(crate) fn holds_publication(&self) -> bool {
        self.publications.awaits_savings()
            && self.is_eligible(SourceId::RtkSavings)
            && self.is_busy(SourceId::RtkSavings)
    }

    /// Queues a job, unless the source has one or must not run.
    pub(crate) fn admit(&mut self, id: SourceId, now: Timestamp) -> Option<Job> {
        let job = self.enqueue(id, now)?;
        self.changed(now);
        Some(job)
    }

    /// The same as a part of another step.
    fn enqueue(&mut self, id: SourceId, now: Timestamp) -> Option<Job> {
        let source = self.source_mut(id);
        if !source.is_eligible() || source.phase != JobPhase::None {
            return None;
        }
        source.phase = JobPhase::Queued;
        source.next_due_at = None;
        source.reason = none();
        let policy_revision = source.policy_revision;
        self.queue_depth += 1;
        Some(Job {
            source: id,
            policy_revision,
            queued_at: now,
        })
    }

    /// The turn of a queued job. The source may have been disabled, or lost its input, since it was queued.
    pub(crate) fn start(&mut self, job: Job, now: Timestamp) -> Start {
        self.queue_depth = self.queue_depth.saturating_sub(1);
        let source = self.source_mut(job.source);
        let is_stale = source.policy_revision != job.policy_revision;
        if !source.is_eligible() || is_stale {
            source.phase = JobPhase::None;
            source.last_outcome = LastOutcome::Skipped;
            if !source.is_enabled {
                source.reason = disabled();
            } else if source.is_eligible() {
                source.reason = told(ReasonCode::StalePolicy, "A stale queued job was skipped.");
            }
            let again = if is_stale { self.enqueue(job.source, now) } else { None };
            self.changed(now);
            return Start::Skip { again };
        }
        source.phase = JobPhase::Running { since: now };
        source.last_started_at = Some(now.into());
        source.queue_delay_ms = Some(job.queue_delay(now));
        source.reason = none();
        source.warnings = Vec::new();
        source.progress = None;
        self.changed(now);
        Start::Run
    }

    /// Takes a job back that will never have its turn, because the engine ends.
    pub(crate) fn withdraw(&mut self, job: Job, now: Timestamp) {
        self.queue_depth = self.queue_depth.saturating_sub(1);
        self.source_mut(job.source).phase = JobPhase::None;
        self.changed(now);
    }

    pub(crate) fn progress(&mut self, id: SourceId, progress: Progress, now: Timestamp) {
        let source = self.source_mut(id);
        if matches!(source.phase, JobPhase::Running { .. }) {
            source.progress = Some(Progress {
                completed: progress.completed.map(told_count),
                total: progress.total.map(told_count),
                ..progress
            });
            self.changed(now);
        }
    }

    /// Notes how a run ended. When it changed what is stored, that asks for a publication.
    ///
    /// The sources of Sessions and RTK run one after the other, so no Session changes while RTK is asked.
    pub(crate) fn finish(&mut self, id: SourceId, result: &RunResult, now: Timestamp) -> Finish {
        let has_changed = result.as_ref().is_ok_and(|report| report.has_changed);
        let mut request = has_changed.then(|| self.publications.note_change());
        // A machine that was seen in another hour has no other Sessions.
        let has_other_facts = result
            .as_ref()
            .is_ok_and(|report| report.has_changed && report.has_stored)
            && matches!(id.definition().group, SourceGroup::Sessions { .. });
        let needs_savings = has_other_facts && self.is_eligible(SourceId::RtkSavings);
        if needs_savings {
            self.publications.require_savings();
        }
        if id == SourceId::RtkSavings {
            let awaited = self.publications.note_savings();
            request = request.or(awaited);
        }
        let source = self.source_mut(id);
        if let JobPhase::Running { since } = source.phase {
            source.duration_ms = Some(milliseconds(since, now).min(LONGEST_RUN));
        }
        source.phase = JobPhase::None;
        source.progress = None;
        source.last_finished_at = Some(now.into());
        let after_run = if source.is_enabled { none() } else { disabled() };
        (source.last_outcome, source.reason) = match result {
            Ok(report) => {
                source.input_count = Some(told_count(report.input_count));
                source.output_count = Some(told_count(report.output_count));
                source.warnings = report.warnings.iter().take(WARNINGS_OF_A_SOURCE).map(shown).collect();
                let reason = if let Some((code, message)) = report.unavailable {
                    source.availability = Availability::NotDetected;
                    told(code, message)
                } else {
                    source.last_success_at = Some(now.into());
                    after_run
                };
                (report.outcome(), reason)
            }
            Err(RunFailure::Unavailable(code, message)) => {
                source.availability = Availability::NotDetected;
                source.input_count = Some(0);
                source.output_count = Some(0);
                (LastOutcome::Skipped, told(*code, message))
            }
            // It sends the person to the settings, and not to a run that failed.
            Err(RunFailure::Misconfigured(_)) => {
                (LastOutcome::Failed, Detection::reason_for(Availability::Misconfigured))
            }
            Err(RunFailure::Failed(_)) => {
                let message = "The source run failed; previously stored data was preserved.";
                (LastOutcome::Failed, told(ReasonCode::RunFailed, message))
            }
            Err(RunFailure::TimedOut) => {
                let message = "The source run timed out; previously stored data was preserved.";
                (LastOutcome::TimedOut, told(ReasonCode::TimedOut, message))
            }
            Err(RunFailure::Stopped) => {
                let message = "The usage engine is stopping.";
                (LastOutcome::Skipped, told(ReasonCode::ShuttingDown, message))
            }
        };
        // No state is told in which RTK has to be asked and is not queued.
        let savings = if needs_savings {
            self.enqueue(SourceId::RtkSavings, now)
        } else {
            None
        };
        self.changed(now);
        Finish { request, savings }
    }

    /// Says when the source is due next. `false` when it is not to be collected by itself.
    pub(crate) fn schedule(&mut self, id: SourceId, due_at: Timestamp, now: Timestamp) -> bool {
        let source = self.source_mut(id);
        if !source.is_eligible() || source.phase != JobPhase::None {
            return false;
        }
        source.next_due_at = Some(due_at.into());
        self.changed(now);
        true
    }

    /// Follows the policy the operator set. A running job of a disabled source goes on to its end. `false` when the
    /// policy was that already.
    pub(crate) fn set_enabled(&mut self, id: SourceId, is_enabled: bool, now: Timestamp) -> bool {
        let source = self.source_mut(id);
        if source.is_enabled == is_enabled {
            return false;
        }
        source.is_enabled = is_enabled;
        source.policy_revision += 1;
        if is_enabled {
            source.reason = Detection::reason_for(source.availability);
        } else {
            source.reason = disabled();
            source.next_due_at = None;
        }
        self.changed(now);
        true
    }

    pub(crate) fn publications(&self) -> &Publications {
        &self.publications
    }

    /// Somebody asks for a publication. Returns the number of the request.
    pub(crate) fn note_request(&mut self, now: Timestamp) -> u64 {
        let request = self.publications.note_request();
        self.changed(now);
        request
    }

    /// Queues a publication, unless there is one or none is owed.
    pub(crate) fn admit_publication(&mut self, now: Timestamp) -> bool {
        let is_queued = self.publications.queue();
        if is_queued {
            self.queue_depth += 1;
            self.changed(now);
        }
        is_queued
    }

    pub(crate) fn start_publication(&mut self, now: Timestamp) -> Attempt {
        self.queue_depth = self.queue_depth.saturating_sub(1);
        let attempt = self.publications.start(now);
        self.changed(now);
        attempt
    }

    /// Takes the queued publication back, because the engine stops.
    pub(crate) fn withdraw_publication(&mut self, now: Timestamp) {
        if self.publications.state().queued {
            self.queue_depth = self.queue_depth.saturating_sub(1);
            self.publications.withdraw();
            self.changed(now);
        }
    }

    pub(crate) fn finish_publication(
        &mut self,
        attempt: Attempt,
        result: &Result<Publication, PublicationFailure>,
        now: Timestamp,
    ) -> Next {
        let next = self.publications.finish(attempt, result, now);
        self.changed(now);
        next
    }

    fn changed(&mut self, now: Timestamp) {
        self.generation += 1;
        self.generated_at = now;
    }

    /// `sources` has one entry for each identifier, in the order of the catalogue.
    fn source(&self, id: SourceId) -> &SourceState {
        &self.sources[position(id)]
    }

    fn source_mut(&mut self, id: SourceId) -> &mut SourceState {
        &mut self.sources[position(id)]
    }
}

/// The largest count that a status can tell stands for every larger one. No client reads a status with another.
fn told_count(count: u64) -> u64 {
    count.min(PORTABLE_ROWS)
}

/// A status with a longer message is one that no client reads.
fn shown(warning: &Warning) -> Warning {
    let mut shown = warning.clone();
    if let Some(message) = &mut shown.message {
        message.truncate(message.floor_char_boundary(MESSAGE));
    }
    shown
}

fn position(id: SourceId) -> usize {
    SourceId::ALL.into_iter().take_while(|source| *source != id).count()
}

impl SourceState {
    fn is_eligible(&self) -> bool {
        self.is_enabled && self.availability == Availability::Detected
    }

    /// A queued job shows as such only while it leads to a run.
    fn lifecycle(&self) -> Lifecycle {
        match self.phase {
            JobPhase::Running { .. } if self.is_enabled => Lifecycle::Running,
            JobPhase::Running { .. } => Lifecycle::Pausing,
            JobPhase::None | JobPhase::Queued if !self.is_eligible() => Lifecycle::Dormant,
            JobPhase::Queued => Lifecycle::Queued,
            JobPhase::None => Lifecycle::Scheduled,
        }
    }

    fn entry(&self) -> SourceEntry {
        SourceEntry {
            id: self.id,
            policy: if self.is_enabled {
                Policy::Enabled
            } else {
                Policy::Disabled
            },
            availability: self.availability,
            lifecycle: self.lifecycle(),
            reason: self.reason.clone(),
            last_outcome: self.last_outcome,
            last_started_at: self.last_started_at.clone(),
            last_finished_at: self.last_finished_at.clone(),
            last_success_at: self.last_success_at.clone(),
            next_due_at: self.next_due_at.clone(),
            duration_ms: self.duration_ms,
            queue_delay_ms: self.queue_delay_ms,
            input_count: self.input_count,
            output_count: self.output_count,
            progress: self.progress.clone(),
            warnings: self.warnings.clone(),
        }
    }
}

/// How long something waited for its turn, in milliseconds, up to what a status can tell.
pub(crate) fn queue_delay(queued_at: Timestamp, now: Timestamp) -> u64 {
    milliseconds(queued_at, now).min(LONGEST_QUEUE_DELAY)
}

/// The time between two dates, by the clock that gave them. None passed when it was set back.
fn milliseconds(from: Timestamp, to: Timestamp) -> u64 {
    let passed = Duration::try_from(to.duration_since(from)).unwrap_or_default();
    u64::try_from(passed.as_millis()).unwrap_or(u64::MAX)
}

fn none() -> Reason {
    Reason {
        code: ReasonCode::None,
        message: None,
    }
}

fn disabled() -> Reason {
    told(ReasonCode::PolicyDisabled, "Collection is disabled.")
}

fn told(code: ReasonCode, message: &str) -> Reason {
    Reason {
        code,
        message: Some(message.to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use ai_usage_control::document::Document as _;
    use ai_usage_platform::event_log::Cause;

    use super::*;
    use crate::events;
    use crate::sources::RunReport;

    const SOURCE: SourceId = SourceId::ClaudeUsageLimits;

    fn at(second: i64) -> Timestamp {
        Timestamp::from_second(1_800_000_000 + second).unwrap()
    }

    fn state() -> State {
        State::new(
            InstanceId::parse("engine-one").unwrap(),
            &SourcePolicies::default(),
            Publications::after_a_start(),
            at(0),
        )
    }

    fn detected() -> State {
        let mut state = state();
        state.detect(SOURCE, &Detection::of(true), at(1));
        state
    }

    fn queued() -> (State, Job) {
        let mut state = detected();
        let job = state.admit(SOURCE, at(2)).unwrap();
        (state, job)
    }

    fn running() -> State {
        let (mut state, job) = queued();
        assert_eq!(state.start(job, at(3)), Start::Run);
        state
    }

    fn finished(result: &RunResult) -> State {
        let mut state = running();
        state.finish(SOURCE, result, at(5));
        state
    }

    fn after(mut state: State, change: impl FnOnce(&mut State)) -> State {
        change(&mut state);
        state
    }

    /// Lifecycle, reason, last outcome, depth of the queue and whether it could run.
    type Told = (Lifecycle, ReasonCode, LastOutcome, u64, bool);

    fn told_of(state: &State) -> Told {
        let snapshot = state.snapshot();
        // A client reads every state there is.
        snapshot.to_json().unwrap();
        let entry = state.entry(SOURCE);
        assert_eq!(
            snapshot.running_count,
            u64::from(state.is_busy(SOURCE) && snapshot.queue_depth == 0)
        );
        (
            entry.lifecycle,
            entry.reason.code,
            entry.last_outcome,
            snapshot.queue_depth,
            state.is_eligible(SOURCE),
        )
    }

    #[test]
    fn each_change_leads_to_the_state_that_is_told() {
        use LastOutcome::{Failed, NotRun, Skipped, Success, TimedOut, Warning as Warned};
        use Lifecycle::{Dormant, Pausing, Queued, Running, Scheduled};
        let disable = |state: &mut State| assert!(state.set_enabled(SOURCE, false, at(9)));
        let warned = RunReport {
            warnings: vec![Warning {
                code: "provider-warning".to_owned(),
                message: None,
            }],
            ..RunReport::default()
        };
        let interrupted = RunReport {
            unavailable: Some((ReasonCode::InputMissing, "Not there any more.")),
            ..warned.clone()
        };
        for (name, state, expected) in [
            ("new", state(), (Dormant, ReasonCode::InputMissing, NotRun, 0, false)),
            (
                "not detected",
                after(detected(), |state| state.detect(SOURCE, &Detection::of(false), at(9))),
                (Dormant, ReasonCode::InputMissing, NotRun, 0, false),
            ),
            ("detected", detected(), (Scheduled, ReasonCode::None, NotRun, 0, true)),
            ("queued", queued().0, (Queued, ReasonCode::None, NotRun, 1, true)),
            (
                "disabled while it is queued",
                after(queued().0, disable),
                (Dormant, ReasonCode::PolicyDisabled, NotRun, 1, false),
            ),
            (
                "withdrawn",
                after(detected(), |state| {
                    let job = state.admit(SOURCE, at(2)).unwrap();
                    state.withdraw(job, at(9));
                }),
                (Scheduled, ReasonCode::None, NotRun, 0, true),
            ),
            ("running", running(), (Running, ReasonCode::None, NotRun, 0, true)),
            (
                "disabled while it runs",
                after(running(), disable),
                (Pausing, ReasonCode::PolicyDisabled, NotRun, 0, false),
            ),
            (
                "finished after it was disabled",
                after(running(), |state| {
                    disable(state);
                    state.finish(SOURCE, &Ok(RunReport::default()), at(10));
                }),
                (Dormant, ReasonCode::PolicyDisabled, Success, 0, false),
            ),
            (
                "success",
                finished(&Ok(RunReport::default())),
                (Scheduled, ReasonCode::None, Success, 0, true),
            ),
            (
                "warning",
                finished(&Ok(warned)),
                (Scheduled, ReasonCode::None, Warned, 0, true),
            ),
            (
                "input gone",
                finished(&Err(RunFailure::INPUT_GONE)),
                (Dormant, ReasonCode::RunUnavailable, Skipped, 0, false),
            ),
            (
                "input gone while it was read",
                finished(&Ok(interrupted)),
                (Dormant, ReasonCode::InputMissing, Skipped, 0, false),
            ),
            (
                "switched off",
                finished(&Err(RunFailure::Unavailable(ReasonCode::PolicyDisabled, "Not wanted."))),
                (Dormant, ReasonCode::PolicyDisabled, Skipped, 0, false),
            ),
            (
                "misconfigured",
                finished(&Err(RunFailure::Misconfigured(Cause::new("LocalHistoryError")))),
                (Scheduled, ReasonCode::Misconfigured, Failed, 0, true),
            ),
            (
                "failed",
                finished(&Err(RunFailure::Failed(events::panicked()))),
                (Scheduled, ReasonCode::RunFailed, Failed, 0, true),
            ),
            (
                "timed out",
                finished(&Err(RunFailure::TimedOut)),
                (Scheduled, ReasonCode::TimedOut, TimedOut, 0, true),
            ),
            (
                "stopped",
                finished(&Err(RunFailure::Stopped)),
                (Scheduled, ReasonCode::ShuttingDown, Skipped, 0, true),
            ),
        ] {
            assert_eq!(told_of(&state), expected, "{name}");
        }
    }

    #[test]
    fn a_source_tells_the_start_of_what_it_was_warned_of() {
        let warning = |code: usize, message: &str| Warning {
            code: format!("warning-{code}"),
            message: Some(message.to_owned()),
        };
        let long = "é".repeat(200);
        let warned = RunReport {
            warnings: (0..=WARNINGS_OF_A_SOURCE).map(|code| warning(code, &long)).collect(),
            ..RunReport::default()
        };
        let state = finished(&Ok(warned));
        state.snapshot().to_json().unwrap();
        let shown = "é".repeat(120);
        let expected: Vec<Warning> = (0..WARNINGS_OF_A_SOURCE).map(|code| warning(code, &shown)).collect();
        assert_eq!(state.entry(SOURCE).warnings, expected);
    }

    #[test]
    fn a_source_has_one_job_at_most_and_only_when_it_may_run() {
        assert_eq!(state().admit(SOURCE, at(9)), None);
        assert_eq!(queued().0.admit(SOURCE, at(9)), None);
        assert_eq!(running().admit(SOURCE, at(9)), None);
        assert!(
            finished(&Err(RunFailure::Failed(events::panicked())))
                .admit(SOURCE, at(9))
                .is_some()
        );
        let mut state = detected();
        state.set_enabled(SOURCE, false, at(9));
        assert_eq!(state.admit(SOURCE, at(9)), None);
        assert_eq!(state.admit(SourceId::ClaudeSessions, at(9)), None);
    }

    #[test]
    fn a_job_that_is_older_than_the_policy_does_not_run() {
        let (mut state, job) = queued();
        state.set_enabled(SOURCE, false, at(3));
        assert_eq!(state.start(job, at(4)), Start::Skip { again: None });
        assert_eq!(state.entry(SOURCE).last_outcome, LastOutcome::Skipped);
        assert_eq!(state.snapshot().queue_depth, 0);

        let (mut state, job) = queued();
        state.set_enabled(SOURCE, false, at(3));
        state.set_enabled(SOURCE, true, at(4));
        let Start::Skip { again: Some(again) } = state.start(job, at(5)) else {
            panic!("the job of the old policy ran");
        };
        assert_eq!(state.snapshot().queue_depth, 1);
        assert_eq!(state.start(again, at(6)), Start::Run);
    }

    #[test]
    fn a_step_that_queues_another_job_is_one_step() {
        let sessions = SourceId::CodexSessions;
        let mut state = state();
        for id in [sessions, SourceId::RtkSavings] {
            state.detect(id, &Detection::of(true), at(1));
        }
        let job = state.admit(sessions, at(2)).unwrap();
        assert_eq!(state.start(job, at(3)), Start::Run);
        let before = state.snapshot().generation;
        let changed = RunReport {
            has_changed: true,
            has_stored: true,
            ..RunReport::default()
        };
        let savings = state.finish(sessions, &Ok(changed), at(4)).savings.unwrap();
        assert_eq!(state.snapshot().generation, before + 1);
        assert!(state.holds_publication());
        // Nor is there one in between for a job of an older policy.
        state.set_enabled(SourceId::RtkSavings, false, at(5));
        assert!(!state.holds_publication());
        state.set_enabled(SourceId::RtkSavings, true, at(6));
        let before = state.snapshot().generation;
        assert!(matches!(state.start(savings, at(7)), Start::Skip { again: Some(_) }));
        assert_eq!(state.snapshot().generation, before + 1);
        assert!(state.holds_publication());
    }

    #[test]
    fn a_source_can_wait_for_longer_than_it_can_run() {
        // A machine can sleep for days while a source waits. A run is over long before that.
        let days = |days: i64| at(0) + jiff::SignedDuration::from_hours(24 * days);
        let (mut state, job) = queued();
        state.start(job, days(2));
        state.finish(SOURCE, &Ok(RunReport::default()), days(4));
        let entry = state.entry(SOURCE);
        assert_eq!(
            (entry.duration_ms, entry.queue_delay_ms),
            (Some(LONGEST_RUN), Some(2 * LONGEST_RUN - 2000))
        );
        let (mut state, job) = queued();
        state.start(job, days(50));
        assert_eq!(state.entry(SOURCE).queue_delay_ms, Some(LONGEST_QUEUE_DELAY));
    }

    #[test]
    fn a_run_leaves_its_times_and_counts_and_the_next_one_takes_the_warnings_away() {
        let report = RunReport {
            input_count: 2,
            output_count: 1,
            warnings: vec![Warning {
                code: "provider-warning".to_owned(),
                message: Some("No answer.".to_owned()),
            }],
            has_to_back_off: true,
            ..RunReport::default()
        };
        let mut state = finished(&Ok(report));
        assert!(state.schedule(SOURCE, at(305), at(5)));
        let entry = state.entry(SOURCE);
        assert_eq!(entry.last_started_at, Some(at(3).into()));
        assert_eq!(entry.last_finished_at, Some(at(5).into()));
        assert_eq!(entry.last_success_at, Some(at(5).into()));
        assert_eq!(entry.next_due_at, Some(at(305).into()));
        assert_eq!((entry.duration_ms, entry.queue_delay_ms), (Some(2000), Some(1000)));
        assert_eq!((entry.input_count, entry.output_count), (Some(2), Some(1)));
        assert_eq!(entry.warnings.len(), 1);

        let job = state.admit(SOURCE, at(305)).unwrap();
        assert_eq!(state.entry(SOURCE).next_due_at, None);
        assert_eq!(state.start(job, at(305)), Start::Run);
        assert_eq!(state.entry(SOURCE).warnings, []);
        state.finish(SOURCE, &Err(RunFailure::Failed(events::panicked())), at(100_000));
        let entry = state.entry(SOURCE);
        // A failure does not take the last success away, and no duration is longer than a status can tell.
        assert_eq!(entry.last_success_at, Some(at(5).into()));
        assert_eq!(entry.duration_ms, Some(86_400_000));
    }

    #[test]
    fn a_run_whose_input_went_away_still_tells_what_it_found() {
        let report = RunReport {
            input_count: 3,
            output_count: 2,
            warnings: vec![Warning {
                code: "provider-warning".to_owned(),
                message: None,
            }],
            unavailable: Some((ReasonCode::InputMissing, "Not there any more.")),
            ..RunReport::default()
        };
        let mut state = finished(&Ok(report));
        let entry = state.entry(SOURCE);
        assert_eq!(entry.availability, Availability::NotDetected);
        assert_eq!(entry.reason.message.as_deref(), Some("Not there any more."));
        assert_eq!((entry.input_count, entry.output_count), (Some(3), Some(2)));
        assert_eq!(entry.warnings.len(), 1);
        assert_eq!(entry.last_finished_at, Some(at(5).into()));
        assert_eq!(entry.last_success_at, None);
        // It is looked for again when somebody asks, and not at its cadence.
        assert!(!state.schedule(SOURCE, at(305), at(5)));
    }

    #[test]
    fn only_a_source_that_waits_has_a_next_time() {
        assert!(!state().schedule(SOURCE, at(9), at(9)));
        assert!(!queued().0.schedule(SOURCE, at(9), at(9)));
        assert!(!running().schedule(SOURCE, at(9), at(9)));
        let mut state = finished(&Ok(RunReport::default()));
        assert!(state.schedule(SOURCE, at(305), at(5)));
        state.set_enabled(SOURCE, false, at(6));
        assert_eq!(state.entry(SOURCE).next_due_at, None);
        assert!(!state.schedule(SOURCE, at(305), at(6)));
    }

    #[test]
    fn a_source_that_is_not_for_this_platform_never_says_that_it_ran() {
        let mut state = state();
        let unsupported = Detection {
            availability: Availability::Unsupported,
            reason: Detection::reason_for(Availability::Unsupported),
        };
        state.detect(SOURCE, &unsupported, at(1));
        assert_eq!(state.admit(SOURCE, at(2)), None);
        // Neither once somebody wanted it, or did not want it.
        for is_enabled in [false, true] {
            state.set_enabled(SOURCE, is_enabled, at(3));
            assert_eq!(state.admit(SOURCE, at(4)), None);
        }
        let entry = state.entry(SOURCE);
        assert_eq!(entry.availability, Availability::Unsupported);
        assert_eq!(entry.last_outcome, LastOutcome::NotRun);
        assert_eq!(
            entry.reason.message.as_deref(),
            Some("This source is not supported on the current platform.")
        );
    }

    #[test]
    fn progress_is_told_while_a_source_runs() {
        let progress = Progress {
            completed: Some(1),
            message: None,
            phase: ai_usage_control::source_control::ProgressPhase::Reading,
            total: Some(2),
        };
        let mut state = running();
        state.progress(SOURCE, progress.clone(), at(4));
        assert_eq!(state.entry(SOURCE).progress, Some(progress.clone()));
        state.finish(SOURCE, &Ok(RunReport::default()), at(5));
        state.progress(SOURCE, progress, at(6));
        assert_eq!(state.entry(SOURCE).progress, None);
    }
}
