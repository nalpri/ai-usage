//! What an earlier version or a client left on the disk and nothing uses any more. A start takes it away.
//!
//! The temporary root is shared with every other program of the user, or of the host. So a tree goes only when its name
//! is one an earlier version gave, all of it belongs to this user alone, it is old enough, no running process owns it and
//! the engine was not told to keep anything in it. Whatever is not so is left there and counted.
//!
//! What was judged is what goes: whatever took its place meanwhile stays.

use std::fmt;
use std::fs::{Metadata, OpenOptions};
use std::io::{self, Read as _};
use std::os::unix::fs::{MetadataExt as _, OpenOptionsExt as _};
use std::path::{Path, PathBuf};

use ai_usage_config::paths::RuntimePaths;
use ai_usage_domain::json_input;
use ai_usage_platform::process::owner::{MAX_SAFE_INTEGER, Owner, is_start};
use ai_usage_store::private_files::sidecars_of;
use jiff::{SignedDuration, Timestamp};
use rustix::fs::OFlags;
use serde_json::Value;
use uuid::Uuid;

use crate::private_directory::{self, PrivateDirectoryError};
use crate::private_file::{self, Identity, identity, is_closed_to_others, is_own, is_private_file};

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

pub(crate) fn remove_leftovers(paths: &RuntimePaths, in_use: &InUse, now: Timestamp) -> Result<Removed, RecoveryError> {
    let mut removed = Removed::default();
    let is_old = |metadata: &Metadata| {
        let changed_ms = metadata.mtime() * 1000 + metadata.mtime_nsec() / 1_000_000;
        changed_ms <= now.as_millisecond() - i64::try_from(GRACE.as_millis()).unwrap_or(i64::MAX)
    };
    let root = trusted_root(&paths.temporary_root)?;
    remove_earlier_trees(&root, in_use, is_old, &mut removed)?;
    private_directory::require(&paths.inbox)?;
    remove_forgotten_handoffs(&without_links(&paths.inbox), in_use, is_old, &mut removed)?;
    Ok(removed)
}

/// What this engine keeps, or was told to look for. It stays, whatever name it has.
pub(crate) struct InUse {
    /// The temporary root is above every tree, and its home may be: only what holds one of them, or is one, has to stay.
    places: Vec<PathBuf>,
    /// The files that SQLite has open. A link that was moved since then hides their place, and so does another spelling where
    /// upper and lower case are the same.
    store: Vec<Identity>,
}

impl InUse {
    /// `logs` is the directory of the logs, when the operator named one. `opened` is the database where it was opened.
    pub(crate) fn of(paths: &RuntimePaths, logs: Option<&Path>, opened: &Path) -> Self {
        let RuntimePaths {
            database,
            home,
            inbox,
            installation,
            rendezvous,
            state,
            temporary_root,
            working_directory,
        } = paths;
        let places = [
            database,
            home,
            inbox,
            installation,
            rendezvous,
            state,
            temporary_root,
            working_directory,
        ];
        let places = places.into_iter().map(PathBuf::as_path).chain(logs);
        let [log, shared_memory] = sidecars_of(opened);
        let files = [opened, &log, &shared_memory].map(std::fs::symlink_metadata);
        Self {
            places: places.map(without_links).collect(),
            store: files.iter().flatten().map(identity).collect(),
        }
    }

    pub(crate) fn has(&self, path: &Path, found: &Metadata) -> bool {
        self.places.iter().any(|place| place == path) || self.is_of_store(found)
    }

    pub(crate) fn is_of_store(&self, found: &Metadata) -> bool {
        self.store.contains(&identity(found))
    }
}

/// The path, without a link on the part of it that is there.
fn without_links(path: &Path) -> PathBuf {
    let resolved = path.ancestors().find_map(|ancestor| {
        let resolved = std::fs::canonicalize(ancestor).ok()?;
        Some(resolved.join(path.strip_prefix(ancestor).ok()?))
    });
    resolved.unwrap_or_else(|| path.to_owned())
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
    if !(metadata.is_dir() && is_trusted) {
        return Err(untrusted());
    }
    let canonical = std::fs::canonicalize(root).map_err(|_| untrusted())?;
    let is_the_same = std::fs::symlink_metadata(&canonical).is_ok_and(|found| identity(&found) == identity(&metadata));
    if is_the_same { Ok(canonical) } else { Err(untrusted()) }
}

fn remove_earlier_trees(
    root: &Path,
    in_use: &InUse,
    is_old: impl Fn(&Metadata) -> bool,
    removed: &mut Removed,
) -> io::Result<()> {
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
        let Some(judged) = std::fs::symlink_metadata(&path).ok().filter(&is_old) else {
            continue;
        };
        let is_free = !in_use.places.iter().any(|place| place.starts_with(&path));
        match is_free.then(|| remove_tree(root, &path, identity(&judged))).flatten() {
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
fn remove_tree(root: &Path, path: &Path, judged: Identity) -> Option<Tree> {
    let is_judged = |tree: &Tree| tree.identity == judged;
    Tree::inspect(path).filter(is_judged)?;
    let hidden = root.join(format!(".ai-usage-scavenge-{}-{}", std::process::id(), Uuid::new_v4()));
    std::fs::rename(path, &hidden).ok()?;
    let is_removed = Tree::inspect(&hidden)
        .filter(is_judged)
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
    identity: Identity,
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
            identity: identity(&metadata),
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
                if directory == root && path.ends_with(OWNER) && read_owner(&path)?.is_live() {
                    return None;
                }
            }
        }
        Some(tree)
    }
}

/// The process that made a tree, as the tree says. `None` for anything else than what an earlier version wrote.
fn read_owner(path: &Path) -> Option<Owner> {
    let flags = (OFlags::NOFOLLOW | OFlags::NONBLOCK).bits();
    let mut options = OpenOptions::new();
    let file = options
        .read(true)
        .custom_flags(i32::try_from(flags).ok()?)
        .open(path)
        .ok()?;
    if !is_private_file(&file.metadata().ok()?) {
        return None;
    }
    let mut text = String::new();
    file.take(LARGEST_OWNER + 1).read_to_string(&mut text).ok()?;
    if u64::try_from(text.len()).ok()? > LARGEST_OWNER {
        return None;
    }
    let document: Value = json_input::from_str(&text).ok()?;
    let members = document.as_object().filter(|members| members.len() == 2)?;
    let pid = members.get("pid")?.as_u64();
    let start = match members.get("processStartTimeTicks")? {
        Value::Null => None,
        Value::String(start) if is_start(start) => Some(start.clone()),
        Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Array(_) | Value::Object(_) => return None,
    };
    Some(Owner {
        pid: pid.filter(|pid| (1..=MAX_SAFE_INTEGER).contains(pid))?,
        start,
    })
}

/// Files a client handed over to an engine that never took them.
fn remove_forgotten_handoffs(
    inbox: &Path,
    in_use: &InUse,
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
        let path = entry.path();
        let Some(judged) = std::fs::symlink_metadata(&path).ok().filter(&is_old) else {
            continue;
        };
        // Somebody may have told the engine to keep its store under such a name.
        if !in_use.has(&path, &judged) && private_file::remove(&path, identity(&judged)) {
            removed.inbox_files += 1;
            removed.inbox_bytes += judged.len();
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

#[cfg(test)]
pub(crate) mod tests {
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

    pub(crate) fn paths(root: &Path) -> RuntimePaths {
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
        RuntimePaths::resolve(&environment, None).unwrap()
    }

    fn remove(root: &Path, now: Timestamp) -> Result<Removed, RecoveryError> {
        let paths = paths(root);
        remove_leftovers(&paths, &InUse::of(&paths, None, &paths.database), now)
    }

    fn place() -> (tempfile::TempDir, PathBuf) {
        let place = tempfile::tempdir().unwrap();
        std::fs::set_permissions(place.path(), Permissions::from_mode(0o700)).unwrap();
        let root = place.path().canonicalize().unwrap();
        directory(&root.join("temporary"));
        directory(&root.join("state"));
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
    fn a_tree_that_holds_what_the_engine_was_told_to_use_stays() {
        let (_place, root) = place();
        let tree = earlier_tree(&root.join("temporary"), "ai-usage-report-revisions-Ab1234");
        directory(&tree.join("db"));
        file(&tree.join("db/usage.sqlite"), "a store");
        symlink(&tree, root.join("linked")).unwrap();
        let stays = |change: &dyn Fn(&mut RuntimePaths), logs: Option<&Path>| {
            let mut paths = paths(&root);
            change(&mut paths);
            let removed = remove_leftovers(&paths, &InUse::of(&paths, logs, &paths.database), tomorrow()).unwrap();
            assert_eq!((removed.roots, removed.suspicious), (0, 1));
            assert!(tree.join("db/usage.sqlite").exists());
        };
        stays(&|paths| paths.database = tree.join("db/usage.sqlite"), None);
        // A store that is not there yet, and one that a link leads to.
        stays(&|paths| paths.database = tree.join("later/usage.sqlite"), None);
        stays(&|paths| paths.database = root.join("linked/db/usage.sqlite"), None);
        stays(&|paths| paths.home = tree.clone(), None);
        stays(&|paths| paths.installation = tree.join("db"), None);
        stays(&|paths| paths.working_directory = tree.join("db"), None);
        stays(&|_| {}, Some(&tree.join("logs")));
        assert_eq!(remove(&root, tomorrow()).unwrap().roots, 1);
    }

    #[test]
    fn what_took_the_place_of_a_leftover_stays() {
        let (_place, root) = place();
        let judge = |path: &Path| identity(&std::fs::symlink_metadata(path).unwrap());
        let temporary = root.join("temporary");
        let tree = earlier_tree(&temporary, "ai-usage-report-revisions-Ab1234");
        let judged = judge(&tree);
        std::fs::rename(&tree, root.join("moved")).unwrap();
        earlier_tree(&temporary, "ai-usage-report-revisions-Ab1234");
        assert!(remove_tree(&temporary, &tree, judged).is_none());
        assert!(tree.join("artifact.bin").exists());
        assert!(remove_tree(&temporary, &tree, judge(&tree)).is_some());

        let handoff = root.join("state/one.upload");
        file(&handoff, "judged");
        let judged = judge(&handoff);
        std::fs::rename(&handoff, root.join("state/moved")).unwrap();
        file(&handoff, "another");
        assert!(!private_file::remove(&handoff, judged));
        assert!(handoff.exists());
        assert!(private_file::remove(&handoff, judge(&handoff)));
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
        for (letters, owner) in [
            ("broken", "{}"),
            ("nostrt", r#"{"pid":2147483647}"#),
            ("notick", r#"{"pid":2147483647,"processStartTimeTicks":"no ticks"}"#),
            ("number", r#"{"pid":2147483647,"processStartTimeTicks":1}"#),
            ("nobody", r#"{"pid":0,"processStartTimeTicks":null}"#),
            (
                "others",
                r#"{"pid":2147483647,"processStartTimeTicks":null,"host":"one"}"#,
            ),
        ] {
            owned_by(letters, owner);
        }
        let long = "1".repeat(2000);
        owned_by("larger", &format!(r#"{{"pid":1,"processStartTimeTicks":"{long}"}}"#));
        let before = std::fs::read_dir(&temporary).unwrap().count();
        let expected = Removed {
            suspicious: 12,
            ..Removed::default()
        };
        assert_eq!(remove(&root, tomorrow()).unwrap(), expected);
        assert_eq!(std::fs::read_dir(&temporary).unwrap().count(), before);
        assert!(root.join("elsewhere").exists());

        let gone = i32::MAX;
        owned_by("vacant", &format!(r#"{{"pid":{gone},"processStartTimeTicks":"1"}}"#));
        owned_by("unsaid", &format!(r#"{{"pid":{gone},"processStartTimeTicks":null}}"#));
        // Another process has the number now.
        owned_by("reused", &format!(r#"{{"pid":{this},"processStartTimeTicks":"1"}}"#));
        assert_eq!(remove(&root, tomorrow()).unwrap().roots, 3);
    }

    #[test]
    fn a_store_with_the_name_of_a_handoff_stays() {
        let (_place, root) = place();
        let inbox = root.join("state/inbox");
        directory(&inbox);
        file(&inbox.join("store.upload"), "a store");
        symlink(&inbox, root.join("linked")).unwrap();
        directory(&root.join("elsewhere"));
        let store = inbox.join("store.upload");
        for (named, opened) in [
            (store.clone(), &store),
            (root.join("linked/store.upload"), &root.join("later.sqlite")),
            // The link was moved after the store was opened.
            (root.join("elsewhere/store.upload"), &store),
        ] {
            let mut paths = paths(&root);
            paths.database = named;
            let removed = remove_leftovers(&paths, &InUse::of(&paths, None, opened), tomorrow()).unwrap();
            assert_eq!((removed.inbox_files, removed.suspicious_in_inbox), (0, 1));
        }
        assert_eq!(remove(&root, tomorrow()).unwrap().inbox_files, 1);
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
        directory(&inbox);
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

        // One that others may look into is refused as it is.
        file(&inbox.join("handoff-2.upload"), "1234");
        for mode in [0o755, 0o500] {
            std::fs::set_permissions(&inbox, Permissions::from_mode(mode)).unwrap();
            assert!(matches!(remove(&root, tomorrow()), Err(RecoveryError::Inbox(_))));
            assert_eq!(std::fs::metadata(&inbox).unwrap().mode() & 0o777, mode);
            assert!(inbox.join("handoff-2.upload").exists());
        }
    }
}
