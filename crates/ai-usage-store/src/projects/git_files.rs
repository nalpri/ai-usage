//! Which repository a directory belongs to, from the files Git leaves in it.
//!
//! The work in a linked worktree counts as work in the repository it was made from. Git is not run: a report looks at every
//! directory a Session ever ran in, and most are gone.

use std::fs::OpenOptions;
use std::io::Read as _;
use std::os::unix::fs::OpenOptionsExt as _;
use std::path::Path;

use ai_usage_domain::text::trimmed;
use rustix::fs::OFlags;

/// Below it Claude Code keeps the worktrees it makes. Their directory is often gone when a report is made.
const MANAGED_WORKTREES: &str = "/.claude/worktrees/";
/// The files that name another directory hold one path.
const LARGEST_FILE: u64 = 64 * 1024;

/// The directory of the repository that `directory` is a worktree of, or `None` when it is none.
pub(super) fn repository_of_worktree(directory: &str) -> Option<String> {
    linked_worktree_parent(directory).or_else(|| managed_worktree_parent(directory))
}

fn linked_worktree_parent(directory: &str) -> Option<String> {
    // Another path would be one below the directory the engine was started in.
    if !directory.starts_with('/') {
        return None;
    }
    let link = read(&format!("{directory}/.git"))?;
    let own = resolve(directory, gitdir_of(&link)?);
    let common = resolve(&own, trimmed(&read(&format!("{own}/commondir"))?));
    let (parent, name) = common.rsplit_once('/')?;
    // In a bare repository, and in a submodule, the parent directory is no project.
    (name == ".git").then(|| if parent.is_empty() { "/" } else { parent }.to_owned())
}

fn managed_worktree_parent(directory: &str) -> Option<String> {
    let directory = directory.replace('\\', "/");
    let at = directory.find(MANAGED_WORKTREES)?;
    directory
        .get(..at)
        .filter(|parent| !parent.is_empty())
        .map(str::to_owned)
}

/// The path in a `.git` file: `gitdir: <path>`, on one line.
fn gitdir_of(link: &str) -> Option<&str> {
    let (name, path) = trimmed(link).split_once(':')?;
    let path = trimmed(path);
    let is_one_line = !path.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
    (name.eq_ignore_ascii_case("gitdir") && is_one_line && !path.is_empty()).then_some(path)
}

/// The absolute path that `path` is in `directory`, without `.` and `..`, whatever is on the disk.
fn resolve(directory: &str, path: &str) -> String {
    let from = if path.starts_with('/') { "" } else { directory };
    let mut parts: Vec<&str> = Vec::new();
    for part in from.split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    format!("/{}", parts.join("/"))
}

/// The text of a small file. What cannot be read is as good as not there: the directory may be on a disk that is away.
fn read(path: &str) -> Option<String> {
    // Without the flag, a pipe in place of the file would hold up the report until somebody writes to it.
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(i32::try_from(OFlags::NONBLOCK.bits()).ok()?)
        .open(Path::new(path))
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LARGEST_FILE).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn a_linked_worktree_belongs_to_its_repository() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let root = root.to_str().unwrap();
        let write = |path: &str, text: &str| {
            let path = format!("{root}/{path}");
            fs::create_dir_all(Path::new(&path).parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        let parent = |directory: &str| repository_of_worktree(&format!("{root}/{directory}"));

        write("project/.git/worktrees/change/commondir", "../..\n");
        write(
            "change/.git",
            &format!("gitdir: {root}/project/.git/worktrees/change\n"),
        );
        assert_eq!(parent("change"), Some(format!("{root}/project")));
        assert_eq!(parent("project"), None);
        assert_eq!(parent("nowhere"), None);

        write("beside/.git", "GitDir:\t../project/.git/worktrees/./change  \n");
        assert_eq!(parent("beside"), Some(format!("{root}/project")));

        // A submodule, and a worktree of a bare repository.
        write("module/.git", "gitdir: ../project/.git/modules/module");
        assert_eq!(parent("module"), None);
        write("bare/worktrees/one/commondir", "../..");
        write("one/.git", &format!("gitdir: {root}/bare/worktrees/one"));
        assert_eq!(parent("one"), None);

        write("odd/.git", "gitdir: one\ntwo");
        assert_eq!(parent("odd"), None);
    }

    #[test]
    fn a_managed_worktree_is_known_by_its_path() {
        let parent = repository_of_worktree;
        let expected = Some("/nowhere/project".to_owned());
        assert_eq!(parent("/nowhere/project/.claude/worktrees/fix/crates"), expected);
        assert_eq!(parent("/nowhere/project/.claude/worktrees"), None);
        assert_eq!(parent("/.claude/worktrees/fix"), None);
        assert_eq!(
            parent(r"C:\project\.claude\worktrees\fix"),
            Some("C:/project".to_owned())
        );
    }

    #[test]
    fn nothing_is_waited_for() {
        let directory = tempfile::tempdir().unwrap();
        let pipe = directory.path().join(".git");
        rustix::fs::mkfifoat(rustix::fs::CWD, &pipe, rustix::fs::Mode::RWXU).unwrap();
        assert_eq!(repository_of_worktree(directory.path().to_str().unwrap()), None);
    }
}
