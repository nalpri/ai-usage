//! What an earlier version or a client left on the disk and nothing uses any more. A start takes it away.
//!
//! The temporary root is shared with every other program of the user, or of the host. So a tree goes only when its name
//! is one an earlier version gave, all of it belongs to this user alone, it is old enough and no running process owns
//! it. Whatever is not so is left there and counted.

use std::fmt;
use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, Read as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_config::paths::RuntimePaths;
use jiff::{SignedDuration, Timestamp};
use rustix::fs::OFlags;
use rustix::io::Errno;
use rustix::process::{Pid, getuid, test_kill_process};
use serde::Deserialize;
use uuid::Uuid;

use crate::private_directory::{self, PrivateDirectoryError};

/// What is younger may still be in use.
const GRACE: SignedDuration = SignedDuration::from_mins(5);
const LARGEST_DIRECTORY: usize = 10_000;
const LARGEST_TREE: u64 = 100_000;
const LARGEST_OWNER: u64 = 1024;
const OWNER: &str = ".owner.json";
/// Earlier versions made their directories with one of these names and six letters or digits.
const EARLIER_NAMES: [&str; 2] = ["ai-usage-report-revisions-", "ai-usage-session-query-lease-"];
const LETTERS: usize = 6;
const HANDOFF: &str = ".upload";
const LONGEST_HANDOFF: usize = 160;
/// A directory everybody may write to, where nobody can remove what belongs to somebody else.
const SHARED: u32 = 0o1002;

#[derive(Debug, thiserror::Error)]
pub(crate) enum RecoveryError {
    #[error("the temporary root {} must be a directory of the current user or of everybody, not a link", .0.display())]
    UntrustedRoot(PathBuf),
    #[error(transparent)]
    Inbox(#[from] PrivateDirectoryError),
    #[error(transparent)]
    Io(#[from] io::Error),
}

/// What was taken away, and what looked like it and stayed.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Removed {
    roots: u64,
    entries: u64,
    bytes: u64,
    inbox_files: u64,
    inbox_bytes: u64,
    suspicious: u64,
    suspicious_in_inbox: u64,
}

impl fmt::Display for Removed {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self {
            roots,
            entries,
            bytes,
            inbox_files,
            inbox_bytes,
            suspicious,
            suspicious_in_inbox,
        } = self;
        write!(
            formatter,
            "usage-engine recovery deletedRoots={roots} deletedEntries={entries} deletedBytes={bytes} \
             deletedInboxFiles={inbox_files} deletedInboxBytes={inbox_bytes} skippedSuspicious={suspicious} \
             skippedSuspiciousInboxEntries={suspicious_in_inbox}"
        )
    }
}

pub(crate) fn remove_leftovers(paths: &RuntimePaths, now: Timestamp) -> Result<Removed, RecoveryError> {
    let mut removed = Removed::default();
    let is_old = |metadata: &Metadata| {
        let changed_ms = metadata.mtime() * 1000 + metadata.mtime_nsec() / 1_000_000;
        changed_ms <= now.as_millisecond() - i64::try_from(GRACE.as_millis()).unwrap_or(i64::MAX)
    };
    remove_earlier_trees(&trusted_root(&paths.temporary_root)?, is_old, &mut removed)?;
    private_directory::ensure(&paths.inbox)?;
    remove_forgotten_handoffs(&paths.inbox, is_old, &mut removed)?;
    Ok(removed)
}

/// The root without a link on the way to it.
fn trusted_root(root: &Path) -> Result<PathBuf, RecoveryError> {
    let untrusted = || RecoveryError::UntrustedRoot(root.to_owned());
    let metadata = std::fs::symlink_metadata(root).map_err(|_| untrusted())?;
    let is_trusted = if is_own(&metadata) {
        is_closed_to_others(&metadata)
    } else {
        metadata.mode() & SHARED == SHARED
    };
    if metadata.is_dir() && is_trusted {
        std::fs::canonicalize(root).map_err(|_| untrusted())
    } else {
        Err(untrusted())
    }
}

fn remove_earlier_trees(root: &Path, is_old: impl Fn(&Metadata) -> bool, removed: &mut Removed) -> io::Result<()> {
    for (index, entry) in std::fs::read_dir(root)?.enumerate() {
        if index == LARGEST_DIRECTORY {
            removed.suspicious += 1;
            break;
        }
        let name = entry?.file_name();
        let Some(letters) = name
            .to_str()
            .and_then(|name| EARLIER_NAMES.iter().find_map(|earlier| name.strip_prefix(earlier)))
        else {
            continue;
        };
        if letters.len() != LETTERS || !letters.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
            removed.suspicious += 1;
            continue;
        }
        let path = root.join(&name);
        // One that is gone was taken away by its owner.
        if !std::fs::symlink_metadata(&path).is_ok_and(|metadata| is_old(&metadata)) {
            continue;
        }
        match remove_tree(root, &path) {
            Some(tree) => {
                removed.roots += 1;
                removed.entries += tree.entries;
                removed.bytes += tree.bytes;
            }
            None => removed.suspicious += 1,
        }
    }
    Ok(())
}

/// Takes a tree away under a name nobody else knows, once it was looked at under that name too. `None` when it stays.
fn remove_tree(root: &Path, path: &Path) -> Option<Tree> {
    let found = Tree::inspect(path)?;
    let hidden = root.join(format!(".ai-usage-scavenge-{}-{}", std::process::id(), Uuid::new_v4()));
    std::fs::rename(path, &hidden).ok()?;
    let is_removed = Tree::inspect(&hidden)
        .filter(|tree| tree.identity == found.identity)
        .filter(|_| std::fs::remove_dir_all(&hidden).is_ok());
    if is_removed.is_none() && std::fs::symlink_metadata(path).is_err() {
        drop(std::fs::rename(&hidden, path));
    }
    is_removed
}

/// A tree that belongs to this user alone, holds nothing but files and directories, and has no running owner.
struct Tree {
    bytes: u64,
    entries: u64,
    identity: (u64, u64),
}

impl Tree {
    fn inspect(root: &Path) -> Option<Self> {
        let metadata = std::fs::symlink_metadata(root).ok()?;
        if !(metadata.is_dir() && is_own(&metadata) && is_closed_to_others(&metadata)) {
            return None;
        }
        let mut tree = Self {
            bytes: 0,
            entries: 1,
            identity: (metadata.dev(), metadata.ino()),
        };
        let mut directories = vec![root.to_owned()];
        while let Some(directory) = directories.pop() {
            for entry in std::fs::read_dir(&directory).ok()? {
                tree.entries += 1;
                let path = entry.ok()?.path();
                let metadata = std::fs::symlink_metadata(&path).ok()?;
                if tree.entries > LARGEST_TREE || !is_own(&metadata) || !is_closed_to_others(&metadata) {
                    return None;
                }
                if metadata.is_dir() {
                    directories.push(path);
                    continue;
                }
                if !metadata.is_file() || metadata.nlink() != 1 {
                    return None;
                }
                tree.bytes = tree.bytes.checked_add(metadata.len())?;
                if directory == root && path.ends_with(OWNER) && Owner::read(&path)?.may_run() {
                    return None;
                }
            }
        }
        Some(tree)
    }
}

/// The process that made a tree.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Owner {
    pid: u64,
    #[serde(rename = "processStartTimeTicks")]
    _started_at: Option<String>,
}

impl Owner {
    fn read(path: &Path) -> Option<Self> {
        let flags = (OFlags::NOFOLLOW | OFlags::NONBLOCK).bits();
        let mut options = OpenOptions::new();
        let file: File = options
            .read(true)
            .custom_flags(i32::try_from(flags).ok()?)
            .open(path)
            .ok()?;
        let mut text = String::new();
        file.take(LARGEST_OWNER + 1).read_to_string(&mut text).ok()?;
        if u64::try_from(text.len()).ok()? > LARGEST_OWNER {
            return None;
        }
        serde_json::from_str(&text).ok()
    }

    /// Another process that has its number now is taken for it. Then the tree stays until a later start.
    fn may_run(&self) -> bool {
        match i32::try_from(self.pid).ok().and_then(Pid::from_raw) {
            Some(pid) => test_kill_process(pid) != Err(Errno::SRCH),
            None => true,
        }
    }
}

/// Files a client handed over to an engine that never took them.
fn remove_forgotten_handoffs(
    inbox: &Path,
    is_old: impl Fn(&Metadata) -> bool,
    removed: &mut Removed,
) -> io::Result<()> {
    for (index, entry) in std::fs::read_dir(inbox)?.enumerate() {
        let entry = entry?;
        if index == LARGEST_DIRECTORY {
            removed.suspicious_in_inbox += 1;
            break;
        }
        if !entry.file_name().to_str().is_some_and(is_handoff) {
            removed.suspicious_in_inbox += 1;
            continue;
        }
        let Ok(metadata) = std::fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !is_old(&metadata) {
            continue;
        }
        let is_safe =
            metadata.is_file() && metadata.nlink() == 1 && is_own(&metadata) && is_closed_to_others(&metadata);
        if is_safe && std::fs::remove_file(entry.path()).is_ok() {
            removed.inbox_files += 1;
            removed.inbox_bytes += metadata.len();
        } else {
            removed.suspicious_in_inbox += 1;
        }
    }
    Ok(())
}

fn is_handoff(name: &str) -> bool {
    let is_allowed = |byte: u8| byte.is_ascii_alphanumeric() || b"._:-".contains(&byte);
    name.strip_suffix(HANDOFF).is_some_and(|name| {
        (1..=LONGEST_HANDOFF).contains(&name.len())
            && name.bytes().all(is_allowed)
            && name.starts_with(|first: char| first.is_ascii_alphanumeric())
    })
}

fn is_own(metadata: &Metadata) -> bool {
    metadata.uid() == getuid().as_raw()
}

fn is_closed_to_others(metadata: &Metadata) -> bool {
    metadata.mode() & 0o077 == 0
}

#[cfg(test)]
mod tests {
    use std::fs::{DirBuilder, Permissions};
    use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _, symlink};

    use super::*;

    fn today() -> Timestamp {
        ai_usage_platform::clock::Clock::from_environment().unwrap().now()
    }

    /// Everything a test makes is young, so it looks from a day later.
    fn tomorrow() -> Timestamp {
        today() + SignedDuration::from_hours(24)
    }

    fn directory(path: &Path) {
        DirBuilder::new().mode(0o700).create(path).unwrap();
    }

    fn file(path: &Path, text: &str) {
        std::fs::write(path, text).unwrap();
        std::fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
    }

    fn earlier_tree(root: &Path, name: &str) -> PathBuf {
        let path = root.join(name);
        directory(&path);
        file(&path.join("artifact.bin"), "fixture");
        path
    }

    fn remove(root: &Path, now: Timestamp) -> Result<Removed, RecoveryError> {
        let variable = |name: &str| {
            let place = match name {
                "AI_USAGE_TEMP_ROOT" => "temporary",
                "AI_USAGE_ENGINE_STATE_DIR" => "state",
                "AI_USAGE_HOME" => "home",
                _ => return None,
            };
            Some(root.join(place).into_os_string())
        };
        let environment = ai_usage_config::paths::Environment {
            variable: &variable,
            system_home: None,
            working_directory: Some(root.to_owned()),
        };
        remove_leftovers(&RuntimePaths::resolve(&environment, None).unwrap(), now)
    }

    fn place() -> (tempfile::TempDir, PathBuf) {
        let place = tempfile::tempdir().unwrap();
        std::fs::set_permissions(place.path(), Permissions::from_mode(0o700)).unwrap();
        let root = place.path().canonicalize().unwrap();
        directory(&root.join("temporary"));
        (place, root)
    }

    #[test]
    fn only_old_trees_of_an_earlier_version_go() {
        let (_place, root) = place();
        let temporary = root.join("temporary");
        let lease = earlier_tree(&temporary, "ai-usage-session-query-lease-a1B2c3");
        let revisions = earlier_tree(&temporary, "ai-usage-report-revisions-X9y8Z7");
        directory(&revisions.join("below"));
        file(&revisions.join("below/more"), "12345");
        let stays = [
            earlier_tree(&temporary, "ai-usage-other-owned"),
            earlier_tree(&temporary, "ai-usage-report-revisions-owned"),
            earlier_tree(&temporary, "ai-usage-session-query-lease-a1B2c3-copy"),
        ];
        let nothing = Removed {
            suspicious: 2,
            ..Removed::default()
        };
        assert_eq!(remove(&root, today()).unwrap(), nothing);
        let removed = remove(&root, tomorrow()).unwrap();
        let expected = Removed {
            roots: 2,
            entries: 6,
            bytes: 19,
            ..nothing
        };
        assert_eq!(removed, expected);
        assert!(!lease.exists() && !revisions.exists() && stays.iter().all(|path| path.exists()));
        assert_eq!(std::fs::read_dir(&temporary).unwrap().count(), stays.len());
        assert_eq!(
            removed.to_string(),
            "usage-engine recovery deletedRoots=2 deletedEntries=6 deletedBytes=19 deletedInboxFiles=0 \
             deletedInboxBytes=0 skippedSuspicious=2 skippedSuspiciousInboxEntries=0"
        );
    }

    #[test]
    fn a_tree_that_may_be_in_use_or_leads_elsewhere_stays() {
        let (_place, root) = place();
        let temporary = root.join("temporary");
        let tree = |letters: &str| earlier_tree(&temporary, &format!("ai-usage-report-revisions-{letters}"));
        let owned_by = |letters: &str, owner: &str| file(&tree(letters).join(OWNER), owner);
        file(&root.join("elsewhere"), "elsewhere");
        symlink(root.join("elsewhere"), tree("linked").join("link")).unwrap();
        std::fs::hard_link(root.join("elsewhere"), tree("shared").join("link")).unwrap();
        let opened = tree("opened").join("artifact.bin");
        std::fs::set_permissions(opened, Permissions::from_mode(0o644)).unwrap();
        symlink(&root, temporary.join("ai-usage-report-revisions-direct")).unwrap();
        let this = std::process::id();
        owned_by("living", &format!(r#"{{"pid":{this},"processStartTimeTicks":null}}"#));
        owned_by("broken", "{}");
        let long = "1".repeat(2000);
        owned_by("larger", &format!(r#"{{"pid":1,"processStartTimeTicks":"{long}"}}"#));
        let before = std::fs::read_dir(&temporary).unwrap().count();
        let expected = Removed {
            suspicious: 7,
            ..Removed::default()
        };
        assert_eq!(remove(&root, tomorrow()).unwrap(), expected);
        assert_eq!(std::fs::read_dir(&temporary).unwrap().count(), before);
        assert!(root.join("elsewhere").exists());

        let gone = i32::MAX;
        owned_by("vacant", &format!(r#"{{"pid":{gone},"processStartTimeTicks":"1"}}"#));
        assert_eq!(remove(&root, tomorrow()).unwrap().roots, 1);
    }

    #[test]
    fn a_root_that_others_control_is_not_searched() {
        let (_place, root) = place();
        let temporary = root.join("temporary");
        std::fs::set_permissions(&temporary, Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(remove(&root, today()), Err(RecoveryError::UntrustedRoot(_))));
        std::fs::remove_dir(&temporary).unwrap();
        assert!(matches!(remove(&root, today()), Err(RecoveryError::UntrustedRoot(_))));
        directory(&root.join("other"));
        symlink(root.join("other"), &temporary).unwrap();
        assert!(matches!(remove(&root, today()), Err(RecoveryError::UntrustedRoot(_))));
    }

    #[test]
    fn a_handoff_nobody_took_goes() {
        let (_place, root) = place();
        let inbox = root.join("state/inbox");
        private_directory::ensure(&inbox).unwrap();
        file(&inbox.join("handoff-1.upload"), "1234");
        for stays in [".hidden.upload", "handoff-1.txt", ".upload"] {
            file(&inbox.join(stays), "stays");
        }
        directory(&inbox.join("directory.upload"));
        let stay = Removed {
            suspicious_in_inbox: 3,
            ..Removed::default()
        };
        assert_eq!(remove(&root, today()).unwrap(), stay);
        let expected = Removed {
            inbox_files: 1,
            inbox_bytes: 4,
            suspicious_in_inbox: 4,
            ..Removed::default()
        };
        assert_eq!(remove(&root, tomorrow()).unwrap(), expected);
        assert_eq!(std::fs::read_dir(&inbox).unwrap().count(), 4);
    }
}
