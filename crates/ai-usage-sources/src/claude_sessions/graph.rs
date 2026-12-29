//! Which record of a transcript follows which. Every record names the one before it.

use std::collections::{HashMap, HashSet};

use super::names::Name;
use super::record::Event;

/// Past that many records inside each other whose parents disagree, no request is looked for.
const MAX_CONFLICT_DEPTH: usize = 64;

#[derive(Default)]
pub(super) struct Graph {
    records: HashMap<Name, Record>,
    pub(super) has_conflicts: bool,
}

struct Record {
    type_name: Option<Name>,
    prompt_id: Option<Name>,
    parents: Parents,
}

enum Parents {
    One(Option<Name>),
    /// Claude Code wrote the same record again behind another one.
    Conflicting(Vec<Option<Name>>),
}

impl Graph {
    /// From the records in the order of their dates.
    pub(super) fn of(events: &[Event]) -> Self {
        let mut graph = Self::default();
        for event in events {
            let Some(uuid) = event.uuid else {
                continue;
            };
            let record = graph.records.entry(uuid).or_insert(Record {
                type_name: event.type_name,
                prompt_id: event.prompt_id,
                parents: Parents::One(event.parent),
            });
            let first_parent = match &record.parents {
                Parents::One(parent) => *parent,
                Parents::Conflicting(parents) => parents.first().copied().flatten(),
            };
            if record.type_name == event.type_name && first_parent == event.parent {
                continue;
            }
            graph.has_conflicts = true;
            match &mut record.parents {
                Parents::Conflicting(parents) => parents.push(event.parent),
                one @ Parents::One(_) => *one = Parents::Conflicting(vec![first_parent, event.parent]),
            }
        }
        graph
    }

    /// Whether records that differ have this `uuid`, so none of them can be meant by it.
    pub(super) fn is_conflicting(&self, uuid: Name) -> bool {
        let record = self.records.get(&uuid);
        record.is_some_and(|record| matches!(record.parents, Parents::Conflicting(_)))
    }

    /// The `uuid` of a record, unless another one has it too.
    pub(super) fn identity(&self, event: &Event) -> Option<Name> {
        event.uuid.filter(|uuid| !self.is_conflicting(*uuid))
    }

    /// The request that Claude Code says the record belongs to. An answer does not say it, but what it follows does.
    pub(super) fn prompt_id(&self, event: &Event) -> Option<Name> {
        event.prompt_id.or_else(|| {
            let parent = self.records.get(&event.parent?)?;
            match parent.parents {
                Parents::One(_) => parent.prompt_id,
                Parents::Conflicting(_) => None,
            }
        })
    }
}

/// Finds the nearest of some records above another one. What it finds on the way is kept, so a long chain is followed once.
pub(super) struct Ancestry<'a> {
    graph: &'a Graph,
    targets: &'a HashSet<Name>,
    known: HashMap<Name, Option<Name>>,
    /// A chain came back to itself, or was too deep: something of the transcript cannot be placed.
    pub(super) is_broken: bool,
    pub(super) cycle: bool,
    pub(super) exhausted: bool,
}

impl<'a> Ancestry<'a> {
    pub(super) fn new(graph: &'a Graph, targets: &'a HashSet<Name>) -> Self {
        Self {
            graph,
            targets,
            known: HashMap::new(),
            is_broken: false,
            cycle: false,
            exhausted: false,
        }
    }

    /// The nearest target from this record on, which may be itself.
    pub(super) fn nearest(&mut self, start: Option<Name>) -> Option<Name> {
        self.follow(start, &mut HashSet::new(), 0)
    }

    fn follow(&mut self, start: Option<Name>, visited: &mut HashSet<Name>, depth: usize) -> Option<Name> {
        let mut path = Vec::new();
        let mut current = start;
        let mut found = None;
        while let Some(uuid) = current {
            if self.targets.contains(&uuid) {
                found = Some(uuid);
                break;
            }
            if let Some(known) = self.known.get(&uuid) {
                found = *known;
                break;
            }
            if !visited.insert(uuid) {
                self.cycle = true;
                self.is_broken = true;
                break;
            }
            path.push(uuid);
            let graph = self.graph;
            match graph.records.get(&uuid).map(|record| &record.parents) {
                None => break,
                Some(Parents::One(parent)) => current = *parent,
                Some(Parents::Conflicting(_)) if depth >= MAX_CONFLICT_DEPTH => {
                    self.exhausted = true;
                    self.is_broken = true;
                    break;
                }
                Some(Parents::Conflicting(parents)) => {
                    // Parents that lead to several requests lead to none. Each is followed, for what it says of the chain.
                    let above: Vec<_> = parents
                        .iter()
                        .map(|parent| self.follow(*parent, visited, depth + 1))
                        .collect();
                    let first = above.first().copied().flatten();
                    found = first.filter(|_| above.iter().all(|other| *other == first));
                    break;
                }
            }
        }
        self.known.extend(path.into_iter().map(|uuid| (uuid, found)));
        found
    }
}
