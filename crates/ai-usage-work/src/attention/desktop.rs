//! Families only follow the parent named by Desktop, on the same machine.
use super::{
    DesktopSession, HashMap, HashSet, Instant, MAX_FACTS, Names, Query, Value, basename, checkout, digest,
    external::Index, interpretation, json, names, string, trimmed,
};
use ai_usage_domain::desktop_session::{Declaration, Format, LastTurn, SideNote, TurnStatus};
use ai_usage_domain::json_output::members_in_order;
use ai_usage_store::work::sessions::attention::{Registry, Report};

pub(super) struct Group<'a> {
    pub root: &'a DesktopSession,
    pub latest: Instant,
    pub names: Names<'a>,
    pub missing: bool,
    children: Vec<&'a DesktopSession>,
}

pub(super) struct Desktop<'a> {
    registry: &'a Registry,
    report: &'a Report,
    input: Query<'a>,
    sessions: HashMap<(&'a str, &'a str), &'a DesktopSession>,
}
pub(super) struct Linked {
    pub evidence: Vec<String>,
    pub phrase: String,
}
pub(super) struct Earlier<'a> {
    pub id: String,
    pub declaration: &'a Declaration,
    pub replaced: Instant,
}

fn identity(s: &DesktopSession) -> (&str, &str) {
    (&s.machine_id, &s.desktop_session_id)
}

fn provenance(s: &DesktopSession) -> Value {
    json!({
        "coverage": if s.format == Format::V1 { "complete" } else { "partial" },
        "machineId": s.machine_id,
        "observedAt": s.file_modified_at,
        "source": "claude-desktop",
    })
}

fn turn_fact(s: &DesktopSession, turn: &LastTurn, at: Instant) -> Value {
    json!({
        "declaredAt": at,
        "desktopSessionId": s.desktop_session_id,
        "detail": turn.detail,
        "id": format!("{}:declared-turn", s.desktop_session_id),
        "kind": "declared-turn",
        "needsAction": turn.needs_action,
        "provenance": provenance(s),
        "status": turn.status,
    })
}

fn note_id(root: &DesktopSession, n: &SideNote) -> String {
    format!("{}:note:{}:{}", root.desktop_session_id, n.session_id, n.at)
}

impl<'a> Desktop<'a> {
    pub(super) fn new(registry: &'a Registry, report: &'a Report, input: Query<'a>) -> Self {
        Self {
            registry,
            report,
            input,
            sessions: registry.sessions.iter().map(|s| (identity(s), s)).collect(),
        }
    }

    pub(super) fn groups(&self) -> Vec<Group<'a>> {
        let mut positions = HashMap::new();
        let mut groups = Vec::new();
        for session in &self.registry.sessions {
            let mut root = session;
            let mut visited = HashSet::from([identity(root)]);
            let mut missing = false;
            while let Some(parent) = &root.spawned_from {
                let Some(&next) = self.sessions.get(&(&root.machine_id, &parent.session_id)) else {
                    missing = true;
                    break;
                };
                if !visited.insert(identity(next)) {
                    break;
                }
                root = next;
            }
            let at = *positions.entry(identity(root)).or_insert_with(|| {
                groups.push((root, missing, Vec::new()));
                groups.len() - 1
            });
            if !std::ptr::eq(root, session) {
                groups[at].2.push(session);
            }
        }
        groups
            .into_iter()
            .map(|(root, missing, children)| {
                let members = std::iter::once(root).chain(children.iter().copied());
                let latest = members
                    .clone()
                    .map(|s| s.last_activity_at)
                    .max()
                    .unwrap_or(root.last_activity_at);
                Group {
                    root,
                    latest,
                    names: names(members, std::iter::empty()),
                    children,
                    missing,
                }
            })
            .collect()
    }

    fn history(&self, s: &DesktopSession) -> &[Declaration] {
        self.registry
            .history
            .get(&(s.machine_id.clone(), s.desktop_session_id.clone()))
            .map_or(&[], Vec::as_slice)
    }

    fn declared(&self, s: &DesktopSession) -> Option<Instant> {
        let key = s.last_turn.as_ref()?.key().ok()?;
        Some(
            self.history(s)
                .iter()
                .find(|d| d.key == key && d.superseded.is_none())
                .map_or(s.last_activity_at, |d| d.declared_at),
        )
    }

    fn earlier(&self, s: &DesktopSession, facts: &mut Vec<Value>) -> Vec<Earlier<'_>> {
        let mut earlier: Vec<_> = self
            .history(s)
            .iter()
            .rev()
            .filter_map(|d| {
                let replaced = d.superseded.as_ref()?.at;
                if !interpretation::request(d.status, d.needs_action.as_deref()) {
                    return None;
                }
                Some(Earlier {
                    id: format!("{}:declared-turn:{}", s.desktop_session_id, digest(&d.key)),
                    declaration: d,
                    replaced,
                })
            })
            .take(3)
            .collect();
        earlier.reverse();
        for e in &earlier {
            let d = e.declaration;
            facts.push(json!({
                "declaredAt": d.declared_at,
                "desktopSessionId": s.desktop_session_id,
                "detail": d.detail,
                "id": e.id,
                "kind": "declared-turn",
                "needsAction": d.needs_action,
                "provenance": {
                    "coverage": "complete",
                    "machineId": s.machine_id,
                    "observedAt": d.first_observed_at,
                    "source": "claude-desktop",
                },
                "status": d.status,
            }));
        }
        earlier
    }

    fn linked(&self, g: &Group<'_>, at: Instant, facts: &mut Vec<Value>) -> Vec<Linked> {
        let s = g.root;
        let mut notes = HashMap::new();
        let mut ids = vec![];
        for c in &g.children {
            if c.spawned_from
                .as_ref()
                .is_some_and(|p| p.session_id == s.desktop_session_id)
            {
                ids.push(c.desktop_session_id.as_str());
            }
        }
        for n in &s.side_session_notes {
            let known = notes.entry(n.session_id.as_str()).or_insert(n);
            if n.at > known.at {
                *known = n;
            }
            if !ids.contains(&n.session_id.as_str()) {
                ids.push(&n.session_id);
            }
        }
        let mut links = vec![];
        for id in ids {
            let child = self.sessions.get(&(s.machine_id.as_str(), id)).copied();
            let note = notes.get(id);
            let mut evidence = vec![];
            let link = if let Some(c) = child.filter(|c| {
                c.created_at > at
                    && c.spawned_from
                        .as_ref()
                        .is_some_and(|p| p.session_id == s.desktop_session_id)
            }) {
                format!("started from this session at {}", c.created_at)
            } else if let Some(n) = note.filter(|n| n.at > at) {
                evidence.push(note_id(s, n));
                format!("reported to this session at {}", n.at)
            } else {
                continue;
            };
            let title = child
                .map(|s| &s.title)
                .or_else(|| note.map(|n| &n.title))
                .map_or(id, String::as_str);
            let mut state = "no declaration read".to_owned();
            if let Some(c) = child
                && let (Some(t), Some(date)) = (&c.last_turn, self.declared(c))
            {
                let fact = turn_fact(c, t, date);
                evidence.push(string(&fact, "id").into());
                facts.push(fact);
                state = format!("declared {} at {date}", t.status.as_str().replace('_', " "));
            }
            links.push(Linked {
                evidence,
                phrase: format!("“{title}” ({link}; {state})"),
            });
        }
        links
    }

    pub(super) fn root(&self, g: &Group<'_>, index: &Index<'_>) -> Value {
        let s = g.root;
        let id = &s.desktop_session_id;
        let p = provenance(s);
        let at = self.declared(s);
        let mut facts = vec![];
        let declared = if let (Some(t), Some(date)) = (&s.last_turn, at) {
            facts.push(turn_fact(s, t, date));
            json!({
                "at": date,
                "detail": t.detail,
                "needsAction": t.needs_action,
                "status": t.status,
            })
        } else {
            Value::Null
        };
        let earlier = self.earlier(s, &mut facts);
        for (kind, text) in [
            ("wrap-up", &s.wrap_up_description),
            ("turn-report", &s.last_turn_report),
        ] {
            if let Some(text) = text {
                facts.push(json!({
                    "at": s.last_activity_at,
                    "id": format!("{id}:{kind}"),
                    "kind": kind,
                    "provenance": p,
                    "text": text,
                }));
            }
        }
        let linked = at.map(|date| self.linked(g, date, &mut facts)).unwrap_or_default();
        declared_requests(g, &mut facts);
        index.add(g, &mut facts);
        for offer in &s.open_suggestions {
            facts.push(json!({
                "createdAt": offer.created_at,
                "id": format!("{id}:proposal:{}", offer.id),
                "kind": "proposal",
                "provenance": p,
                "resolution": "open",
                "suggestionId": offer.id,
                "title": offer.title,
                "tldr": offer.tldr,
            }));
        }
        for (key, resolution) in members_in_order(&s.resolved_suggestions) {
            facts.push(json!({
                "createdAt": null,
                "id": format!("{id}:proposal:{key}"),
                "kind": "proposal",
                "provenance": p,
                "resolution": resolution,
                "suggestionId": key,
                "title": key,
                "tldr": null,
            }));
        }
        for branch in &s.written_branches {
            facts.push(json!({
                "branch": branch,
                "id": format!("{id}:branch:{branch}"),
                "kind": "written-branch",
                "provenance": p,
            }));
        }
        for (i, n) in s.side_session_notes.iter().enumerate() {
            let key = note_id(s, n);
            if i + 5 >= s.side_session_notes.len() || linked.iter().any(|l| l.evidence.contains(&key)) {
                facts.push(json!({
                    "at": n.at,
                    "id": key,
                    "kind": "side-session-note",
                    "provenance": p,
                    "report": n.report,
                    "sessionId": n.session_id,
                    "title": n.title,
                }));
            }
        }
        if g.missing
            && let Some(parent) = &s.spawned_from
        {
            facts.push(json!({
                "desktopSessionId": parent.session_id,
                "id": format!("{id}:spawned-from"),
                "kind": "spawned-from",
                "provenance": p,
                "taskId": parent.task_id,
                "title": parent.title,
            }));
        }
        let cut = bound(&mut facts);
        let row = self
            .report
            .joined
            .get(&(s.machine_id.clone(), s.cli_session_id.clone()));
        let result = interpretation::Input {
            group: g,
            at,
            earlier: &earlier,
            linked: &linked,
            facts: &facts,
            cut,
            unmatched: row.is_none() && self.report.revision.is_some(),
            query: self.input,
        }
        .read(index);
        let count = |status| {
            g.children
                .iter()
                .filter(|c| c.last_turn.as_ref().is_some_and(|t| t.status == status))
                .count()
        };
        let titles: Vec<_> = g.children.iter().take(5).map(|c| &c.title).collect();
        json!({
            "age": {
                "createdAt": s.created_at,
                "declaredAt": at,
                "lastActivityAt": s.last_activity_at,
                "lastObservedAt": s.file_modified_at,
            },
            "archived": s.archived,
            "attention": result.attention,
            "children": {
                "blocked": count(TurnStatus::Blocked),
                "completed": count(TurnStatus::Completed),
                "count": g.children.len(),
                "reviewReady": count(TurnStatus::ReviewReady),
                "titles": titles,
            },
            "declared": declared,
            "desktopSessionId": id,
            "facts": facts,
            "interpretations": result.readings,
            "key": {
                "harness": "claude",
                "machineId": s.machine_id,
                "sourceSessionId": s.cli_session_id,
            },
            "project": {
                "branch": s.branch,
                "checkoutPath": checkout(s),
                "label": basename(s.origin_cwd.as_deref().unwrap_or(&s.cwd)),
                "servedLabel": row.map(|r|&r.project),
                "worktreeName": s.worktree_path.as_deref().map(basename),
            },
            "reconsidered": result.reconsidered,
            "session": row.map(|r|json!({ "campaignKey": r.campaign, "rowId": r.id })),
            "title": s.title,
            "titleSource": s.title_source,
        })
    }
}

fn declared_requests(g: &Group<'_>, facts: &mut Vec<Value>) {
    let mut root_links = HashSet::new();
    for (s, by) in std::iter::once((g.root, "root")).chain(
        g.children
            .iter()
            .filter(|c| checkout(c) != checkout(g.root))
            .map(|&s| (s, "child")),
    ) {
        for p in &s.declared_pull_requests {
            let key = (trimmed(&p.host).to_lowercase(), trimmed(&p.repository), p.number);
            if by == "root" {
                root_links.insert(key);
            } else if root_links.contains(&key) {
                continue;
            }
            facts.push(json!({
                "branch": p.branch,
                "declaredBy": by,
                "host": p.host,
                "id": format!("{}:pr:{}/{}#{}", s.desktop_session_id, p.host, p.repository, p.number),
                "kind": "declared-pull-request",
                "lastActivityAt": s.last_activity_at,
                "number": p.number,
                "provenance": provenance(s),
                "repository": p.repository,
                "state": p.state,
                "url": p.url,
            }));
        }
    }
}

// Prefer declarations, then observations. Keep the original order of the survivors.
fn bound(facts: &mut Vec<Value>) -> usize {
    let cut = facts.len().saturating_sub(MAX_FACTS);
    if cut > 0 {
        let tier = |f: &Value| match string(f, "kind") {
            "declared-turn" => 0,
            "pull-request" | "checkout-status" | "jira-issue" => 1,
            _ => 2,
        };
        let mut counts = [0usize; 3];
        for f in &*facts {
            counts[tier(f)] += 1;
        }
        let mut room = MAX_FACTS;
        for count in &mut counts {
            *count = room.min(*count);
            room -= *count;
        }
        facts.retain(|f| {
            let n = &mut counts[tier(f)];
            if *n == 0 {
                return false;
            }
            *n -= 1;
            true
        });
    }
    cut
}

#[cfg(test)]
mod tests {
    use super::{MAX_FACTS, bound, json};
    #[test]
    fn declarations_and_observations_survive_before_notes_in_original_order() {
        let mut facts = vec![json!({"kind":"side-session-note"}); MAX_FACTS];
        facts.push(json!({"kind":"checkout-status"}));
        facts.push(json!({"kind":"declared-turn"}));
        assert_eq!(bound(&mut facts), 2);
        assert_eq!(facts.len(), MAX_FACTS);
        assert_eq!(facts[MAX_FACTS - 2]["kind"], "checkout-status");
        assert_eq!(facts[MAX_FACTS - 1]["kind"], "declared-turn");
    }
}
