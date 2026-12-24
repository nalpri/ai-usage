//! Which of the files stand for a Session, and which Session the counters of a file belong to.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use ai_usage_domain::text::utf16_order;

use super::Reading;
use super::files::stem_of_path;
use super::session::{CodexSession, Tokens};

const MAX_DEPTH: usize = 32;

/// The file that stands for each Session. A Session that was resumed has more than one.
pub(super) struct Sessions<'reading>(HashMap<&'reading str, &'reading Reading>);

/// Who has the work that the counters of a Session tell.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Owner {
    Itself,
    /// The Session that all this came from counts it already.
    Root,
    /// It depends on a Session whose file could not be read.
    Unknown,
}

impl<'reading> Sessions<'reading> {
    pub(super) fn new(readings: &'reading [Reading]) -> Self {
        let mut sessions: HashMap<&str, &Reading> = HashMap::new();
        for reading in readings {
            if let Some(id) = &reading.session.id
                && sessions.get(id.as_str()).is_none_or(|other| is_better(reading, other))
            {
                sessions.insert(id, reading);
            }
        }
        Self(sessions)
    }

    pub(super) fn get(&self, id: &str) -> Option<&'reading CodexSession> {
        self.0.get(id).map(|reading| &reading.session)
    }

    /// Whether another file stands for the Session of this one.
    pub(super) fn is_a_copy(&self, reading: &Reading) -> bool {
        let id = reading.session.id.as_deref();
        id.and_then(|id| self.0.get(id))
            .is_some_and(|kept| !std::ptr::eq(*kept, reading))
    }

    /// Whose work a Session tells, and how much of it. `is_unread` says whether the file of a Session may be missing.
    pub(super) fn owner(&self, session: &CodexSession, is_unread: &impl Fn(&str) -> bool) -> (Owner, Tokens) {
        let own = session.phase_tokens();
        let has_more = own.total() < session.tokens.total();
        if own.total() > 0 && !has_more {
            return (Owner::Itself, session.tokens);
        }
        let owner = self.owner_of_the_rest(session, is_unread);
        if own.total() > 0 && owner == Owner::Root {
            // The Session did something itself, and what it counts beside that is of another one.
            return (Owner::Itself, own);
        }
        (owner, session.tokens)
    }

    /// Whose the tokens are that no model is known for.
    fn owner_of_the_rest(&self, session: &CodexSession, is_unread: &impl Fn(&str) -> bool) -> Owner {
        if session.id.is_none() || session.parent.is_none() || !session.has_earlier_usage {
            return Owner::Itself;
        }
        let root = match self.root_of(session) {
            Root::Found(root) => root,
            Root::Missing(id) if is_unread(id) => return Owner::Unknown,
            Root::Missing(_) | Root::None => return Owner::Itself,
        };
        if root.has_usage && root.largest_total >= session.largest_total {
            Owner::Root
        } else {
            Owner::Itself
        }
    }

    fn root_of<'session>(&self, session: &'session CodexSession) -> Root<'session>
    where
        'reading: 'session,
    {
        let mut passed: HashSet<&str> = session.id.as_deref().into_iter().collect();
        let mut current = session;
        for _ in 0..MAX_DEPTH {
            let Some(parent) = current.parent.as_deref() else {
                break;
            };
            if !passed.insert(parent) {
                return Root::None;
            }
            let Some(above) = self.get(parent) else {
                return Root::Missing(parent);
            };
            current = above;
        }
        match current.parent {
            None => Root::Found(current),
            Some(_) => Root::None,
        }
    }
}

enum Root<'session> {
    Found(&'session CodexSession),
    /// The parents lead to this one, which no file is of.
    Missing(&'session str),
    /// They go round in a circle, or too far.
    None,
}

/// The file whose counters went further is the more complete one, and the later one if they are equal.
fn is_better(reading: &Reading, other: &Reading) -> bool {
    let by_name = || utf16_order(stem_of_path(&reading.path), stem_of_path(&other.path));
    let order = (reading.session.largest_total.cmp(&other.session.largest_total))
        .then_with(by_name)
        .then_with(|| reading.path.cmp(&other.path));
    order == Ordering::Greater
}
