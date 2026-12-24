//! Which Session a Session belongs to in the end: the one that a person, or another program, started.

use std::collections::{HashMap, HashSet};

use crate::usage_row::RowSource;

/// What a Session says of where it comes from.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct LineageFact {
    pub machine_id: String,
    pub harness_key: String,
    pub source_session_id: Option<String>,
    pub parent: Option<String>,
    pub declared_root: Option<String>,
}

impl From<&RowSource> for LineageFact {
    fn from(source: &RowSource) -> Self {
        Self {
            machine_id: source.machine_id.clone().unwrap_or_default(),
            harness_key: source.harness_key.clone(),
            source_session_id: source.source_session_id.clone(),
            parent: source.parent().map(str::to_owned),
            declared_root: source.declared_root().map(str::to_owned),
        }
    }
}

type Key<'a> = (&'a str, &'a str, &'a str);

impl LineageFact {
    fn session(&self) -> Option<&str> {
        self.source_session_id.as_deref().filter(|id| !id.is_empty())
    }

    /// An automated review names the campaign it belongs to as its root, since nothing started it as a child.
    fn above(&self, session: &str) -> Option<&str> {
        let above = self.parent.as_deref().or(self.declared_root.as_deref());
        above.filter(|above| !above.is_empty() && *above != session)
    }

    fn key<'a>(&'a self, session: &'a str) -> Key<'a> {
        (&self.machine_id, &self.harness_key, session)
    }
}

type Known<'a> = HashMap<Key<'a>, &'a LineageFact>;

/// The root of each Session, in the order of `facts`. It is `None` for a Session without an id.
///
/// A Session whose parents are not all there, or go round in a circle, is a root of its own.
pub fn root_session_ids(facts: &[LineageFact]) -> Vec<Option<&str>> {
    let known: Known<'_> = facts
        .iter()
        .filter_map(|fact| Some((fact.key(fact.session()?), fact)))
        .collect();
    let mut ends = HashMap::with_capacity(known.len());
    let root = |fact| {
        let session = LineageFact::session(fact)?;
        let start = fact.key(session);
        let is_known = known.get(&start).is_some_and(|known| std::ptr::eq(*known, fact));
        Some(if is_known {
            end_of(start, &known, &mut ends).unwrap_or(session)
        } else {
            root_of_repeated(fact, session, &known)
        })
    };
    facts.iter().map(root).collect()
}

/// The root that the parents of a Session lead to, if they lead to one. What was learned on the way stays in `ends`, so
/// each Session is passed once.
fn end_of<'a>(start: Key<'a>, known: &Known<'a>, ends: &mut HashMap<Key<'a>, Option<&'a str>>) -> Option<&'a str> {
    let mut passed = Vec::new();
    let mut key = start;
    let end = loop {
        if let Some(end) = ends.get(&key) {
            break *end;
        }
        let Some(fact) = known.get(&key) else {
            break None;
        };
        // Who comes back here goes round in a circle.
        ends.insert(key, None);
        passed.push(key);
        let (_, _, session) = key;
        let Some(above) = fact.above(session) else {
            break Some(session);
        };
        key = fact.key(above);
    };
    ends.extend(passed.into_iter().map(|key| (key, end)));
    end
}

/// The root of a fact whose id a later one has too. The store has no two such rows. Its parents are the ones of the
/// later fact, except at the start.
fn root_of_repeated<'a>(fact: &'a LineageFact, session: &'a str, known: &Known<'a>) -> &'a str {
    let mut seen = HashSet::new();
    let (mut current, mut current_id) = (fact, session);
    while seen.insert(current_id) {
        let Some(above) = current.above(current_id) else {
            return current_id;
        };
        let Some(parent) = known.get(&fact.key(above)) else {
            return session;
        };
        (current, current_id) = (*parent, above);
    }
    session
}

#[cfg(test)]
mod tests {
    use super::{LineageFact, root_session_ids};

    fn fact(session: usize, parent: Option<usize>) -> LineageFact {
        LineageFact {
            source_session_id: Some(session.to_string()),
            parent: parent.map(|parent| parent.to_string()),
            ..LineageFact::default()
        }
    }

    /// To follow each of these from its start would take hours.
    #[test]
    fn a_report_of_one_family_is_followed_once() {
        const SESSIONS: usize = 50_000;
        let chain: Vec<LineageFact> = (0..SESSIONS)
            .map(|session| fact(session, session.checked_sub(1)))
            .collect();
        assert!(root_session_ids(&chain).iter().all(|root| *root == Some("0")));

        let circle: Vec<LineageFact> = (0..SESSIONS)
            .map(|session| fact(session, Some((session + 1) % SESSIONS)))
            .collect();
        let own = |facts: &[LineageFact]| {
            let roots = root_session_ids(facts);
            let ids = facts.iter().map(|fact| fact.source_session_id.as_deref());
            assert!(ids.eq(roots), "a Session without a root is its own");
        };
        own(&circle);
        own(chain.get(1..).unwrap());
    }
}
