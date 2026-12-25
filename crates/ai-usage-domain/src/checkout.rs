//! What Git says of a directory in which somebody worked: the branch, and how much of the work is in no commit yet.
//!
//! It is what a look found, so it dates the look, not the work.

use crate::instant::Instant;
use crate::text::{is_longer, trimmed};

/// In UTF-16 units, like the ones below.
const MAX_ID: usize = 512;
pub const MAX_PATH: usize = 4096;
const MAX_NAME: usize = 256;
/// The largest whole number that JavaScript tells from its neighbours.
const MAX_COUNT: u64 = 9_007_199_254_740_991;

/// One directory at one time.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CheckoutLook {
    pub machine_id: String,
    pub path: String,
    pub looked_at: Instant,
    pub found: Result<Checkout, Untold>,
}

/// Why nothing is known of a directory.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Untold {
    /// It is there, and this user may not look at it.
    Denied,
    /// Git failed, or gave an answer that is not one of its own.
    Invalid,
    /// There is no such directory.
    Missing,
    NotARepository,
    /// Git did not answer in time.
    Timeout,
}

/// The counts are of files, and a directory of which nothing is known to Git is one.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Checkout {
    /// The commits that only this branch has, and those that only its upstream has. `None` without an upstream.
    pub ahead: Option<u64>,
    pub behind: Option<u64>,
    /// `None` when a commit is checked out and no branch.
    pub branch: Option<String>,
    /// The commit. `None` when there is none yet.
    pub head: Option<String>,
    pub last_commit_at: Option<Instant>,
    /// With those that are in conflict.
    pub modified: u64,
    pub staged: u64,
    pub untracked: u64,
    pub upstream: Option<String>,
}

impl Untold {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Denied => "denied",
            Self::Invalid => "invalid",
            Self::Missing => "missing",
            Self::NotARepository => "not-a-repository",
            Self::Timeout => "timeout",
        }
    }
}

impl Checkout {
    /// Whether something in it is in no commit.
    pub const fn is_dirty(&self) -> bool {
        self.staged > 0 || self.modified > 0 || self.untracked > 0
    }
}

impl CheckoutLook {
    pub const fn outcome(&self) -> &'static str {
        match &self.found {
            Ok(_) => "observed",
            Err(untold) => untold.as_str(),
        }
    }

    /// Whether every value is one that readers of the store take. Of others nothing is stored.
    pub fn is_sound(&self) -> bool {
        let is_named = |text: &str, most| !is_longer(text, most) && !trimmed(text).is_empty();
        let is_told = |checkout: &Checkout| {
            let names = [&checkout.branch, &checkout.head, &checkout.upstream];
            let counts = [Some(checkout.modified), Some(checkout.staged), Some(checkout.untracked)];
            names.into_iter().flatten().all(|name| !is_longer(name, MAX_NAME))
                && counts
                    .into_iter()
                    .chain([checkout.ahead, checkout.behind])
                    .flatten()
                    .all(|count| count <= MAX_COUNT)
        };
        is_named(&self.machine_id, MAX_ID)
            && is_named(&self.path, MAX_PATH)
            && self.found.as_ref().map_or(true, is_told)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_file_that_is_in_no_commit_is_enough_to_be_dirty() {
        let clean = Checkout {
            ahead: Some(1),
            behind: Some(1),
            ..Checkout::default()
        };
        assert!(!clean.is_dirty());
        let changes: [fn(&mut Checkout); 3] = [
            |checkout| checkout.modified = 1,
            |checkout| checkout.staged = 1,
            |checkout| checkout.untracked = 1,
        ];
        for change in changes {
            let mut checkout = clean.clone();
            change(&mut checkout);
            assert!(checkout.is_dirty(), "{checkout:?}");
        }
    }

    #[test]
    fn a_look_that_no_reader_would_take_is_unsound() {
        // One unit each, and three bytes.
        let long = |units: usize| "／".repeat(units);
        let sound = CheckoutLook {
            machine_id: long(MAX_ID),
            path: long(MAX_PATH),
            looked_at: Instant::parse("2026-07-15T10:00:00.000Z").unwrap(),
            found: Ok(Checkout {
                ahead: Some(MAX_COUNT),
                branch: Some(long(MAX_NAME)),
                upstream: Some(String::new()),
                ..Checkout::default()
            }),
        };
        assert!(sound.is_sound());
        let otherwise: [fn(&mut CheckoutLook, &str); 8] = [
            |look, _| look.machine_id.push('x'),
            |look, _| look.machine_id = " ".to_owned(),
            |look, _| look.path.push('x'),
            |look, _| look.path = " ".to_owned(),
            |look, long| look.found.as_mut().unwrap().branch = Some(long.to_owned()),
            |look, long| look.found.as_mut().unwrap().upstream = Some(long.to_owned()),
            |look, _| look.found.as_mut().unwrap().behind = Some(MAX_COUNT + 1),
            |look, _| look.found.as_mut().unwrap().untracked = MAX_COUNT + 1,
        ];
        for (index, spoil) in otherwise.into_iter().enumerate() {
            let mut look = sound.clone();
            spoil(&mut look, &long(MAX_NAME + 1));
            assert!(!look.is_sound(), "{index}");
        }
        let untold = CheckoutLook {
            found: Err(Untold::Denied),
            ..sound
        };
        assert!(untold.is_sound());
    }
}
