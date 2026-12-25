//! Which project each Session belongs to, and what a report says of each project. The counterpart of
//! `packages/report-data/src/project-projection.ts`.
//!
//! Sessions come from sources: a directory of a machine, or a name where no directory is known. A project is a group of
//! the configuration, an older alias, or one source by itself.

pub mod git_files;

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use ai_usage_config::sections::project_aliases::ProjectAlias;
use ai_usage_config::sections::project_groups::{ProjectGroup, ProjectSelector};
use ai_usage_domain::project::{AliasPattern, Selector, SourceFacts, label_with_machine, source_id};
use ai_usage_domain::provenance::InvalidPrice;
use ai_usage_domain::served_row::ProjectAssignment;
use ai_usage_domain::usage_row::UsageRow;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::text_order::TextOrder;
use git_files::repository_of_worktree;

const UNKNOWN: &str = "(unknown)";
const UNKNOWN_MACHINE: &str = "Unknown machine";

/// The sources of the Sessions so far.
#[derive(Default)]
pub struct Sources {
    sources: Vec<Source>,
    by_id: HashMap<String, usize>,
    /// The disk is asked once about a directory, whatever number of Sessions ran there.
    places: HashMap<Place, usize>,
}

/// Where a Session says that it ran.
#[derive(Clone, Eq, Hash, PartialEq)]
struct Place {
    machine_id: String,
    path: String,
    project: String,
    is_local: bool,
}

#[derive(Default)]
struct Source {
    id: String,
    machine_id: String,
    machine: String,
    project: String,
    path: String,
    /// The harnesses, in the order they came in, as they are shown.
    harnesses: Vec<String>,
    totals: Totals,
    /// In the order of the Sessions, since the sum of a group goes over the Sessions of all its sources.
    known_costs: Vec<f64>,
}

#[derive(Clone, Copy, Default)]
struct Totals {
    cache: u64,
    fresh: u64,
    lines_added: u64,
    lines_deleted: u64,
    priced: usize,
    sessions: usize,
    tokens: u64,
    tools: u64,
    turns: u64,
}

impl Totals {
    fn add(&mut self, other: Self) {
        self.cache = self.cache.saturating_add(other.cache);
        self.fresh = self.fresh.saturating_add(other.fresh);
        self.lines_added = self.lines_added.saturating_add(other.lines_added);
        self.lines_deleted = self.lines_deleted.saturating_add(other.lines_deleted);
        self.priced += other.priced;
        self.sessions += other.sessions;
        self.tokens = self.tokens.saturating_add(other.tokens);
        self.tools = self.tools.saturating_add(other.tools);
        self.turns = self.turns.saturating_add(other.turns);
    }
}

impl Sources {
    /// Counts a Session, and says which source it comes from. `is_local` tells the ones that were read on this machine,
    /// whose directories can be looked at.
    pub fn add(&mut self, row: &UsageRow, is_local: bool) -> Result<usize, InvalidPrice> {
        let path = row.source.path().unwrap_or_default();
        let project = [row.project.as_str(), basename(path), UNKNOWN];
        let place = Place {
            machine_id: row.source.machine_id.clone().unwrap_or_default(),
            path: path.to_owned(),
            project: project
                .into_iter()
                .find(|name| !name.is_empty())
                .unwrap_or_default()
                .to_owned(),
            is_local,
        };
        let index = match self.places.get(&place) {
            Some(index) => *index,
            None => self.source_at(place, row),
        };
        if let Some(source) = self.sources.get_mut(index) {
            source.totals.add(Totals {
                cache: row.tok_cr,
                fresh: row.fresh_tokens(),
                lines_added: row.lines_added.unwrap_or(0),
                lines_deleted: row.lines_deleted.unwrap_or(0),
                priced: usize::from(row.cost_known),
                sessions: 1,
                tokens: row.token_total(),
                tools: row.tools,
                turns: row.turns,
            });
            source.known_costs.push(row.api_price()?.known_cost);
            if !source.harnesses.contains(&row.harness) {
                source.harnesses.push(row.harness.clone());
            }
        }
        Ok(index)
    }

    fn source_at(&mut self, place: Place, row: &UsageRow) -> usize {
        let repository = place.is_local.then(|| repository_of_worktree(&place.path)).flatten();
        let (project, path) = match repository {
            Some(repository) => {
                let name = Some(basename(&repository)).filter(|name| !name.is_empty());
                (name.unwrap_or(&place.project).to_owned(), repository)
            }
            None => (place.project.clone(), place.path.clone()),
        };
        let id = source_id(&place.machine_id, &path, &project);
        let next = self.sources.len();
        let index = *self.by_id.entry(id.clone()).or_insert(next);
        if index == next {
            // It is named by its first Session.
            self.sources.push(Source {
                id,
                machine_id: place.machine_id.clone(),
                machine: row
                    .source
                    .machine_label
                    .as_deref()
                    .unwrap_or(UNKNOWN_MACHINE)
                    .to_owned(),
                project,
                path,
                ..Source::default()
            });
        }
        self.places.insert(place, index);
        index
    }
}

/// The projects of a report.
pub struct Projects {
    pub projects: Vec<Project>,
    pub warnings: Vec<Value>,
    /// The project of each source, without what the Session itself says.
    pub assignments: Vec<ProjectAssignment>,
}

/// What a report says of a project.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    cache: u64,
    cost: f64,
    fresh: u64,
    grouped: bool,
    id: String,
    lines_added: u64,
    lines_deleted: u64,
    name: String,
    priced: usize,
    sessions: usize,
    sources: Vec<ProjectSource>,
    tokens: u64,
    tools: u64,
    turns: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSource {
    /// Always empty: a report does not read the remotes.
    git_remote: &'static str,
    id: String,
    machine_id: String,
    machine_label: String,
    project: String,
    sessions: usize,
    source_path: String,
    tokens: u64,
}

impl Projects {
    /// `group_configs` are the groups as they were written, which a warning quotes.
    pub fn of(
        sources: Sources,
        groups: &[ProjectGroup],
        group_configs: &Value,
        aliases: &[ProjectAlias],
        order: &TextOrder,
    ) -> Self {
        let sources = sources.sources;
        let mut shown: Vec<usize> = (0..sources.len()).collect();
        shown.sort_by(|left, right| match (sources.get(*left), sources.get(*right)) {
            (Some(left), Some(right)) => left.compare(right, order),
            _ => Ordering::Equal,
        });
        let mut grouping = Grouping {
            projects: Self {
                projects: Vec::new(),
                warnings: Vec::new(),
                assignments: vec![ProjectAssignment::default(); sources.len()],
            },
            is_grouped: vec![false; sources.len()],
            shown,
            sources,
        };
        for (position, group) in groups.iter().enumerate() {
            let written = group_configs.get(position).and_then(|group| group.get("sources"));
            grouping.add_group(group, written.unwrap_or(&Value::Null));
        }
        for alias in aliases {
            grouping.add_alias(alias);
        }
        grouping.finish()
    }
}

struct Grouping {
    projects: Projects,
    is_grouped: Vec<bool>,
    /// The sources in the order they are shown in.
    shown: Vec<usize>,
    sources: Vec<Source>,
}

impl Grouping {
    fn add_group(&mut self, group: &ProjectGroup, written: &Value) {
        let ProjectGroup { id, name, sources } = group;
        let mut members: Vec<usize> = Vec::new();
        let mut is_member: HashSet<usize> = HashSet::new();
        let mut unmatched: Vec<(String, Value)> = Vec::new();
        for (position, selector) in sources.iter().enumerate() {
            let selector = selector_of(selector);
            let matched = self.matching(|source| selector.matches(&source.facts()));
            let count = matched.len();
            if count == 0 {
                let written = written.get(position).cloned().unwrap_or(Value::Null);
                unmatched.push((selector.label(), written));
            } else if count > 1 {
                let label = selector.label();
                let message = format!("Project group \"{name}\" selector matched {count} sources: {label}");
                self.warn("broad-selector", message, id, name, None);
            }
            members.extend(matched.into_iter().filter(|source| is_member.insert(*source)));
        }
        if members.is_empty() {
            let message = format!("Project group \"{name}\" matches no sources.");
            self.warn("unmatched-group", message, id, name, Some(written.clone()));
            return;
        }
        if !unmatched.is_empty() {
            let (labels, selectors): (Vec<String>, Vec<Value>) = unmatched.into_iter().unzip();
            let message = format!(
                "Project group \"{name}\" has unmatched selectors: {}",
                labels.join("; ")
            );
            self.warn("partial-group", message, id, name, Some(Value::Array(selectors)));
        }
        self.add_project(&format!("group:{id}"), name, true, &members);
    }

    /// Names what no group took.
    fn add_alias(&mut self, alias: &ProjectAlias) {
        let patterns: Vec<AliasPattern> = alias.matches.iter().map(|pattern| AliasPattern::new(pattern)).collect();
        let is_named = |text: &str| patterns.iter().any(|pattern| pattern.matches(text));
        let mut members = self.matching(|source| is_named(&source.path) || is_named(&source.project));
        members.retain(|source| self.is_grouped.get(*source) == Some(&false));
        if members.is_empty() {
            return;
        }
        let name = &alias.name;
        let message = format!("Legacy project alias \"{name}\" was applied as a report-time project group.");
        self.warn("legacy-alias", message, name, name, None);
        self.add_project(&format!("legacy-alias:{name}"), name, true, &members);
    }

    fn matching(&self, is_wanted: impl Fn(&Source) -> bool) -> Vec<usize> {
        let is_wanted = |index: &usize| self.sources.get(*index).is_some_and(&is_wanted);
        self.shown.iter().copied().filter(is_wanted).collect()
    }

    fn warn(&mut self, reason: &str, message: String, group_id: &str, name: &str, selectors: Option<Value>) {
        let mut warning = Map::from_iter([
            ("message".to_owned(), Value::from(message)),
            ("operation".to_owned(), Value::from("projectGrouping")),
            ("reason".to_owned(), Value::from(reason)),
            ("groupId".to_owned(), Value::from(group_id)),
            ("groupName".to_owned(), Value::from(name)),
        ]);
        warning.extend(selectors.map(|selectors| ("selectors".to_owned(), selectors)));
        self.projects.warnings.push(Value::Object(warning));
    }

    fn add_project(&mut self, id: &str, name: &str, grouped: bool, members: &[usize]) {
        let sources = || members.iter().filter_map(|index| self.sources.get(*index));
        let mut totals = Totals::default();
        for source in sources() {
            totals.add(source.totals);
        }
        let project = Project {
            cache: totals.cache,
            cost: sum(sources().flat_map(|source| source.known_costs.iter().copied())),
            fresh: totals.fresh,
            grouped,
            id: id.to_owned(),
            lines_added: totals.lines_added,
            lines_deleted: totals.lines_deleted,
            name: name.to_owned(),
            priced: totals.priced,
            sessions: totals.sessions,
            sources: sources().map(Source::shown).collect(),
            tokens: totals.tokens,
            tools: totals.tools,
            turns: totals.turns,
        };
        for index in members {
            if let (Some(source), Some(assignment), Some(is_grouped)) = (
                self.sources.get(*index),
                self.projects.assignments.get_mut(*index),
                self.is_grouped.get_mut(*index),
            ) {
                *is_grouped = true;
                *assignment = ProjectAssignment {
                    name: name.to_owned(),
                    group_id: id.to_owned(),
                    source_id: source.id.clone(),
                    raw: String::new(),
                };
            }
        }
        self.projects.projects.push(project);
    }

    /// Makes each source that is left a project of its own.
    fn finish(mut self) -> Projects {
        for index in self.shown.clone() {
            if self.is_grouped.get(index) == Some(&false)
                && let Some(source) = self.sources.get(index)
            {
                let name = label_with_machine(&source.project, &source.machine);
                self.add_project(&format!("source:{}", source.id), &name, false, &[index]);
            }
        }
        // The most expensive first.
        self.projects.projects.sort_by(|left, right| {
            right
                .cost
                .total_cmp(&left.cost)
                .then_with(|| right.fresh.cmp(&left.fresh))
        });
        self.projects
    }
}

impl Source {
    fn facts(&self) -> SourceFacts<'_> {
        SourceFacts {
            git_remote: "",
            machine_id: &self.machine_id,
            project: &self.project,
            source_path: &self.path,
        }
    }

    fn compare(&self, other: &Self, order: &TextOrder) -> Ordering {
        order
            .compare(&self.project, &other.project)
            .then_with(|| order.compare(&self.machine, &other.machine))
            .then_with(|| order.compare(&self.harnesses.join(", "), &other.harnesses.join(", ")))
    }

    fn shown(&self) -> ProjectSource {
        ProjectSource {
            git_remote: "",
            id: self.id.clone(),
            machine_id: self.machine_id.clone(),
            machine_label: self.machine.clone(),
            project: self.project.clone(),
            sessions: self.totals.sessions,
            source_path: self.path.clone(),
            tokens: self.totals.tokens,
        }
    }
}

fn selector_of(selector: &ProjectSelector) -> Selector<'_> {
    Selector {
        git_remote: selector.git_remote.as_deref(),
        machine_id: selector.machine_id.as_deref(),
        project: selector.project.as_deref(),
        source_path: selector.source_path.as_deref(),
    }
}

/// The sum of doubles from left to right, from a positive zero.
pub fn sum(values: impl Iterator<Item = f64>) -> f64 {
    values.fold(0.0, |total, value| total + value)
}

/// The last name of a path, which is empty for the root.
fn basename(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test fails on what it did not expect")]

    use serde_json::json;

    use super::*;

    fn session(machine: &str, project: &str, path: &str, cost: f64) -> UsageRow {
        let row = json!({
            "calls": 1, "costApprox": cost, "costKnown": true, "harness": "Codex", "model": "o3", "name": "", "project": project,
            "provider": "OpenAI", "tokCr": 1, "tokCw": 1, "tokIn": 1, "tokOut": 1, "tools": 0, "turns": 1,
            "source": {
                "harnessKey": "codex", "machineId": machine, "machineLabel": machine.to_uppercase(), "sourcePath": path,
            },
        });
        UsageRow::from_stored(&row.to_string()).unwrap()
    }

    fn selector(project: Option<&str>, source_path: Option<&str>) -> ProjectSelector {
        ProjectSelector {
            project: project.map(Into::into),
            source_path: source_path.map(Into::into),
            ..ProjectSelector::default()
        }
    }

    fn group(id: &str, sources: Vec<ProjectSelector>) -> ProjectGroup {
        ProjectGroup {
            id: id.into(),
            name: id.to_uppercase(),
            sources,
        }
    }

    #[test]
    fn a_source_belongs_to_its_group_then_to_its_alias_and_else_is_a_project_by_itself() {
        let mut sources = Sources::default();
        let sessions = [
            session("one", "app", "/work/app", 1.0),
            session("two", "app", "/work/app", 2.0),
            session("one", "app", "/work/app", 4.0),
            session("one", "", "/work/tool", 0.5),
            session("one", "legacy-tool", "", 0.25),
            session("one", "", "", 9.0),
        ];
        let positions: Vec<usize> = sessions.iter().map(|row| sources.add(row, false).unwrap()).collect();
        assert_eq!(positions, [0, 1, 0, 2, 3, 4]);

        let nowhere = selector(None, Some("/nowhere"));
        let groups = [
            group("apps", vec![selector(Some("APP"), None), nowhere.clone()]),
            group("none", vec![nowhere]),
        ];
        let configs = json!(groups);
        let aliases = [ProjectAlias {
            matches: vec!["*app*".into(), "*tool".into()],
            name: "Tools".into(),
        }];
        let order = TextOrder::new().unwrap();
        let made = Projects::of(sources, &groups, &configs, &aliases, &order);

        let projects = made.projects.iter().map(|project| {
            let sources: Vec<&str> = project.sources.iter().map(|source| source.project.as_str()).collect();
            (
                project.name.as_str(),
                project.grouped,
                project.sessions,
                project.cost,
                sources,
            )
        });
        let projects: Vec<_> = projects.collect();
        assert_eq!(
            projects,
            [
                ("(unknown) — ONE", false, 1, 9.0, vec!["(unknown)"]),
                ("APPS", true, 3, 7.0, vec!["app", "app"]),
                ("Tools", true, 2, 0.75, vec!["legacy-tool", "tool"]),
            ]
        );
        let assigned = made
            .assignments
            .iter()
            .map(|project| project.group_id.split(':').next().unwrap());
        let assigned: Vec<_> = assigned.collect();
        assert_eq!(assigned, ["group", "group", "legacy-alias", "legacy-alias", "source"]);
        let warnings = made
            .warnings
            .iter()
            .map(|warning| json!([warning["reason"], warning["selectors"]]));
        let warnings: Vec<_> = warnings.collect();
        assert_eq!(
            warnings,
            [
                json!(["broad-selector", null]),
                json!(["partial-group", [{"sourcePath": "/nowhere"}]]),
                json!(["unmatched-group", [{"sourcePath": "/nowhere"}]]),
                json!(["legacy-alias", null]),
            ]
        );
    }
}
