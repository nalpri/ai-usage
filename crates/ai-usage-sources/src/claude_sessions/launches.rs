//! The Sessions that a transcript says it started: agents of Claude Code, and threads of Codex.
//!
//! A call names no Session. Its result does, or the file that Claude Code writes beside the transcript of an agent.

use std::collections::{HashMap, HashSet};

use ai_usage_domain::instant::Instant;
use ai_usage_domain::text_order::TextOrder;

use super::launch_evidence::{Launch, LaunchEvidence, LaunchKind, MAX_LAUNCHES};
use super::names::{Name, Names};
use super::record::{Content, Event, LaunchCall, LaunchKind as Call, ToolResult};
use super::shell::{CodexCommand, ResumedThread};
use super::sidecars::{Sidecar, Sidecars, agent_session_id};

const MAX_CODEX_THREADS: usize = 32;
const MAX_CHILDREN: usize = 512;

/// What a transcript and the files beside it say of other Sessions.
pub(super) struct Launches {
    /// Named by the launch itself.
    pub(super) children: Vec<String>,
    /// Named by the files beside the transcript only. A copy of a Session has copies of them, so they say less.
    pub(super) children_beside: Vec<String>,
    pub(super) codex_threads: Vec<String>,
    /// There were more of them.
    pub(super) are_codex_threads_cut: bool,
    /// Another Session may have been started.
    pub(super) is_incomplete: bool,
    /// The calls that have no id, so nothing can say what became of them.
    calls_without_id: u64,
    calls: Vec<Launch>,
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
                    let agent = results.agents.get(id).map(|agent| names.text(*agent));
                    let agent = agent.or_else(|| sidecars.started_by(names.text(*id)));
                    (children.add_result(agent), LaunchKind::Spawn)
                }
                Call::Message { to } => {
                    let to = to.map(|to| names.text(to));
                    (to.map(|to| children.add(to)), LaunchKind::Message)
                }
            };
            if launches.len() >= MAX_LAUNCHES {
                omitted_calls += 1;
                continue;
            }
            launches.push(Launch {
                key: names.owned(*id),
                kind,
                at: *at,
                child_session_id: child,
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
        let kept: HashSet<&str> = children.found.iter().map(String::as_str).collect();
        for launch in &mut launches {
            launch.child_session_id = launch.child_session_id.take().filter(|id| kept.contains(id.as_str()));
        }
        let spawned = launches.iter().filter(|launch| launch.kind == LaunchKind::Spawn);
        let spawned = distinct(spawned.filter_map(|launch| launch.child_session_id.clone()));
        let beside: HashSet<String> = sidecars.read.iter().map(Sidecar::session_id).collect();
        let is_only_beside = |id: &&String| beside.contains(*id) && !spawned.contains(id);
        Self {
            children_beside: children.found.iter().filter(is_only_beside).cloned().collect(),
            children: spawned,
            codex_threads,
            are_codex_threads_cut,
            is_incomplete,
            calls_without_id,
            calls: launches,
        }
    }

    /// `unread_records` is the number of records that may hold another launch.
    pub(super) fn evidence(&self, session_id: &str, unread_records: u64) -> LaunchEvidence {
        let is_complete = !self.is_incomplete && self.calls_without_id == 0 && unread_records == 0;
        LaunchEvidence::new(session_id, self.calls.iter().cloned(), is_complete)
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

/// A command that goes on with threads of Codex, until its results say that it did.
struct Resuming<'a> {
    at: Instant,
    command: &'a CodexCommand,
    /// The thread that its output names.
    named: Option<Name>,
    waiting: Vec<&'a ResumedThread>,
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
                named: None,
                waiting: command.resumed.iter().collect(),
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
    /// The threads that this result shows to have run, each once. They ran when the command was called.
    fn confirmed_by(&mut self, result: &ToolResult, names: &Names) -> Vec<(Instant, String)> {
        if self.command.names_resumed_threads {
            self.named = self.named.or(result.codex_thread);
        }
        let named = self.named.map(|named| names.text(named));
        // The exit status is the one of the last commands. For the others, Codex itself has to say it.
        let is_confirmed = |thread: &&ResumedThread| {
            (thread.shares_exit_status && !result.is_error) || Some(thread.id.as_str()) == named
        };
        let (confirmed, waiting) = self.waiting.iter().copied().partition(is_confirmed);
        self.waiting = waiting;
        let confirmed: Vec<&ResumedThread> = confirmed;
        confirmed
            .into_iter()
            .map(|thread| (self.at, thread.id.clone()))
            .collect()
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

fn distinct(texts: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    texts.into_iter().filter(|text| seen.insert(text.clone())).collect()
}

/// The Sessions of the agents, each once.
#[derive(Default)]
struct Children {
    found: Vec<String>,
    seen: HashSet<String>,
    /// A call started an agent, and nothing says which one.
    has_lost_results: bool,
}

impl Children {
    fn add(&mut self, agent: &str) -> String {
        let id = agent_session_id(agent);
        if self.seen.insert(id.clone()) {
            self.found.push(id.clone());
        }
        id
    }

    fn add_result(&mut self, agent: Option<&str>) -> Option<String> {
        self.has_lost_results |= agent.is_none();
        agent.map(|agent| self.add(agent))
    }

    fn add_workflow(&mut self, run: Option<&str>, sidecars: &Sidecars) {
        let mut agents = sidecars.of_workflow(run).peekable();
        self.has_lost_results |= agents.peek().is_none();
        for agent in agents {
            self.add(agent);
        }
    }
}
