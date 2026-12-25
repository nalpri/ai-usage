//! The checkouts of git that hold the folders of the Sessions: the project of a Session, and its repository.
//!
//! The Rust counterpart of `resolveClaudeProjectRoot`, with the repositories of `local_git`. A folder may be
//! gone, moved or cloned again since the Session, so this is looked up at every collection, once for each folder.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock};

use regex::Regex;
use serde_json::{Map, Value, json};

use super::workplace::{Branch, PullRequest, Workplace};
use crate::local_git::{Repositories, Repository, and_above, resolved};
use crate::pattern::pattern;
use crate::small_files::text_of;

const MAX_POINTER_BYTES: u64 = 4096;
/// What a row may say of its repository, as JSON.
const MAX_CONTEXT_BYTES: usize = 64 * 1024;

#[derive(Default)]
pub(super) struct Checkouts {
    roots: HashMap<String, Option<String>>,
    repositories: Repositories,
}

/// A Session among the checkouts of now.
pub(super) struct Checkout {
    pub(super) project: String,
    repository: Option<Arc<Repository>>,
    /// Every folder of the Session is in it.
    is_the_only_one: bool,
}

impl Checkouts {
    /// Where a Session worked. The project is the checkout of the first folder that is in one: the later folders are where
    /// it went from there.
    pub(super) fn of(&mut self, workplace: &Workplace) -> Checkout {
        let Workplace {
            folders, last_folder, ..
        } = workplace;
        let root = folders.iter().find_map(|folder| self.root(folder));
        let repository = last_folder.as_deref().and_then(|folder| self.repositories.of(folder));
        let is_the_only_one = folders.len() < 2
            || repository.as_ref().is_some_and(|repository| {
                let mut others = folders.iter().map(|folder| self.repositories.of(folder));
                others.all(|other| other.is_some_and(|other| other.key == repository.key))
            });
        let folder = root.as_ref().or(folders.first()).or(last_folder.as_ref());
        Checkout {
            project: folder.map(|folder| last_name(folder).to_owned()).unwrap_or_default(),
            repository,
            is_the_only_one,
        }
    }

    fn root(&mut self, folder: &str) -> Option<String> {
        let known = self.roots.get(folder).cloned();
        known.unwrap_or_else(|| {
            let root = root_of(folder);
            self.roots.insert(folder.to_owned(), root.clone());
            root
        })
    }
}

impl Checkout {
    /// What a row says of the repository, the branches and the pull requests of its Session.
    pub(super) fn versions(&self, workplace: &Workplace) -> Option<Value> {
        let repository = self.repository.as_deref();
        if repository.is_none() && !workplace.has_versions {
            return None;
        }
        // A branch of several repositories has no page.
        let paged = repository.filter(|_| self.is_the_only_one);
        let mut branches: Vec<Value> = workplace.branches.iter().map(|branch| branch.stored(paged)).collect();
        let mut pull_requests: Vec<Value> = workplace.pull_requests.iter().map(PullRequest::stored).collect();
        let mut is_partial = workplace.is_partial || !self.is_the_only_one;
        loop {
            let versions = json!({
                "branches": branches,
                "headCommit": null,
                "partial": is_partial,
                "pullRequests": pull_requests,
                "repository": repository.map(|repository| &repository.stored),
            });
            // The reference fails on more, and with it the whole collection.
            if versions.to_string().len() <= MAX_CONTEXT_BYTES {
                return Some(versions);
            }
            is_partial = true;
            branches.pop().or_else(|| pull_requests.pop())?;
        }
    }
}

impl Branch {
    fn stored(&self, repository: Option<&Repository>) -> Value {
        let Self { name, first, last } = self;
        json!({
            "firstObservedAt": first,
            "lastObservedAt": last,
            "name": name,
            "provenance": "harness-recorded",
            "webUrl": repository.and_then(|repository| repository.page_of(name, *first)),
        })
    }
}

impl PullRequest {
    fn stored(&self) -> Value {
        let mut stored = Map::new();
        if self.is_linked {
            stored.insert("provenance".to_owned(), "session-pr-link".into());
        }
        stored.insert("number".to_owned(), json!(self.number));
        stored.insert("observedAt".to_owned(), json!(self.at));
        stored.insert("repository".to_owned(), json!(self.repository));
        stored.insert("url".to_owned(), json!(self.url));
        Value::Object(stored)
    }
}

/// The directory that holds `.git`, from the folder upwards. A linked worktree has a file there, which leads to the
/// checkout that it was made from, so all of them are one project.
fn root_of(folder: &str) -> Option<String> {
    static POINTER: LazyLock<Regex> = LazyLock::new(|| {
        pattern(r"(?:^|[\n\r\u{2028}\u{2029}])gitdir:\s*([^\n\r\u{2028}\u{2029}]+?)\s*(?:[\n\r\u{2028}\u{2029}]|$)")
    });
    static LINKED: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^([^\n\r\u{2028}\u{2029}]*)[/\\]\.git[/\\]worktrees[/\\][^/\\]+$"));
    for directory in and_above(folder)? {
        let git = directory.join(".git");
        let Ok(metadata) = git.symlink_metadata() else {
            continue;
        };
        if metadata.is_file() {
            let Ok(text) = text_of(&git, MAX_POINTER_BYTES) else {
                continue;
            };
            let pointer = POINTER.captures(&text).and_then(|found| found.get(1));
            let target = pointer.map(|pointer| resolved(&directory.join(pointer.as_str())));
            let main = target.as_deref().and_then(Path::to_str).and_then(|target| {
                let main = LINKED.captures(target)?.get(1)?.as_str();
                (!main.is_empty()).then(|| main.to_owned())
            });
            return main.or_else(|| text_of_path(&directory));
        }
        if metadata.is_dir() {
            return text_of_path(&directory);
        }
    }
    None
}

fn text_of_path(path: &Path) -> Option<String> {
    path.to_str().map(str::to_owned)
}

/// The last name of a path, or the path when it has none.
pub(super) fn last_name(path: &str) -> &str {
    let name = path.trim_end_matches('/').rsplit('/').next();
    name.filter(|name| !name.is_empty()).unwrap_or(path)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;

    use ai_usage_domain::instant::Instant;
    use tempfile::TempDir;

    use super::*;

    fn epoch() -> Instant {
        Instant::from_ms(0).unwrap()
    }

    #[test]
    fn a_folder_that_does_not_say_where_it_is_has_no_checkout() {
        let directory = TempDir::new().unwrap();
        fs::create_dir(directory.path().join(".git")).unwrap();
        let folder = directory.path().to_str().unwrap();
        assert_eq!(root_of(folder).as_deref(), Some(folder));
        assert_eq!(root_of(folder.trim_start_matches('/')), None);
    }

    /// The reference stops there, and with it the whole collection.
    #[test]
    fn what_is_said_of_a_repository_is_cut_to_what_a_row_may_hold() {
        let name = "é".repeat(256);
        let branches = |count| {
            let branch = Branch {
                name: name.clone(),
                first: epoch(),
                last: epoch(),
            };
            vec![branch; count]
        };
        let link = PullRequest {
            url: format!("https://github.com/{}", "x".repeat(2000)),
            number: Some(1),
            repository: None,
            at: epoch(),
            is_linked: true,
        };
        let workplace = |branch_count| Workplace {
            branches: branches(branch_count),
            pull_requests: vec![link.clone(); 16],
            has_versions: true,
            ..Workplace::default()
        };
        let checkout = Checkout {
            project: String::new(),
            repository: Repository::new("https://github.com/example/alpha".to_owned()).map(Arc::new),
            is_the_only_one: true,
        };
        let few = checkout.versions(&workplace(2)).unwrap();
        assert_eq!(
            (&few["partial"], few["branches"].as_array().unwrap().len()),
            (&json!(false), 2)
        );
        let many = checkout.versions(&workplace(32)).unwrap();
        let kept = many["branches"].as_array().unwrap().len();
        assert!((3..32).contains(&kept), "{kept}");
        assert_eq!(
            (&many["partial"], many["pullRequests"].as_array().unwrap().len()),
            (&json!(true), 16)
        );
        assert!(many.to_string().len() <= MAX_CONTEXT_BYTES);
    }
}
