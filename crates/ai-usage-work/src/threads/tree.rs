//! Which Session of a task started which.
//!
//! A linked Session stands at the top unless another one of the task started it. The records can contradict themselves: two
//! Sessions that each name the other as their parent still show, under one of them, and the task then says that it is not
//! whole.

use std::collections::{HashMap, HashSet};

use ai_usage_store::text_order::TextOrder;
use ai_usage_store::work::sessions::{Evidence, LinkedSession, MAX_CHILDREN};

/// The Sessions at the top that are shown.
const MAX_ROOTS: usize = 100;

pub(super) struct Tree {
    /// The one that began last first.
    pub(super) roots: Vec<Node>,
    /// The place of the Session that started each one, when the evidence has it too.
    parents: Vec<Option<usize>>,
    /// The keys of the Sessions that another harness says it started.
    pub(super) delegated: HashSet<String>,
    /// Whether a Session is left out, or stands where the records do not put it.
    pub(super) is_cut: bool,
}

/// A Session, by its place in the evidence, and those that it started.
pub(super) struct Node {
    pub(super) session: usize,
    pub(super) children: Vec<Self>,
}

impl Node {
    /// This Session and all below it.
    pub(super) fn visit(&self, visit: &mut impl FnMut(usize)) {
        visit(self.session);
        for child in &self.children {
            child.visit(visit);
        }
    }
}

struct Lineage {
    keys: Vec<String>,
    /// The place of the Session that started each one, when it is there too.
    parents: Vec<Option<usize>>,
    children: Vec<Vec<usize>>,
    /// Whether a Session can be shown: one without a start cannot.
    is_dated: Vec<bool>,
    /// Whether a Session may stand at the top.
    can_be_root: Vec<bool>,
}

impl Tree {
    /// `linked` are the keys of the Sessions that the task has by itself.
    pub(super) fn of(evidence: &Evidence, linked: &HashSet<&str>, order: &TextOrder) -> Self {
        let keys: Vec<String> = evidence.sessions.iter().map(LinkedSession::key).collect();
        let places: HashMap<&str, usize> = keys.iter().enumerate().map(|(at, key)| (key.as_str(), at)).collect();
        let mut delegated_by: HashMap<String, usize> = HashMap::new();
        for (at, (session, key)) in evidence.sessions.iter().zip(&keys).enumerate() {
            if session.harness == "claude" && linked.contains(key.as_str()) {
                for id in &session.delegated {
                    delegated_by.entry(session.key_of("codex", id)).or_insert(at);
                }
            }
        }
        let parents: Vec<Option<usize>> = evidence
            .sessions
            .iter()
            .zip(&keys)
            .map(|(session, key)| match session.parent_key() {
                Some(parent) => places.get(parent.as_str()).copied(),
                None => delegated_by.get(key).copied(),
            })
            .collect();
        let is_dated: Vec<bool> = evidence
            .sessions
            .iter()
            .map(|session| began_at(session).is_some())
            .collect();
        let has = |at: usize| is_dated.get(at) == Some(&true);
        let mut is_cut = is_dated.contains(&false);
        let mut children: Vec<Vec<usize>> = vec![Vec::new(); keys.len()];
        for (at, parent) in parents.iter().enumerate() {
            let Some(parent) = parent.filter(|parent| *parent != at && has(at) && has(*parent)) else {
                continue;
            };
            match children.get_mut(parent) {
                Some(siblings) if siblings.len() < MAX_CHILDREN => siblings.push(at),
                Some(_) | None => is_cut = true,
            }
        }
        let can_be_root = keys
            .iter()
            .enumerate()
            .map(|(at, key)| linked.contains(key.as_str()) && !delegated_by.contains_key(key) && has(at))
            .collect();
        let lineage = Lineage {
            keys,
            parents,
            children,
            is_dated,
            can_be_root,
        };
        let mut roots = lineage.roots(linked, &delegated_by, &mut is_cut);
        roots.sort_by(|left, right| {
            let began = |node: &Node| evidence.sessions.get(node.session).and_then(began_at);
            let key = |node: &Node| lineage.keys.get(node.session).map_or("", String::as_str);
            began(right)
                .cmp(&began(left))
                .then_with(|| order.compare(key(left), key(right)))
        });
        is_cut |= roots.len() > MAX_ROOTS;
        roots.truncate(MAX_ROOTS);
        Self {
            roots,
            parents: lineage.parents,
            delegated: delegated_by.into_keys().collect(),
            is_cut,
        }
    }
}

impl Tree {
    /// The place of the Session that started the one at this place.
    pub(super) fn parent(&self, at: usize) -> Option<usize> {
        self.parents.get(at).copied().flatten()
    }
}

/// When a Session began, as Claude Desktop says, or else its own records.
pub(super) fn began_at(session: &LinkedSession) -> Option<ai_usage_domain::instant::Instant> {
    let desktop = session.desktop.as_ref();
    desktop.map(|desktop| desktop.created_at).or(session.started_at)
}

impl Lineage {
    fn is(flags: &[bool], at: usize) -> bool {
        flags.get(at) == Some(&true)
    }

    fn parent(&self, at: usize) -> Option<usize> {
        self.parents.get(at).copied().flatten()
    }

    fn roots(&self, linked: &HashSet<&str>, delegated: &HashMap<String, usize>, is_cut: &mut bool) -> Vec<Node> {
        let mut shown = HashSet::new();
        let mut roots = Vec::new();
        for at in 0..self.keys.len() {
            let has_parent = self.parent(at).is_some_and(|parent| Self::is(&self.is_dated, parent));
            if Self::is(&self.can_be_root, at) && !has_parent {
                roots.push(self.nest(at, &mut shown));
            }
        }
        let mut of_cycles = None;
        for (at, key) in self.keys.iter().enumerate() {
            let is_of_task = linked.contains(key.as_str()) || delegated.contains_key(key);
            if !Self::is(&self.is_dated, at) || shown.contains(&at) || !is_of_task {
                continue;
            }
            *is_cut = true;
            if of_cycles.get_or_insert_with(|| self.roots_of_cycles()).contains(&at) {
                roots.push(self.nest(at, &mut shown));
            }
        }
        roots
    }

    fn nest(&self, at: usize, shown: &mut HashSet<usize>) -> Node {
        shown.insert(at);
        let children = self.children.get(at).into_iter().flatten();
        let children: Vec<usize> = children.copied().filter(|child| !shown.contains(child)).collect();
        Node {
            session: at,
            children: children.into_iter().map(|child| self.nest(child, shown)).collect(),
        }
    }

    /// One Session for each circle of parents, the first one of the evidence that can stand at the top. Where none of the
    /// circle can, the nearest one below it that can.
    fn roots_of_cycles(&self) -> HashSet<usize> {
        let mut seen = HashSet::new();
        let mut hidden = HashSet::new();
        let mut roots = HashSet::new();
        for start in 0..self.keys.len() {
            let mut path = Vec::new();
            let mut next = Some(start);
            while let Some(at) = next.filter(|at| seen.insert(*at)) {
                path.push(at);
                next = self.parent(at);
            }
            let Some(end) = next else {
                continue;
            };
            let cycle = path.iter().position(|at| *at == end);
            let circle = cycle.and_then(|cycle| path.get(cycle..)).unwrap_or_default();
            let first = circle.iter().filter(|at| Self::is(&self.can_be_root, **at)).min();
            if let Some(first) = first {
                roots.insert(*first);
            } else if cycle.is_some() || hidden.contains(&end) {
                for at in path.into_iter().rev() {
                    if Self::is(&self.can_be_root, at) {
                        roots.insert(at);
                        break;
                    }
                    hidden.insert(at);
                }
            }
        }
        roots
    }
}
