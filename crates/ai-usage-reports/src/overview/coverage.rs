//! How many Sessions of an aggregate have no token counters. The Rust counterpart of `focused-report-coverage.ts`.

use std::collections::HashSet;

/// Counts the Sessions of one aggregate. A Codex Session that was forked from another says nothing of its usage because the
/// root of its campaign counts it, so it is not one of them when that root is in the same aggregate and has counters.
#[derive(Clone, Debug, Default)]
pub(crate) struct UnmeasuredCounter {
    /// Campaigns are named by their positions.
    measured_roots: HashSet<usize>,
    forks: Vec<usize>,
    unavailable: u64,
}

/// What the counter needs of a Session.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SessionFacts {
    pub(crate) campaign: usize,
    pub(crate) is_root: bool,
    pub(crate) is_usage_unavailable: bool,
    pub(crate) is_owned_by_root: bool,
}

impl UnmeasuredCounter {
    pub(crate) fn add(&mut self, session: SessionFacts) {
        if session.is_usage_unavailable {
            self.unavailable += 1;
            if session.is_owned_by_root && !session.is_root {
                self.forks.push(session.campaign);
            }
        } else if session.is_root {
            self.measured_roots.insert(session.campaign);
        }
    }

    pub(crate) fn count(&self) -> u64 {
        let is_covered = |campaign: &&usize| self.measured_roots.contains(campaign);
        self.unavailable - self.forks.iter().filter(is_covered).count() as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fork_is_covered_by_the_measured_root_of_its_own_aggregate() {
        let root = |campaign, is_usage_unavailable| SessionFacts {
            campaign,
            is_root: true,
            is_usage_unavailable,
            is_owned_by_root: is_usage_unavailable,
        };
        let fork = |campaign| SessionFacts {
            campaign,
            is_root: false,
            is_usage_unavailable: true,
            is_owned_by_root: true,
        };
        let count = |sessions: &[SessionFacts]| {
            let mut counter = UnmeasuredCounter::default();
            for session in sessions {
                counter.add(*session);
            }
            counter.count()
        };
        assert_eq!(count(&[fork(0), fork(0), root(0, false)]), 0);
        assert_eq!(count(&[fork(0), root(1, false)]), 1);
        assert_eq!(count(&[fork(0), root(0, true)]), 2);
        let other = SessionFacts {
            is_owned_by_root: false,
            ..fork(0)
        };
        assert_eq!(count(&[other, root(0, false)]), 1);
    }
}
