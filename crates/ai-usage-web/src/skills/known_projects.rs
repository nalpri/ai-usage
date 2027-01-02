//! Which directories with Sessions are projects of the person, who may keep Skills in them.

use std::collections::HashMap;
use std::io;
use std::path::Path;

use ai_usage_domain::text_order::TextOrder;
use ai_usage_skills::project::RuntimeDirectory;
use ai_usage_store::local_projects::LocalProject;
use ai_usage_store::projects::git_files::resolve;

/// Below the home. Tools keep copies of projects there.
const OF_TOOLS: [&str; 2] = [".local/share", ".cache"];
/// Agents work on copies of a project there, each of which would be the same project again.
const COPIES: &str = "/.claude/worktrees/";

/// Each project once, with the Sessions of all that led to it, and the one with the most of them first. Each has its path
/// from the root, and a label without the name of its machine, which is always this one.
///
/// A project that is not on the disk any more is left out, as a directory is that has neither a repository nor Skills.
pub(super) fn known_projects(found: Vec<LocalProject>, home: &str, order: &TextOrder) -> io::Result<Vec<LocalProject>> {
    let mut projects: Vec<LocalProject> = Vec::new();
    let mut places = HashMap::new();
    for project in found {
        let path = from_the_root(&project.source_path)?;
        if is_of_tools(&path, home) || !is_project(&path) {
            continue;
        }
        if let Some(known) = places.get(&path).and_then(|place: &usize| projects.get_mut(*place)) {
            known.sessions += project.sessions;
            continue;
        }
        places.insert(path.clone(), projects.len());
        projects.push(LocalProject {
            label: without_machine(&project.label, &project.machine_label).to_owned(),
            source_path: path,
            ..project
        });
    }
    projects.sort_by(|one, other| {
        let by_sessions = other.sessions.cmp(&one.sessions);
        by_sessions.then_with(|| order.compare(&one.label, &other.label))
    });
    Ok(projects)
}

/// Somebody may have removed the directory of the server since it was started, so only a path that needs it asks for it.
fn from_the_root(path: &str) -> io::Result<String> {
    if path.starts_with('/') {
        return Ok(resolve("/", path));
    }
    Ok(resolve(&std::env::current_dir()?.to_string_lossy(), path))
}

/// The home itself is no project either, whatever is in it.
fn is_of_tools(path: &str, home: &str) -> bool {
    let within = format!("{path}/");
    let is_below = |directory: &str| within.starts_with(&format!("{}/", resolve(home, directory)));
    path == resolve(home, "") || within.contains(COPIES) || OF_TOOLS.into_iter().any(is_below)
}

fn is_project(path: &str) -> bool {
    let path = Path::new(path);
    let of_skills = RuntimeDirectory::ALL.map(RuntimeDirectory::relative_path);
    path.is_dir()
        && [".git"]
            .into_iter()
            .chain(of_skills)
            .any(|name| path.join(name).exists())
}

/// A report shows the name of the machine behind the one of the project.
fn without_machine<'a>(label: &'a str, machine: &str) -> &'a str {
    if machine.is_empty() {
        return label;
    }
    let shown = label.strip_suffix(machine).and_then(|label| label.strip_suffix(" — "));
    shown.unwrap_or(label)
}
