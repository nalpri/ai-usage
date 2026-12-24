//! The places that exported Sessions come from. The Rust counterpart of `collectProjectSources` of
//! `packages/report-data/src/project-projection.ts`.
//!
//! A path of another machine is only a name here. Nothing is looked for on this one.

use std::collections::HashMap;

use ai_usage_domain::json_input::ExactJson;

use ai_usage_domain::project::source_id;
use ai_usage_store::StoreFailure;
use ai_usage_store::projects::git_files::repository_of_worktree;
use ai_usage_store::text_order::TextOrder;
use indexmap::IndexMap;
use serde_json::Value;

use super::{Kept, Merged, spelled};

const UNKNOWN: &str = "(unknown)";

/// A place that Sessions come from, and what they come to.
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectSource {
    pub project: String,
    /// The name of the machine.
    pub machine: String,
    /// Each of them once, in the order that they were met.
    pub harnesses: Vec<String>,
    pub sessions: u64,
    pub tokens: f64,
    /// Empty when the Sessions do not say where they were.
    pub path: String,
}

impl Merged {
    /// The places by project, then by machine and by harness.
    pub fn project_sources(&self, order: &TextOrder) -> Result<Vec<ProjectSource>, StoreFailure> {
        let mut sources: IndexMap<String, ProjectSource> = IndexMap::new();
        let mut repositories = Repositories::default();
        for Kept { is_local, json, .. } in self.rows.values() {
            let row = ExactJson::read(json).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
            let member = |name: &str| row.value().get(name);
            let of_source = |name: &str| member("source")?.get(name);
            let text = |value: Option<&Value>| {
                let text = value.and_then(Value::as_str).unwrap_or_default();
                row.stored(text).into_owned()
            };
            let place = [member("project"), of_source("sourcePath")];
            let own = place.map(|value| value.and_then(Value::as_str).unwrap_or_default());
            let repository = is_local.then(|| repositories.of_worktree(&row, own)).flatten();
            let repository = repository.map(|place| place.map(Value::from));
            let [project, path] = repository.as_ref().map_or(place, |place| place.each_ref().map(Some));
            // Without a path, a Session is told by its project alone.
            let named = Some(spelled(&row, project)).filter(|project| !project.is_empty());
            let id = source_id(
                &spelled(&row, of_source("machineId")),
                &spelled(&row, path),
                named.as_deref().unwrap_or(UNKNOWN),
            );
            let source = sources.entry(id).or_insert_with(|| ProjectSource {
                project: project_of(text(project), &text(path)),
                machine: text(of_source("machineLabel")),
                harnesses: Vec::new(),
                sessions: 0,
                tokens: 0.0,
                path: text(path),
            });
            source.sessions += 1;
            source.tokens += member("tokenTotal").and_then(Value::as_f64).unwrap_or_default();
            let harness = text(member("harness"));
            if !source.harnesses.contains(&harness) {
                source.harnesses.push(harness);
            }
        }
        let mut sources: Vec<ProjectSource> = sources.into_values().collect();
        sources.sort_by(|left, right| {
            order
                .compare(&left.project, &right.project)
                .then_with(|| order.compare(&left.machine, &right.machine))
                .then_with(|| order.compare(&left.harnesses.join(", "), &right.harnesses.join(", ")))
        });
        Ok(sources)
    }
}

/// The work in a linked worktree of this machine counts for its repository. Each directory is only looked at once.
#[derive(Default)]
pub(super) struct Repositories(HashMap<String, Option<String>>);

impl Repositories {
    /// The project and the directory that count for the ones of a Session, or `None` when these do. They are texts of `json`.
    pub(super) fn of_worktree(&mut self, json: &ExactJson, [project, path]: [&str; 2]) -> Option<[String; 2]> {
        let look = || repository_of_worktree(path);
        let repository = self.0.entry(path.to_owned()).or_insert_with(look).clone()?;
        let project = match json.stored(name_of(&repository)).into_owned() {
            // The root has no name.
            name if name.is_empty() => project_of(project.to_owned(), &json.stored(path)),
            name => name,
        };
        Some([project, repository])
    }
}

/// A project without a name has the one of its directory. Give it the path as the store would hold it: the reference finds
/// the name with a function that knows no halves of characters.
pub(super) fn project_of(name: String, path: &str) -> String {
    if !name.is_empty() {
        return name;
    }
    match name_of(path) {
        "" => UNKNOWN.to_owned(),
        directory => directory.to_owned(),
    }
}

/// The last name of a path, which is empty for the root.
fn name_of(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}
