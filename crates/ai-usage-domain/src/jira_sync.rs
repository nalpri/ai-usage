//! Which issues of Jira a run looks at, and what it leaves for the next one. The counterpart of `jira-sync.ts` in
//! `packages/usage-engine-runtime`, without its searches and its store.
//!
//! A run looks at a few issues, and Jira is asked which ones of all changed since the last answer that told for certain.
//! Those that are left to look at are remembered before the first look, so that a run which is killed skips none. Every
//! few hours all of them are looked at again, whatever Jira says of changes.

use std::collections::HashSet;

use crate::instant::Instant;
use crate::jira_issue::{IssueKey, MAX_LOOKS};

/// The issues that are followed at once.
pub const MAX_FOLLOWED: usize = 500;
/// The issues that one question about changes names.
pub const MAX_ASKED: usize = 40;
const FULL_CHECK_MS: i64 = 6 * 60 * 60 * 1000;

/// What a run remembers for the next one.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Checkpoint {
    /// Those that were followed.
    pub known: Vec<IssueKey>,
    /// Until when Jira told of all that changed.
    pub checked_through: Instant,
    /// When all of them were to be looked at.
    pub full_check_at: Instant,
    /// Those that are left to look at, the next one first.
    pub pending: Vec<IssueKey>,
}

/// What the last look at each issue that was looked at came to.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct LastLooks {
    /// Jira told what there is, or that there is none.
    pub told: HashSet<IssueKey>,
    pub failed: HashSet<IssueKey>,
}

/// The issues that a run follows.
#[derive(Debug)]
pub struct Scope {
    previous: Option<Checkpoint>,
    pub followed: Vec<IssueKey>,
    /// Whether there are more than can be followed.
    pub has_more: bool,
}

/// What has to be asked before the looks.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Question {
    /// Nothing: what is left is of a moment ago.
    None,
    /// Nothing: all of them are looked at.
    All,
    /// What changed since then.
    ChangedSince(Instant),
}

/// What Jira said of changes.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Changes {
    pub changed: Vec<IssueKey>,
    /// Whether one of the questions had no whole answer, so that others may have changed too.
    pub are_incomplete: bool,
}

impl Scope {
    /// Those that are left from the last run, then those that something names now. The others that were known stay when
    /// it is not certain that all are named.
    pub fn new(previous: Option<Checkpoint>, named: &[IssueKey], are_all_named: bool) -> Self {
        let mut seen = HashSet::new();
        let mut all: Vec<IssueKey> = Vec::new();
        let is_named: HashSet<&IssueKey> = named.iter().collect();
        let (pending, known) = previous.as_ref().map_or((&[][..], &[][..]), |previous| {
            (&*previous.pending, if are_all_named { &[] } else { &*previous.known })
        });
        let pending = pending.iter().filter(|key| !are_all_named || is_named.contains(key));
        for key in pending.chain(named).chain(known) {
            if seen.insert(key) {
                all.push(key.clone());
            }
        }
        let has_more = all.len() > MAX_FOLLOWED;
        all.truncate(MAX_FOLLOWED);
        Self {
            previous,
            followed: all,
            has_more,
        }
    }

    /// Whether anybody has to know what the last looks came to. Without a checkpoint all are looked at anyway.
    pub fn needs_last_looks(&self) -> bool {
        self.previous.is_some() && !self.followed.is_empty()
    }

    /// `cadence_ms` is the time between two runs. A clock that was set back makes everything uncertain.
    pub fn question(&self, now: Instant, cadence_ms: i64) -> Question {
        let Some(previous) = &self.previous else {
            return Question::All;
        };
        let [since_answer, since_full] =
            [previous.checked_through, previous.full_check_at].map(|then| now.ms() - then.ms());
        if !previous.pending.is_empty() && (0..cadence_ms).contains(&since_answer) {
            return Question::None;
        }
        if since_answer < 0 || !(0..FULL_CHECK_MS).contains(&since_full) {
            return Question::All;
        }
        Question::ChangedSince(previous.checked_through)
    }

    /// What is to be looked at now, given what the question was answered with. Those that nobody has tried yet come
    /// first, and those whose last look failed come last.
    pub fn plan(self, question: Question, changes: &Changes, last: &LastLooks, now: Instant) -> Checkpoint {
        let Self { previous, followed, .. } = self;
        let is_known = |key: &IssueKey| previous.as_ref().is_some_and(|previous| previous.known.contains(key));
        let missing = followed
            .iter()
            .filter(|key| !(last.told.contains(key) && is_known(key)));
        let missing: Vec<&IssueKey> = missing.collect();
        let pending = previous.as_ref().map_or(&[][..], |previous| &*previous.pending);
        let has_failed = |key: &&IssueKey| last.failed.contains(key);
        let mut order: Vec<&IssueKey> = Vec::new();
        match question {
            Question::None => order.extend(pending),
            Question::All => order.extend(&followed),
            Question::ChangedSince(_) => {
                order.extend(pending.iter().filter(|key| !has_failed(key)));
                order.extend(changes.changed.iter().filter(|key| !has_failed(key)));
                order.extend(missing.iter().copied().filter(|key| !has_failed(key)));
                order.extend(pending);
                order.extend(&changes.changed);
            }
        }
        order.extend(&missing);
        let is_followed: HashSet<&IssueKey> = followed.iter().collect();
        let mut seen = HashSet::new();
        order.retain(|key| is_followed.contains(key) && seen.insert(*key));
        let left = order.into_iter().cloned().collect();
        let (checked_through, full_check_at) = match (&previous, question) {
            (Some(previous), Question::None) => (previous.checked_through, previous.full_check_at),
            (Some(previous), Question::ChangedSince(_)) if changes.are_incomplete => {
                (previous.checked_through, previous.full_check_at)
            }
            (Some(previous), Question::ChangedSince(_)) => (now, previous.full_check_at),
            _ => (now, now),
        };
        Checkpoint {
            known: followed,
            checked_through,
            full_check_at,
            pending: left,
        }
    }
}

impl Checkpoint {
    /// Those that this run looks at.
    pub fn next(&self) -> Vec<IssueKey> {
        self.pending.iter().take(MAX_LOOKS).cloned().collect()
    }

    /// After the looks at [`next`](Self::next), of which these told something: the others come after those that nobody
    /// has tried yet.
    pub fn after(mut self, told: &HashSet<IssueKey>) -> Self {
        let tried = self.next();
        self.pending.drain(..tried.len());
        self.pending.extend(tried.into_iter().filter(|key| !told.contains(key)));
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CADENCE: i64 = 120_000;

    fn keys(numbers: &[u64]) -> Vec<IssueKey> {
        let key = |number: &u64| IssueKey::new(&format!("KEY-{number}")).unwrap();
        numbers.iter().map(key).collect()
    }

    fn at(minutes: i64) -> Instant {
        Instant::from_ms(1_800_000_000_000 + minutes * 60_000).unwrap()
    }

    fn later(than: Instant, ms: i64) -> Instant {
        Instant::from_ms(than.ms() + ms).unwrap()
    }

    fn checkpoint(known: &[u64], pending: &[u64]) -> Checkpoint {
        Checkpoint {
            known: keys(known),
            checked_through: at(0),
            full_check_at: at(-60),
            pending: keys(pending),
        }
    }

    #[test]
    fn what_was_known_stays_until_all_are_named() {
        let previous = checkpoint(&[1, 2, 3], &[3, 2]);
        let followed = |are_all| Scope::new(Some(previous.clone()), &keys(&[4, 2, 4]), are_all).followed;
        assert_eq!(followed(true), keys(&[2, 4]));
        assert_eq!(followed(false), keys(&[3, 2, 4, 1]));
        let many: Vec<u64> = (1..=500).collect();
        let scope = Scope::new(Some(checkpoint(&[], &[1000])), &keys(&many), false);
        assert_eq!((scope.followed.len(), scope.has_more), (500, true));
        assert_eq!(scope.followed.first(), keys(&[1000]).first());
        assert!(!Scope::new(None, &keys(&many), true).has_more);
    }

    #[test]
    fn what_is_asked_depends_on_the_time_and_on_what_is_left() {
        let scope = |pending: &[u64]| Scope::new(Some(checkpoint(&[1], pending)), &keys(&[1]), true);
        let since = Question::ChangedSince(at(0));
        for (pending, now, expected) in [
            (&[1][..], at(0), Question::None),
            (&[1], later(at(2), -1), Question::None),
            (&[1], at(2), since),
            (&[], at(0), since),
            (&[1], later(at(0), -1), Question::All),
            (&[], later(at(300), -1), since),
            (&[], at(300), Question::All),
        ] {
            assert_eq!(scope(pending).question(now, CADENCE), expected, "{pending:?} {now}");
        }
        assert_eq!(
            Scope::new(None, &keys(&[1]), true).question(at(0), CADENCE),
            Question::All
        );
        // The clock was set back behind the last full check alone.
        let odd = Checkpoint {
            full_check_at: at(10),
            ..checkpoint(&[1], &[])
        };
        assert_eq!(Scope::new(Some(odd), &[], true).question(at(5), CADENCE), Question::All);
    }

    #[test]
    fn those_that_were_not_tried_come_first_and_those_that_failed_last() {
        let last = LastLooks {
            told: keys(&[1, 4, 5]).into_iter().collect(),
            failed: keys(&[2, 6]).into_iter().collect(),
        };
        let scope = || {
            Scope::new(
                Some(checkpoint(&[1, 2, 3, 4, 6], &[2, 3])),
                &keys(&[1, 2, 3, 4, 5, 6, 7]),
                true,
            )
        };
        let changes = |are_incomplete| Changes {
            changed: keys(&[6, 4]),
            are_incomplete,
        };
        let since = Question::ChangedSince(at(0));
        let plan = scope().plan(since, &changes(false), &last, at(5));
        // 5 is told of, and nobody knew it.
        assert_eq!(plan.pending, keys(&[3, 4, 5, 7, 2, 6]));
        assert_eq!((plan.checked_through, plan.full_check_at), (at(5), at(-60)));
        assert_eq!(plan.known, keys(&[2, 3, 1, 4, 5, 6, 7]));
        let plan = scope().plan(since, &changes(true), &last, at(5));
        assert_eq!((plan.checked_through, plan.full_check_at), (at(0), at(-60)));
        let plan = scope().plan(Question::None, &Changes::default(), &last, at(1));
        assert_eq!(plan.pending, keys(&[2, 3, 5, 6, 7]));
        assert_eq!((plan.checked_through, plan.full_check_at), (at(0), at(-60)));
        let plan = scope().plan(Question::All, &Changes::default(), &last, at(5));
        assert_eq!(plan.pending, keys(&[2, 3, 1, 4, 5, 6, 7]));
        assert_eq!((plan.checked_through, plan.full_check_at), (at(5), at(5)));
    }

    #[test]
    fn a_run_leaves_what_it_did_not_try_before_what_failed() {
        let all: Vec<u64> = (1..=22).collect();
        let plan = checkpoint(&all, &all);
        assert_eq!(plan.next(), keys(&all[..20]));
        let told = keys(&all[2..20]).into_iter().collect();
        assert_eq!(plan.after(&told).pending, keys(&[21, 22, 1, 2]));
    }
}
