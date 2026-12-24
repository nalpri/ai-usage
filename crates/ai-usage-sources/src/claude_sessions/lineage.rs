//! Which Session started which, put together from all the Sessions of a collection.
//!
//! The record of an agent names the Session that started it. Where it does not, the Session that says it started the agent
//! does. Nothing of this is kept: another collection may know more.

use std::collections::{HashMap, HashSet};

use tokio_util::sync::CancellationToken;

use crate::input::{HistoryFault, go_on};

/// What one Session says.
pub(super) struct Kin<'a> {
    pub(super) id: &'a str,
    /// Said by its own records.
    pub(super) parent: Option<&'a str>,
    /// It says that it started them. Each is named once.
    pub(super) children: &'a [String],
    /// Only the files beside its transcript say so. The copy of a Session has copies of them.
    pub(super) children_beside: &'a [String],
    pub(super) is_incomplete: bool,
}

/// What follows from all of them.
#[derive(Debug, Default, Eq, PartialEq)]
pub(super) struct Lineage {
    /// The parents of the Sessions that do not name one themselves.
    pub(super) found_parents: HashMap<String, String>,
    /// How many Sessions may have started others that nobody knows.
    pub(super) incomplete: usize,
    /// How many Sessions are named and are not there, or name a parent that is not.
    pub(super) unresolved: usize,
    /// How many Sessions have several parents, or come from themselves.
    pub(super) conflicting: usize,
}

impl Lineage {
    pub(super) fn of(sessions: &[Kin<'_>], cancellation: &CancellationToken) -> Result<Self, HistoryFault> {
        let known: HashSet<&str> = sessions.iter().map(|session| session.id).collect();
        let mut unresolved = HashSet::new();
        let mut conflicting = HashSet::new();
        let mut said = Said::default();
        let mut said_beside = Said::default();
        for Kin {
            id,
            children,
            children_beside,
            ..
        } in sessions
        {
            go_on(cancellation)?;
            for child in *children {
                if !known.contains(child.as_str()) {
                    unresolved.insert(child.as_str());
                } else if child == id {
                    conflicting.insert(*id);
                } else {
                    said.add(child, id);
                }
            }
            for child in *children_beside {
                if known.contains(child.as_str()) {
                    said_beside.add(child, id);
                } else {
                    unresolved.insert(child.as_str());
                }
            }
        }
        let mut parents = HashMap::new();
        let mut found = Vec::new();
        for Kin { id, parent, .. } in sessions {
            let direct = parent.filter(|parent| !parent.is_empty());
            if let Some(direct) = direct {
                parents.insert(*id, direct);
                if !known.contains(direct) {
                    unresolved.insert(*id);
                }
                if said.of(id).iter().any(|parent| *parent != direct) {
                    conflicting.insert(*id);
                }
                continue;
            }
            let named = match said.of(id) {
                [] => said_beside.of(id),
                named => named,
            };
            match named {
                [] => {}
                [parent] if !conflicting.contains(id) => {
                    parents.insert(*id, *parent);
                    found.push((*id, *parent));
                }
                [_] => {}
                _ => {
                    conflicting.insert(*id);
                }
            }
        }
        let loops = Loops::of(&parents);
        conflicting.extend(&loops.inside);
        let mut found_parents = HashMap::new();
        for (id, parent) in found {
            // What a Session says itself stays, though it leads into a loop. Nothing is added to that.
            if loops.leading.contains(id) {
                conflicting.insert(id);
            } else {
                found_parents.insert(id.to_owned(), parent.to_owned());
            }
        }
        Ok(Self {
            found_parents,
            incomplete: sessions.iter().filter(|session| session.is_incomplete).count(),
            unresolved: unresolved.len(),
            conflicting: conflicting.len(),
        })
    }
}

/// The Sessions that say they started another one. None is in it twice, for each names a child once.
#[derive(Default)]
struct Said<'a>(HashMap<&'a str, Vec<&'a str>>);

impl<'a> Said<'a> {
    fn add(&mut self, child: &'a str, parent: &'a str) {
        self.0.entry(child).or_default().push(parent);
    }

    fn of(&self, child: &str) -> &[&'a str] {
        self.0.get(child).map(Vec::as_slice).unwrap_or_default()
    }
}

/// The Sessions that come from themselves.
struct Loops<'a> {
    inside: HashSet<&'a str>,
    /// With the ones that come from those.
    leading: HashSet<&'a str>,
}

impl<'a> Loops<'a> {
    fn of(parents: &HashMap<&'a str, &'a str>) -> Self {
        let mut loops = Self {
            inside: HashSet::new(),
            leading: HashSet::new(),
        };
        let mut done = HashSet::new();
        for start in parents.keys() {
            let mut path = Vec::new();
            let mut places = HashMap::new();
            let mut current = Some(*start);
            while let Some(id) = current.filter(|id| !done.contains(id) && !places.contains_key(id)) {
                places.insert(id, path.len());
                path.push(id);
                current = parents.get(id).copied();
            }
            if let Some(first) = current.and_then(|id| places.get(id)) {
                loops.inside.extend(path.iter().skip(*first));
                loops.leading.extend(&path);
            } else if current.is_some_and(|id| loops.leading.contains(id)) {
                loops.leading.extend(&path);
            }
            done.extend(path);
        }
        loops
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session<'a>(id: &'a str, parent: Option<&'a str>, children: &'a [String]) -> Kin<'a> {
        Kin {
            id,
            parent,
            children,
            children_beside: &[],
            is_incomplete: false,
        }
    }

    #[test]
    fn a_long_chain_is_followed_once() {
        let ids: Vec<String> = (0..50_000).map(|index| format!("session {index}")).collect();
        let sessions: Vec<Kin<'_>> = ids
            .iter()
            .enumerate()
            .map(|(index, id)| session(id, ids.get(index + 1).map(String::as_str), &[]))
            .collect();
        let found = Lineage::of(&sessions, &CancellationToken::new()).unwrap();
        assert_eq!(found, Lineage::default());
    }

    #[test]
    fn many_parents_are_as_wrong_as_two() {
        let ids: Vec<String> = (0..50_000).map(|index| format!("session {index}")).collect();
        let child = ["child".to_owned()];
        let mut sessions: Vec<Kin<'_>> = ids.iter().map(|id| session(id, None, &child)).collect();
        sessions.push(session("child", ids.last().map(String::as_str), &[]));
        let start = std::time::Instant::now();
        let found = Lineage::of(&sessions, &CancellationToken::new()).unwrap();
        assert!(
            start.elapsed() < std::time::Duration::from_secs(5),
            "{:?}",
            start.elapsed()
        );
        assert_eq!((found.conflicting, found.found_parents.len()), (1, 0));
    }
}
