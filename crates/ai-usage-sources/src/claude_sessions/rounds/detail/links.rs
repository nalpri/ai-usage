//! A launch reaches the same round as the answer carrying it, even in a later streamed block.
use super::{Counted, Graph, Names, Round, Sidecars, complete, fact};
use crate::claude_sessions::{
    graph::Ancestry, launches::LaunchRecords, record::LaunchKind, sidecars::agent_session_id,
};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Links {
    pub(super) children: Vec<Value>,
    pub(super) interactions: Vec<Value>,
    places: HashMap<String, usize>,
    missing: usize,
    unreadable: u64,
    unplaced: bool,
    omitted: usize,
}

impl Links {
    pub(super) fn of(
        records: &LaunchRecords<'_>,
        names: &Names,
        graph: &Graph,
        c: &Counted,
        places: &HashMap<Round, usize>,
    ) -> Self {
        let sidecars = records.sidecars;
        let mut links = Self {
            unreadable: sidecars.unreadable,
            ..Self::default()
        };
        let results = &records.results;
        let targets = c.prompts.by_uuid.keys().copied().collect();
        let mut ancestry = Ancestry::new(graph, &targets);
        for call in &records.calls {
            let id = names.text(call.id);
            let event = call.event;
            let index = graph
                .identity(event)
                .and_then(|uuid| {
                    c.placed
                        .rounds
                        .get(&uuid)
                        .copied()
                        .or_else(|| c.prompts.round_of(event, graph, &mut ancestry))
                })
                .and_then(|key| places.get(&key))
                .copied();
            let label = call.launch.label.map(|l| names.text(l));
            let agent_type = call.launch.agent_type.map(|l| names.text(l));
            let child = match call.call {
                LaunchKind::Command(_) => continue,
                LaunchKind::Workflow => {
                    let run = results.workflow_runs.get(&call.id).map(|name| names.text(*name));
                    let mut agents = sidecars.of_workflow(run).peekable();
                    links.missing += usize::from(agents.peek().is_none());
                    for agent in agents {
                        links.child(
                            &agent.agent,
                            index,
                            agent.description.as_deref(),
                            agent.agent_type.as_deref(),
                            sidecars,
                            true,
                        );
                    }
                    None
                }
                LaunchKind::Agent => {
                    let found = results.agents.get(&call.id).map(|name| names.text(*name));
                    let agent = found.or_else(|| sidecars.started_by(id));
                    links.missing += usize::from(agent.is_none());
                    agent.and_then(|agent| links.child(agent, index, label, agent_type, sidecars, found.is_none()))
                }
                LaunchKind::Message { to } => {
                    to.and_then(|name| links.child(names.text(name), None, None, None, sidecars, false))
                }
            };
            links.unplaced |= index.is_none();
            if links.interactions.len() >= 2048 {
                links.omitted += 1;
                continue;
            }
            let kind = if matches!(call.call, LaunchKind::Message { .. }) {
                "message"
            } else {
                "spawn"
            };
            links.interactions.push(json!({
                "at": event.at,
                "childSourceSessionId": child,
                "kind": kind,
                "label": label,
                "turnIndex": index,
                "toolUseId": id,
            }));
        }
        for meta in &sidecars.read {
            if !links.places.contains_key(&agent_session_id(&meta.agent)) {
                links.child(&meta.agent, None, None, None, sidecars, true);
            }
        }
        links
    }

    fn child(
        &mut self,
        agent: &str,
        index: Option<usize>,
        label: Option<&str>,
        kind: Option<&str>,
        sidecars: &Sidecars,
        meta: bool,
    ) -> Option<String> {
        let id = agent_session_id(agent);
        let next = self.places.len();
        let position = *self.places.entry(id.clone()).or_insert(next);
        if position >= 512 {
            return None;
        }
        let info = sidecars.read.iter().rfind(|s| s.agent == agent);
        let description = label.or_else(|| info?.description.as_deref());
        let agent_type = kind.or_else(|| info?.agent_type.as_deref());
        if let Some(child) = self.children.get_mut(position) {
            if child["spawnTurnIndex"].is_null() {
                child["spawnTurnIndex"] = json!(index);
            }
            if child["label"].is_null() {
                child["label"] = json!(description);
            }
            if child["agentType"].is_null() {
                child["agentType"] = json!(agent_type);
            }
        } else {
            self.children.push(json!({
                "sourceSessionId": id,
                "agentType": agent_type,
                "label": description,
                "spawnTurnIndex": index,
                "evidence": if meta { "claude-agent-meta" } else { "claude-agent-link" },
            }));
        }
        Some(id)
    }

    pub(super) fn discovery(&self, threads: usize) -> Value {
        let lost = self.places.len() - self.children.len() + threads;
        let mut reasons = vec![];
        if self.missing > 0 {
            reasons.push("child-result-missing");
        }
        if self.unreadable > 0 {
            reasons.push("child-metadata-unreadable");
        }
        if lost > 0 {
            reasons.push("child-budget");
        }
        if reasons.is_empty() {
            complete()
        } else {
            fact(
                "partial",
                Some((self.missing + lost) as u64 + self.unreadable),
                &reasons,
            )
        }
    }
    pub(super) fn attribution(&self) -> Value {
        let mut reasons = vec![];
        if self.unplaced {
            reasons.push("unattributed-activity");
        }
        if self.omitted > 0 {
            reasons.push("interaction-budget");
        }
        if reasons.is_empty() {
            complete()
        } else {
            fact("partial", Some(self.omitted as u64), &reasons)
        }
    }
}
