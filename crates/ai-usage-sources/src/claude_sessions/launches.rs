//! The Sessions that a transcript says it started: agents of Claude Code, and threads of Codex.
//!
//! A call names no Session. Its result does, or the file that Claude Code writes beside the transcript of an agent.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::launch_evidence::{LaunchEvidence, LaunchKind, MAX_LAUNCHES};
use ai_usage_domain::text_order::TextOrder;

use super::names::{Name, Names};
use super::record::{Content, Event, LaunchCall, LaunchKind as Call, Recipient, ToolResult};
use super::shell::{CodexCommand, ResumedThread};
use super::sidecars::{Sidecar, Sidecars, agent_session_id};

const MAX_CODEX_THREADS: usize = 32;
const MAX_CHILDREN: usize = 512;

/// What a transcript and the files beside it say of other Sessions.
pub(super) struct Launches {
    /// The Sessions that it started or wrote to. One whose name was cut inside a character counts, and is nobody.
    found: Vec<Option<String>>,
    /// The places of those that a launch names.
    spawned: Vec<usize>,
    /// The places of those that only the files beside the transcript name. A copy of a Session has copies of them, so they
    /// say less.
    beside: Vec<usize>,
    pub(super) codex_threads: Vec<String>,
    /// There were more of them.
    pub(super) are_codex_threads_cut: bool,
    /// Another Session may have been started.
    pub(super) is_incomplete: bool,
    /// The calls that have no id, so nothing can say what became of them.
    calls_without_id: u64,
    calls: Vec<Started>,
}

struct Started {
    key: Name,
    kind: LaunchKind,
    at: Instant,
    /// Its place among those that were found, which may have been too many to keep.
    child: Option<usize>,
}

impl Launches {
    /// The events are in the order of their dates.
    pub(super) fn of(events: &[Event], sidecars: &Sidecars, names: &Names, order: &TextOrder) -> Self {
        let (calls, calls_without_id) = calls(events);
        let results = Results::of(events, &calls, names);
        let (codex_threads, are_codex_threads_cut) = distinct_threads(results.codex_threads, order);
        let mut children = Children::default();
        let mut launches = Vec::new();
        let mut omitted_calls = 0;
        for Called { at, id, call } in &calls {
            let (child, kind) = match call {
                Call::Command(_) => continue,
                Call::Workflow => {
                    // It starts any number of agents, so the call itself names none.
                    let run = results.workflow_runs.get(id).map(|run| names.text(*run));
                    children.add_workflow(run, sidecars);
                    (None, LaunchKind::Spawn)
                }
                Call::Agent => {
                    let child = match results.agents.get(id) {
                        Some(agent) => Some(children.add_named(*agent, names)),
                        None => sidecars.started_by(names.text(*id)).map(|agent| children.add(agent)),
                    };
                    children.has_lost_results |= child.is_none();
                    (child, LaunchKind::Spawn)
                }
                Call::Message { to } => {
                    let child = to.as_ref().map(|Recipient { name, is_broken }| {
                        if *is_broken {
                            children.add_broken(*name)
                        } else {
                            children.add_named(*name, names)
                        }
                    });
                    (child, LaunchKind::Message)
                }
            };
            if launches.len() >= MAX_LAUNCHES {
                omitted_calls += 1;
                continue;
            }
            launches.push(Started {
                key: *id,
                kind,
                at: *at,
                child,
            });
        }
        // Claude Code may have lost the launch, and kept the file.
        for sidecar in &sidecars.read {
            children.add(&sidecar.agent);
        }
        let is_incomplete = omitted_calls > 0
            || are_codex_threads_cut
            || sidecars.unreadable > 0
            || children.has_lost_results
            || children.found.len() > MAX_CHILDREN;
        children.found.truncate(MAX_CHILDREN);
        let spawned = launches.iter().filter(|launch| launch.kind == LaunchKind::Spawn);
        let spawned = distinct(spawned.filter_map(|launch| launch.child));
        let beside: HashSet<String> = sidecars.read.iter().map(Sidecar::session_id).collect();
        let named: HashSet<usize> = spawned.iter().copied().collect();
        let places = children.found.iter().enumerate();
        let only_beside = places.filter(|(place, id)| {
            let is_beside = id.as_ref().is_some_and(|id| beside.contains(id));
            is_beside && !named.contains(place)
        });
        Self {
            beside: only_beside.map(|(place, _)| place).collect(),
            found: children.found,
            spawned,
            codex_threads,
            are_codex_threads_cut,
            is_incomplete,
            calls_without_id,
            calls: launches,
        }
    }

    /// `unread_records` is the number of records that may hold another launch.
    pub(super) fn evidence(&self, session_id: &str, unread_records: u64, names: &Names) -> LaunchEvidence {
        let is_complete = !self.is_incomplete && self.calls_without_id == 0 && unread_records == 0;
        let mut evidence = LaunchEvidence::new(session_id, is_complete);
        for call in &self.calls {
            // Of one that is past the limit nothing is known, not even that its name is broken.
            match call.child.and_then(|place| self.found.get(place)) {
                Some(None) => evidence.is_complete = false,
                Some(Some(child)) => evidence.add(names.text(call.key), call.kind, call.at, Some(child)),
                None => evidence.add(names.text(call.key), call.kind, call.at, None),
            }
        }
        evidence
    }

    /// The Sessions that a launch names.
    pub(super) fn children(&self) -> Vec<String> {
        self.at(&self.spawned)
    }

    /// The other ones, that only the files beside the transcript name.
    pub(super) fn children_beside(&self) -> Vec<String> {
        self.at(&self.beside)
    }

    fn at(&self, places: &[usize]) -> Vec<String> {
        places
            .iter()
            .filter_map(|place| self.found.get(*place)?.clone())
            .collect()
    }
}

struct Called<'a> {
    at: Instant,
    id: Name,
    call: &'a Call,
}

/// Each call once, though it may be in several records of an answer, and the number of launches that have no id.
fn calls(events: &[Event]) -> (Vec<Called<'_>>, u64) {
    let mut seen = HashSet::new();
    let mut calls = Vec::new();
    let mut without_id = 0;
    for event in events {
        let Content::Answer { launches, .. } = &event.content else {
            continue;
        };
        for LaunchCall { id, kind } in launches {
            match id {
                Some(id) if seen.insert(*id) => calls.push(Called {
                    at: event.at,
                    id: *id,
                    call: kind,
                }),
                Some(_) => {}
                None => without_id += u64::from(!matches!(kind, Call::Command(_))),
            }
        }
    }
    (calls, without_id)
}

/// What the results of the calls say.
#[derive(Default)]
struct Results {
    agents: HashMap<Name, Name>,
    workflow_runs: HashMap<Name, Name>,
    /// With the time at which each is known to have run.
    codex_threads: Vec<(Instant, String)>,
}

/// A command that goes on with threads of Codex. There may be many of them, and many results, so the threads are gone over
/// twice at most.
struct Resuming<'a> {
    at: Instant,
    command: &'a CodexCommand,
    /// A result says that it ended well.
    has_succeeded: bool,
    /// Its output names a thread. Only the first one counts.
    has_named: bool,
}

impl Results {
    fn of(events: &[Event], calls: &[Called<'_>], names: &Names) -> Self {
        let mut starting = HashMap::new();
        let mut resuming = HashMap::new();
        for Called { at, id, call } in calls {
            let Call::Command(Some(command)) = call else {
                continue;
            };
            if command.names_its_thread {
                starting.insert(*id, *at);
            }
            let resumed = Resuming {
                at: *at,
                command,
                has_succeeded: false,
                has_named: false,
            };
            resuming.insert(*id, resumed);
        }
        let mut found = Self::default();
        for event in events {
            let Content::Results(results) = &event.content else {
                continue;
            };
            for result in results {
                if let Some(resumed) = resuming.get_mut(&result.call).filter(|call| call.at <= event.at) {
                    found.codex_threads.extend(resumed.confirmed_by(result, names));
                }
                // A run starts one thread. A later result repeats it, or is of something else.
                if let Some(thread) = result.codex_thread
                    && starting.get(&result.call).is_some_and(|at| *at <= event.at)
                {
                    starting.remove(&result.call);
                    found.codex_threads.push((event.at, names.owned(thread)));
                }
                found.agents.extend(result.agent.map(|agent| (result.call, agent)));
                let run = result.workflow_run.map(|run| (result.call, run));
                found.workflow_runs.extend(run);
            }
        }
        found
    }
}

impl Resuming<'_> {
    /// The threads that this result shows to have run, and that no earlier one did. They ran when the command was called.
    fn confirmed_by(&mut self, result: &ToolResult, names: &Names) -> Vec<(Instant, String)> {
        let succeeds = !result.is_error && !self.has_succeeded;
        let named = result
            .codex_thread
            .filter(|_| self.command.names_resumed_threads && !self.has_named)
            .map(|named| names.text(named));
        if !succeeds && named.is_none() {
            return Vec::new();
        }
        self.has_succeeded |= succeeds;
        self.has_named |= named.is_some();
        // The exit status is the one of the last commands. For the others, Codex itself has to say it.
        let is_confirmed =
            |thread: &&ResumedThread| (thread.shares_exit_status && succeeds) || Some(thread.id.as_str()) == named;
        let confirmed = self.command.resumed.iter().filter(is_confirmed);
        confirmed.map(|thread| (self.at, thread.id.clone())).collect()
    }
}

/// The first ones, each once, and whether there are more.
fn distinct_threads(mut threads: Vec<(Instant, String)>, order: &TextOrder) -> (Vec<String>, bool) {
    threads.sort_by(|(left, _), (right, _)| order.compare(&left.to_string(), &right.to_string()));
    let mut threads = distinct(threads.into_iter().map(|(_, id)| id));
    let is_cut = threads.len() > MAX_CODEX_THREADS;
    threads.truncate(MAX_CODEX_THREADS);
    (threads, is_cut)
}

fn distinct<T: Clone + Eq + Hash>(items: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut seen = HashSet::new();
    items.into_iter().filter(|item| seen.insert(item.clone())).collect()
}

/// The Sessions of the agents, each once.
#[derive(Default)]
struct Children {
    /// `None` for one whose name was cut inside a character.
    found: Vec<Option<String>>,
    places: HashMap<String, usize>,
    /// The same by the names of the agents: many launches may have the same one, and it may be long.
    known: HashMap<Name, usize>,
    /// The ones with a cut name. What is left of it may be the whole name of another one.
    broken: HashMap<Name, usize>,
    /// A call started an agent, and nothing says which one.
    has_lost_results: bool,
}

impl Children {
    /// Gives its place.
    fn add(&mut self, agent: &str) -> usize {
        let id = agent_session_id(agent);
        if let Some(place) = self.places.get(&id) {
            return *place;
        }
        let place = self.found.len();
        self.found.push(Some(id.clone()));
        self.places.insert(id, place);
        place
    }

    fn add_broken(&mut self, agent: Name) -> usize {
        *self.broken.entry(agent).or_insert_with(|| {
            self.found.push(None);
            self.found.len() - 1
        })
    }

    fn add_named(&mut self, agent: Name, names: &Names) -> usize {
        if let Some(place) = self.known.get(&agent) {
            return *place;
        }
        let place = self.add(names.text(agent));
        self.known.insert(agent, place);
        place
    }

    fn add_workflow(&mut self, run: Option<&str>, sidecars: &Sidecars) {
        let mut agents = sidecars.of_workflow(run).peekable();
        self.has_lost_results |= agents.peek().is_none();
        for agent in agents {
            self.add(agent);
        }
    }
}
