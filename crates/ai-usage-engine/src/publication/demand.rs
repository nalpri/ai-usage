//! What is asked of publications, how the last ones ended, and what follows. It holds no timer and publishes nothing.
//!
//! A change of what is stored and a request of somebody are both numbered. A publication covers those that came before
//! it began, whoever asked for it, so nothing is published twice for two changes that came together.

use std::time::Duration;

use ai_usage_control::output::Publication;
use ai_usage_control::source_control::{PublicationOutcome, PublicationState};
use jiff::Timestamp;

use super::PublicationFailure;

/// A publication that failed is tried again by itself after so long, then after twice as long each time.
const FIRST_RETRY: Duration = Duration::from_secs(1);
/// Then it is tried again when something changes, or somebody asks.
const RETRIES: u32 = 6;
/// The longest publication that a status can tell, in milliseconds.
const LONGEST_PUBLICATION: u64 = 24 * 60 * 60 * 1000;

/// How the publication at the start of the engine ended.
#[derive(Clone, Debug)]
pub(crate) enum FirstPublication {
    Published(Publication),
    Failed {
        failure: PublicationFailure,
        /// The report of an engine before this one, which readers still get.
        served: Option<Publication>,
    },
}

/// What a publication that begins covers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Attempt {
    /// The last change and the last request.
    pub(crate) changes: u64,
    pub(crate) requests: u64,
    since: Timestamp,
}

impl Attempt {
    /// Whether the publication answers this request.
    pub(crate) fn covers(self, request: u64) -> bool {
        request <= self.requests
    }
}

/// What follows a publication that ended.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Next {
    /// Nobody waits for another one, or none would end otherwise before something changes.
    Nothing,
    AtOnce,
    After(Duration),
}

/// What is missing in the report that is served.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Owed {
    /// It has every change, and answers every request.
    Nothing,
    /// The one that is being made has the rest. It answers this request, which is the last one.
    Running(u64),
    Publication,
}

/// What is owed, and what was published last.
pub(crate) struct Publications {
    state: PublicationState,
    /// The last request that the one which is being made answers.
    running: Option<u64>,
    /// Somebody asked since the last one began, and is not to wait for more changes.
    has_request: bool,
    /// How many times in a row it failed for a reason that may pass.
    failures: u32,
}

impl Publications {
    /// Nothing was asked of this engine yet, whatever was published before it.
    pub(crate) fn new(first: FirstPublication) -> Self {
        let (served, failure) = match first {
            FirstPublication::Published(publication) => (Some(publication), None),
            FirstPublication::Failed { failure, served } => (served, Some(failure)),
        };
        let (last_published_at, revision) = served
            .map(|publication| (publication.published_at, publication.revision))
            .unzip();
        // One that failed left everything to the next one, as a change would.
        let owed = u64::from(failure.is_some());
        let state = PublicationState {
            acknowledged_request_generation: 0,
            dirty: false,
            dirty_generation: owed,
            last_duration_ms: None,
            last_failure: failure.and_then(PublicationFailure::told).map(str::to_owned),
            last_outcome: if failure.is_some() {
                PublicationOutcome::Failed
            } else {
                PublicationOutcome::NotRun
            },
            last_published_at,
            pending_demand: false,
            published_generation: 0,
            queued: false,
            requested_generation: owed,
            revision,
            rtk_completed_generation: 0,
            rtk_required_generation: 0,
            running: false,
        };
        let mut publications = Self {
            state,
            running: None,
            has_request: false,
            failures: u32::from(failure == Some(PublicationFailure::Failed)),
        };
        publications.compare();
        publications
    }

    pub(crate) fn state(&self) -> &PublicationState {
        &self.state
    }

    /// A new name is a request and no change, so a report without it is not only one without a change.
    pub(crate) fn owed(&self) -> Owed {
        let last = self.state.requested_generation;
        if !self.state.pending_demand {
            Owed::Nothing
        } else if self.running == Some(last) {
            Owed::Running(last)
        } else {
            Owed::Publication
        }
    }

    /// Whether whoever asked waits for a publication that did not begin.
    pub(crate) fn has_request(&self) -> bool {
        self.has_request
    }

    /// Notes that the report may say something else now, and returns the number of that change as a request.
    pub(crate) fn note_change(&mut self) -> u64 {
        self.state.dirty_generation += 1;
        self.state.requested_generation += 1;
        self.compare();
        self.state.requested_generation
    }

    /// What changed last is not to be published before it was asked what RTK saved there.
    pub(crate) fn require_savings(&mut self) {
        self.state.rtk_required_generation = self.state.dirty_generation;
    }

    pub(crate) fn awaits_savings(&self) -> bool {
        self.state.rtk_required_generation > self.state.rtk_completed_generation
    }

    /// Notes that RTK was asked, whatever it said. Returns the last request when it waited for that.
    pub(crate) fn note_savings(&mut self) -> Option<u64> {
        let has_waited = self.awaits_savings();
        self.state.rtk_completed_generation = self.state.rtk_required_generation;
        (has_waited && self.state.pending_demand).then_some(self.state.requested_generation)
    }

    /// Notes that somebody asked for a publication, and returns the number of the request.
    pub(crate) fn note_request(&mut self) -> u64 {
        self.has_request = true;
        self.state.requested_generation += 1;
        self.compare();
        self.state.requested_generation
    }

    /// Queues a publication. `false` when one is queued, or runs: its end tells whether another one has to follow.
    pub(crate) fn queue(&mut self) -> bool {
        let is_free = !self.state.queued && !self.state.running && self.state.pending_demand;
        self.state.queued |= is_free;
        is_free
    }

    /// Takes a queued one back that will never have its turn.
    pub(crate) fn withdraw(&mut self) {
        self.state.queued = false;
    }

    pub(crate) fn start(&mut self, now: Timestamp) -> Attempt {
        self.state.queued = false;
        self.state.running = true;
        self.has_request = false;
        self.running = Some(self.state.requested_generation);
        Attempt {
            changes: self.state.dirty_generation,
            requests: self.state.requested_generation,
            since: now,
        }
    }

    pub(crate) fn finish(
        &mut self,
        attempt: Attempt,
        result: &Result<Publication, PublicationFailure>,
        now: Timestamp,
    ) -> Next {
        let took = Duration::try_from(now.duration_since(attempt.since)).unwrap_or_default();
        self.running = None;
        let state = &mut self.state;
        state.running = false;
        state.last_duration_ms = Some(
            u64::try_from(took.as_millis())
                .unwrap_or(u64::MAX)
                .min(LONGEST_PUBLICATION),
        );
        match result {
            Ok(publication) => {
                state.published_generation = state.published_generation.max(attempt.changes);
                state.acknowledged_request_generation = state.acknowledged_request_generation.max(attempt.requests);
                state.last_failure = None;
                state.last_outcome = PublicationOutcome::Success;
                state.last_published_at = Some(publication.published_at.clone());
                state.revision = Some(publication.revision.clone());
                self.failures = 0;
                self.compare();
                if self.state.pending_demand {
                    Next::AtOnce
                } else {
                    Next::Nothing
                }
            }
            Err(failure) => {
                state.last_failure = failure.told().map(str::to_owned);
                state.last_outcome = PublicationOutcome::Failed;
                let has_changed = state.requested_generation > attempt.requests;
                match failure {
                    PublicationFailure::TooLarge => self.failures = 0,
                    PublicationFailure::Failed => self.failures = self.failures.saturating_add(1),
                }
                if self.has_request || (*failure == PublicationFailure::TooLarge && has_changed) {
                    Next::AtOnce
                } else {
                    self.retry_after().map_or(Next::Nothing, Next::After)
                }
            }
        }
    }

    /// How long after its last failure the publication is tried again, though nobody asks.
    pub(crate) fn retry_after(&self) -> Option<Duration> {
        let has_a_try_left = (1..=RETRIES).contains(&self.failures);
        has_a_try_left.then(|| FIRST_RETRY * (1 << (self.failures - 1)))
    }

    fn compare(&mut self) {
        let state = &mut self.state;
        state.dirty = state.dirty_generation > state.published_generation;
        state.pending_demand = state.dirty || state.requested_generation > state.acknowledged_request_generation;
    }
}

#[cfg(test)]
impl Publications {
    /// The state of an engine that has just published.
    pub(crate) fn after_a_start() -> Self {
        Self::new(FirstPublication::Published(tests::publication()))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use ai_usage_control::identity::PublicationRevision;

    use super::*;

    const NOW: Timestamp = Timestamp::constant(1_784_109_600, 0);

    pub(crate) fn publication() -> Publication {
        Publication {
            published_at: NOW.into(),
            revision: PublicationRevision::parse("0b9c1a52-6d3e-4f70-8a91-b2c3d4e5f601").unwrap(),
        }
    }

    fn attempt(publications: &mut Publications, result: &Result<Publication, PublicationFailure>) -> Next {
        assert!(publications.queue());
        let attempt = publications.start(NOW);
        publications.finish(attempt, result, NOW)
    }

    #[test]
    fn changes_that_came_together_are_published_once() {
        let mut publications = Publications::after_a_start();
        assert!(!publications.state().pending_demand);
        assert!(!publications.queue());
        publications.note_change();
        let last = publications.note_change();
        assert!(publications.state().dirty);
        assert!(publications.queue());
        assert!(!publications.queue());
        let first = publications.start(NOW);
        assert!(first.covers(last));
        // This one came too late to be part of it.
        let late = publications.note_change();
        assert!(!first.covers(late));
        assert!(!publications.queue());
        let next = publications.finish(first, &Ok(publication()), NOW);
        assert_eq!(next, Next::AtOnce);
        assert!(publications.state().dirty);
        assert_eq!(attempt(&mut publications, &Ok(publication())), Next::Nothing);
        assert!(!publications.state().pending_demand);
    }

    #[test]
    fn a_failure_that_may_pass_is_tried_again_six_times() {
        let mut publications = Publications::after_a_start();
        publications.note_change();
        for seconds in [1, 2, 4, 8, 16, 32] {
            assert_eq!(
                attempt(&mut publications, &Err(PublicationFailure::Failed)),
                Next::After(Duration::from_secs(seconds))
            );
        }
        assert_eq!(
            attempt(&mut publications, &Err(PublicationFailure::Failed)),
            Next::Nothing
        );
        assert!(publications.state().pending_demand);
        assert_eq!(publications.state().last_outcome, PublicationOutcome::Failed);
        assert_eq!(publications.state().revision, Some(publication().revision));
        // A success gives the tries back.
        assert_eq!(attempt(&mut publications, &Ok(publication())), Next::Nothing);
        publications.note_change();
        assert_eq!(
            attempt(&mut publications, &Err(PublicationFailure::Failed)),
            Next::After(Duration::from_secs(1))
        );
    }

    #[test]
    fn a_report_that_is_too_large_waits_for_a_change() {
        let mut publications = Publications::after_a_start();
        publications.note_change();
        assert_eq!(
            attempt(&mut publications, &Err(PublicationFailure::TooLarge)),
            Next::Nothing
        );
        assert!(publications.state().dirty);
        let reason = PublicationFailure::TooLarge.told().map(str::to_owned);
        assert!(reason.is_some());
        assert_eq!(publications.state().last_failure, reason);
        // What changed while it was made may have made it small enough.
        assert!(publications.queue());
        let running = publications.start(NOW);
        publications.note_change();
        let next = publications.finish(running, &Err(PublicationFailure::TooLarge), NOW);
        assert_eq!(next, Next::AtOnce);
        assert_eq!(attempt(&mut publications, &Ok(publication())), Next::Nothing);
        assert_eq!(publications.state().last_failure, None);
    }

    #[test]
    fn a_report_lacks_what_no_publication_had_that_ended_well() {
        for note in [Publications::note_request, Publications::note_change] {
            let mut publications = Publications::after_a_start();
            assert_eq!(publications.owed(), Owed::Nothing);
            let first = note(&mut publications);
            assert_eq!(publications.owed(), Owed::Publication);
            assert!(publications.queue());
            let running = publications.start(NOW);
            assert_eq!(publications.owed(), Owed::Running(first));
            // This one came too late for it.
            note(&mut publications);
            assert_eq!(publications.owed(), Owed::Publication);
            publications.finish(running, &Ok(publication()), NOW);
            for failure in [PublicationFailure::TooLarge, PublicationFailure::Failed] {
                attempt(&mut publications, &Err(failure));
                assert_eq!(publications.owed(), Owed::Publication);
                let served = Some(publication());
                let started = Publications::new(FirstPublication::Failed { failure, served });
                assert_eq!(started.owed(), Owed::Publication);
            }
            attempt(&mut publications, &Ok(publication()));
            assert_eq!(publications.owed(), Owed::Nothing);
        }
    }

    #[test]
    fn whoever_asks_while_one_fails_gets_the_next_one_at_once() {
        let mut publications = Publications::after_a_start();
        publications.note_request();
        assert!(publications.has_request());
        assert!(publications.queue());
        let running = publications.start(NOW);
        assert!(!publications.has_request());
        publications.note_request();
        let next = publications.finish(running, &Err(PublicationFailure::Failed), NOW);
        assert_eq!(next, Next::AtOnce);
    }

    #[test]
    fn an_engine_whose_first_publication_failed_owes_one() {
        let first = |failure| FirstPublication::Failed {
            failure,
            served: Some(publication()),
        };
        let mut publications = Publications::new(first(PublicationFailure::Failed));
        assert_eq!(publications.state().last_outcome, PublicationOutcome::Failed);
        assert_eq!(publications.state().revision, Some(publication().revision));
        assert!(publications.state().pending_demand);
        assert_eq!(publications.retry_after(), Some(Duration::from_secs(1)));
        assert_eq!(attempt(&mut publications, &Ok(publication())), Next::Nothing);

        let publications = Publications::new(first(PublicationFailure::TooLarge));
        assert!(publications.state().dirty);
        assert_eq!(publications.retry_after(), None);
    }
}
