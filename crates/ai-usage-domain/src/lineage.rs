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
        let declared = || self.declared_root.as_deref().filter(|root| *root != session);
        let above = self.parent.as_deref().or_else(declared);
        above.filter(|above| !above.is_empty() && *above != session)
    }

    fn key<'a>(&'a self, session: &'a str) -> Key<'a> {
        (&self.machine_id, &self.harness_key, session)
    }
}

/// The root of each Session, in the order of `facts`. It is `None` for a Session without an id.
///
/// A Session whose parents are not all there, or go round in a circle, is a root of its own.
pub fn root_session_ids(facts: &[LineageFact]) -> Vec<Option<String>> {
    let known: HashMap<Key<'_>, &LineageFact> = facts
        .iter()
        .filter_map(|fact| Some((fact.key(fact.session()?), fact)))
        .collect();
    facts
        .iter()
        .map(|fact| Some(root_of(fact, fact.session()?, &known).to_owned()))
        .collect()
}

fn root_of<'a>(fact: &'a LineageFact, session: &'a str, known: &HashMap<Key<'a>, &'a LineageFact>) -> &'a str {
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
