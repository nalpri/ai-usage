//! The clones that hold the folders of the Sessions: where they came from, for the harnesses that do not say it, and
//! their default branch. The Rust counterpart of `packages/local-machine/src/local-git.ts`.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock};

use ai_usage_domain::instant::Instant;
use regex::Regex;
use serde_json::{Value, json};

use crate::pattern::pattern;
use crate::session_vcs;
use crate::small_files::text_of;

/// The directories above a folder that are looked at.
const MAX_PARENTS: usize = 32;
const MAX_CONFIG_BYTES: u64 = 64 * 1024;
const MAX_HEAD_BYTES: u64 = 1024;

/// The repositories of now, each looked for once. A folder may be gone, moved or cloned again since the Session.
#[derive(Default)]
pub(crate) struct Repositories(HashMap<String, Option<Arc<Repository>>>);

impl Repositories {
    pub(crate) fn of(&mut self, folder: &str) -> Option<Arc<Repository>> {
        let known = self.0.get(folder).cloned();
        known.unwrap_or_else(|| {
            let repository = repository_of(folder).map(Arc::new);
            self.0.insert(folder.to_owned(), repository.clone());
            repository
        })
    }
}

/// Where the clone that holds a folder came from.
pub(crate) struct Repository {
    remote: String,
    /// As it is stored in a row.
    pub(crate) stored: Value,
    /// Equal for the names of the same repository.
    pub(crate) key: String,
}

impl Repository {
    pub(crate) fn new(remote: String) -> Option<Self> {
        let recorded = session_vcs::recorded(&json!({ "repository_url": remote }), Instant::from_ms(0)?);
        let mut stored = recorded
            .get("repository")
            .filter(|repository| repository.is_object())?
            .clone();
        // It is the one of the folder now. The Session did not say it.
        stored["provenance"] = "local-derived".into();
        let named = |name: &str| stored.get(name).and_then(Value::as_str);
        let (host, owner_path) = (named("host")?, named("ownerPath")?);
        // The hosts whose pages are known do not tell capitals from small letters.
        let key = match named("webUrl") {
            Some(_) => format!("{host}/{}", owner_path.to_lowercase()),
            None => format!("{host}/{owner_path}"),
        };
        Some(Self { remote, stored, key })
    }

    pub(crate) fn page_of(&self, branch: &str, at: Instant) -> Option<String> {
        let recorded = session_vcs::recorded(&json!({ "repository_url": self.remote, "branch": branch }), at);
        Some(recorded.pointer("/branches/0/webUrl")?.as_str()?.to_owned())
    }
}

/// The `.git` directories that hold a folder, the nearest one first. A linked worktree has a file of that name instead,
/// and its remotes are the ones of the checkout.
fn git_directories(folder: &str) -> impl Iterator<Item = PathBuf> {
    let directories = and_above(folder).into_iter().flatten();
    let named = directories.map(|directory| directory.join(".git"));
    named.filter(|git| git.symlink_metadata().is_ok_and(|metadata| metadata.is_dir()))
}

fn repository_of(folder: &str) -> Option<Repository> {
    let config = git_directories(folder).find_map(|git| text_of(&git.join("config"), MAX_CONFIG_BYTES).ok())?;
    Repository::new(origin_in(&config)?)
}

/// The branch that the origin of the clone calls its default one, when the clone recorded it.
pub fn default_branch_of(folder: &str) -> Option<String> {
    static HEAD: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^ref: refs/remotes/origin/([^\n\r\u{2028}\u{2029}]+?)\s*$"));
    let git = git_directories(folder).next()?;
    let head = text_of(&git.join("refs/remotes/origin/HEAD"), MAX_HEAD_BYTES).ok()?;
    Some(HEAD.captures(&head)?.get(1)?.as_str().to_owned())
}

/// The address of `origin` in the configuration of a repository. It is empty when it has none.
fn origin_in(config: &str) -> Option<String> {
    static REMOTE: LazyLock<Regex> = LazyLock::new(|| pattern(r#"^\s*\[remote\s+"([^"]+)"\]\s*$"#));
    static ENTRY: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^\s*([A-Za-z][A-Za-z0-9-]*)\s*=\s*([^\n\r\u{2028}\u{2029}]*?)\s*$"));
    let mut is_origin = false;
    for line in config.split('\n') {
        if let Some(remote) = REMOTE.captures(line) {
            is_origin = remote.get(1).is_some_and(|name| name.as_str() == "origin");
        } else if ai_usage_domain::text::trimmed(line).starts_with('[') {
            is_origin = false;
        } else if let Some(entry) = ENTRY.captures(line).filter(|_| is_origin)
            && let (Some(name), Some(address)) = (entry.get(1), entry.get(2))
            && name.as_str().eq_ignore_ascii_case("url")
        {
            return Some(address.as_str().to_owned());
        }
    }
    None
}

/// The folder and the directories above it. `None` when it does not say where it is.
pub(crate) fn and_above(folder: &str) -> Option<impl Iterator<Item = PathBuf>> {
    let is_whole = folder.starts_with('/') && !folder.contains('\0');
    is_whole.then(|| {
        let folder = resolved(Path::new(folder));
        let directories: Vec<PathBuf> = folder
            .ancestors()
            .take(MAX_PARENTS + 1)
            .map(Path::to_path_buf)
            .collect();
        directories.into_iter()
    })
}

/// By its text only: the links on the way are not followed, for they may lead elsewhere since.
pub(crate) fn resolved(path: &Path) -> PathBuf {
    let mut resolved = PathBuf::from("/");
    for component in path.components() {
        match component {
            Component::Normal(name) => resolved.push(name),
            Component::ParentDir => {
                resolved.pop();
            }
            Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
        }
    }
    resolved
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;

    use tempfile::TempDir;

    use super::*;

    #[test]
    fn a_clone_says_its_default_branch() {
        let home = TempDir::new().unwrap();
        let clone = home.path().canonicalize().unwrap().join("clone");
        let origin = clone.join(".git/refs/remotes/origin");
        fs::create_dir_all(&origin).unwrap();
        let (folder, worktree) = (clone.join("a/b"), clone.join("worktree"));
        fs::create_dir_all(&folder).unwrap();
        fs::create_dir(&worktree).unwrap();
        fs::write(worktree.join(".git"), "gitdir: elsewhere").unwrap();
        let default_of = |folder: &Path| default_branch_of(folder.to_str().unwrap());
        assert_eq!(default_of(&folder), None);
        for (head, branch) in [
            ("ref: refs/remotes/origin/main\n", Some("main")),
            ("ref: refs/remotes/origin/release/next \r\n", Some("release/next")),
            ("ref: refs/remotes/other/main\n", None),
            ("ref: refs/remotes/origin/a\nb\n", None),
            ("0123456789abcdef\n", None),
        ] {
            fs::write(origin.join("HEAD"), head).unwrap();
            assert_eq!(default_of(&folder).as_deref(), branch, "{head}");
        }
        fs::write(origin.join("HEAD"), "ref: refs/remotes/origin/main").unwrap();
        // The one of the checkout, for a worktree and for a folder that is gone.
        assert_eq!(default_of(&worktree).as_deref(), Some("main"));
        assert_eq!(default_of(&clone.join("gone")).as_deref(), Some("main"));
        assert_eq!(default_branch_of("clone"), None);
        // The nearest one answers, also when it does not know.
        fs::create_dir(folder.join(".git")).unwrap();
        assert_eq!(default_of(&folder), None);
    }
}
