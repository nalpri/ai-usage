//! A target has one lock, even before its directory exists. Its name is shared with the TypeScript application.

use std::io;

use ai_usage_platform::clock::Clock;
use rustix::fs::{AtFlags, CWD, FileType, Mode, Stat};
use rustix::io::Errno;
use uuid::Uuid;

use crate::digest::Digest;
use crate::directory::{Directory, DirectoryChanged};
use crate::files::{Identity, kind_of};
use crate::library::SkillsError;
use crate::lock;
use crate::path;
use crate::plan::{ProjectionAction, Step};

/// Only a missing name lets us try the parent. A file in the middle fails the original lookup.
fn deepest(path: &str) -> io::Result<(&str, Stat)> {
    let mut existing = path;
    loop {
        match rustix::fs::lstat(existing) {
            Ok(stat) => return Ok((existing, stat)),
            Err(Errno::NOENT) if existing != "/" => {
                let (parent, _) = existing.rsplit_once('/').ok_or(io::ErrorKind::InvalidInput)?;
                existing = if parent.is_empty() { "/" } else { parent };
            }
            Err(error) => return Err(error.into()),
        }
    }
}

/// A directory opened through the existing ancestors, which may themselves be links.
struct Parent {
    path: String,
    canonical: String,
    directory: Directory,
    allow_link: bool,
}

impl Parent {
    fn open(path: &str, canonical: &str) -> io::Result<Self> {
        let directory = Directory::at(canonical)?;
        Ok(Self {
            path: path.to_owned(),
            canonical: canonical.to_owned(),
            directory,
            allow_link: false,
        })
    }

    fn is_current(&self) -> io::Result<bool> {
        let flags = if self.allow_link {
            AtFlags::empty()
        } else {
            AtFlags::SYMLINK_NOFOLLOW
        };
        let stat = match rustix::fs::statat(CWD, &*self.path, flags) {
            Ok(stat) => stat,
            Err(Errno::NOENT | Errno::NOTDIR | Errno::LOOP) => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        Ok(kind_of(&stat) == FileType::Directory
            && Identity::of(&stat) == self.directory.identity()?
            && path::canonical(&self.path)? == self.canonical)
    }

    fn check(&self) -> io::Result<()> {
        if self.is_current()? {
            Ok(())
        } else {
            Err(io::Error::other(DirectoryChanged))
        }
    }

    fn below(&self, name: &str, mode: Mode) -> io::Result<Self> {
        let directory = self.directory.ensure_checked(name, mode, || self.check())?;
        Ok(Self {
            path: path::join(&self.path, &[name]),
            canonical: path::join(&self.canonical, &[name]),
            directory,
            allow_link: false,
        })
    }
}

fn locked(
    home: &str,
    canonical: &str,
    clock: &Clock,
    work: impl FnOnce() -> Result<(), SkillsError>,
) -> Result<(), SkillsError> {
    let private = path::join(&path::absolute(home)?, &[".config", "ai-usage"]);
    locked_in(&private, canonical, clock, work)
}

/// The locks are in the private directory of the application, which is made if it is missing, and stays as it is if not.
fn locked_in<T>(
    private: &str,
    canonical: &str,
    clock: &Clock,
    work: impl FnOnce() -> Result<T, SkillsError>,
) -> Result<T, SkillsError> {
    // Even the deepest existing parent of the locks may be a link. Only the lock directory itself may not be one.
    let (existing, _) = deepest(private)?;
    let mut parent = Parent::open(existing, &path::canonical(existing)?)?;
    parent.allow_link = true;
    let missing = private.strip_prefix(existing).ok_or(SkillsError::AncestorChanged)?;
    for name in missing.split('/').filter(|name| !name.is_empty()) {
        parent = parent.below(name, Mode::RWXU)?;
    }
    let leaf = "skills-projection-locks";
    if let Some(stat) = parent.directory.entry(leaf)? {
        if kind_of(&stat) != FileType::Directory {
            return Err(SkillsError::UnsafeLocks(path::join(private, &[leaf])));
        }
        // macOS requires read access even to open a directory for fchmod.
        #[cfg(target_os = "macos")]
        if !Mode::from_raw_mode(stat.st_mode).contains(Mode::RUSR) {
            parent
                .directory
                .reopen_private(leaf, Identity::of(&stat), || parent.check())?;
        }
    }
    let locks = parent.below(leaf, Mode::RWXU)?;
    locks.directory.make_private(|| locks.check())?;
    let name = format!("{}.lock", Digest::of(canonical.as_bytes()).as_str());
    lock::alone(&locks.directory, &name, clock, || {
        locks.check()?;
        work()
    })
}

/// Only the deepest existing name must itself be a directory. The other names still have to be made.
fn target_parent(target: &str) -> Result<(Parent, &str), SkillsError> {
    let (existing, stat) = deepest(target)?;
    if kind_of(&stat) != FileType::Directory {
        return Err(SkillsError::UnsafeAncestor(existing.to_owned()));
    }
    let parent = Parent::open(existing, &path::canonical(existing)?)?;
    if parent.directory.identity()? != Identity::of(&stat) {
        return Err(SkillsError::AncestorChanged);
    }
    let missing = target.strip_prefix(existing).ok_or(SkillsError::AncestorChanged)?;
    Ok((parent, missing))
}

/// Runs `work` while nobody else, in either application, changes the directory `target` under its lock. The locks are in
/// `state`, a private directory of the application. Another process is waited for up to ten seconds, on this thread. When
/// the lock could not be kept, what came of the work is lost, as others may have worked at the same time.
pub fn alone_at<T>(state: &str, target: &str, clock: &Clock, work: impl FnOnce() -> T) -> Result<T, SkillsError> {
    let target = path::absolute(target)?;
    let (parent, missing) = target_parent(&target)?;
    let canonical = path::join(&parent.canonical, &[missing]);
    locked_in(&path::absolute(state)?, &canonical, clock, || Ok(work()))
}

/// Keep the original parent open. Another process may have made some of the missing names while we waited.
pub(crate) fn create(home: &str, target: &str, clock: &Clock) -> Result<(), SkillsError> {
    let target = path::absolute(target)?;
    let (mut parent, missing) = target_parent(&target)?;
    let canonical = path::join(&parent.canonical, &[missing]);
    locked(home, &canonical, clock, || {
        let (current, rest) = target_parent(&target)?;
        if path::join(&current.canonical, &[rest]) != canonical || !parent.is_current()? {
            return Err(SkillsError::AncestorChanged);
        }
        for name in missing.split('/').filter(|name| !name.is_empty()) {
            if parent
                .directory
                .entry(name)?
                .is_some_and(|stat| kind_of(&stat) != FileType::Directory)
            {
                return Err(SkillsError::UnsafeComponent(path::join(&parent.path, &[name])));
            }
            parent = parent.below(name, Mode::RWXU | Mode::RWXG | Mode::RWXO)?;
        }
        if !parent.is_current()? {
            return Err(SkillsError::AncestorChanged);
        }
        Ok(())
    })
}

pub(crate) fn apply(home: &str, action: &ProjectionAction, clock: &Clock) -> Result<(), SkillsError> {
    let (target, observed, install) = match &action.step {
        Step::CreateSymlink {
            source_path,
            target_identity,
        } => (target_identity, None, Some(source_path)),
        Step::RepairSymlink {
            observed_source_path,
            source_path,
            target_identity,
        } => (target_identity, Some(observed_source_path), Some(source_path)),
        Step::UnlinkManagedSymlink {
            observed_source_path,
            target_identity,
            ..
        } => (target_identity, Some(observed_source_path), None),
        Step::Noop { .. } | Step::RefuseUnmanagedMutation { .. } => return Ok(()),
    };
    let name = action.skill_name.as_str();
    let path = path::absolute(&path::join(&action.path, &[".."]))?;
    locked(home, &target.canonical_path, clock, || {
        let parent = match Parent::open(&path, &target.canonical_path) {
            Ok(parent) => parent,
            Err(error) if DirectoryChanged::explains(&error) => return Err(SkillsError::TargetChanged),
            Err(error) => return Err(error.into()),
        };
        let opened = parent.directory.identity()?;
        if target.dev != opened.device.to_string() || target.ino != opened.inode.to_string() || !parent.is_current()? {
            return Err(SkillsError::TargetChanged);
        }
        let directory = &parent.directory;
        let still_there = || parent.is_current();
        let link = |source: &str| {
            if directory.symlink_if(source, name, still_there)? {
                Ok(())
            } else {
                Err(SkillsError::TargetChanged)
            }
        };
        let Some(observed) = observed else {
            if let Some(source) = install {
                link(source)?;
            }
            return Ok(());
        };
        let same_link = |entry: &str| -> io::Result<bool> {
            let Some(stat) = directory.entry(entry)? else {
                return Ok(false);
            };
            // Even a link recreated with identical bytes belongs to somebody else.
            let Some((identity, bytes)) = &action.observed_link else {
                return Ok(false);
            };
            Ok(kind_of(&stat) == FileType::Symlink
                && Identity::of(&stat) == *identity
                && directory.destination(entry)? == *bytes
                && path::led_to(&path, &String::from_utf8_lossy(bytes))? == *observed)
        };
        let claim = format!(".{name}.{}.old", Uuid::new_v4());
        let unchanged = || Ok(still_there()? && same_link(name)?);
        if !directory.publish_if(name, &claim, false, unchanged)? {
            return Err(SkillsError::ProjectionChanged);
        }
        let restore = |failure| match directory.publish_if(&claim, name, false, still_there) {
            Ok(true) => Err(failure),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                Err(SkillsError::Retained(path::join(&path, &[&claim])))
            }
            result => Err(SkillsError::RestoreProjection {
                path: path::join(&path, &[&claim]),
                failure: Box::new(failure),
                restore: result.err().unwrap_or_else(|| io::Error::other("the target moved")),
            }),
        };
        // A file or even a directory may have taken its place between the check and the move.
        match same_link(&claim) {
            Ok(true) => {}
            Ok(false) => return restore(SkillsError::ProjectionChanged),
            Err(error) => return restore(error.into()),
        }
        if let Some(source) = install
            && let Err(error) = link(source)
        {
            return restore(error);
        }
        let can_remove = || {
            if !still_there()? {
                return Err(io::Error::other("the target moved"));
            }
            same_link(&claim)
        };
        match directory.remove_if(&claim, can_remove) {
            Ok(true) => Ok(()),
            Ok(false) => Err(SkillsError::ProjectionChanged),
            Err(error) if install.is_none() => restore(error.into()),
            Err(error) => Err(error.into()),
        }
    })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    use serde_json::json;

    use super::*;
    use crate::directory::moment;
    use crate::library::Library;
    use crate::name::SkillName;
    use crate::settings::Settings;

    struct Place {
        _home: tempfile::TempDir,
        home: PathBuf,
    }

    impl Place {
        fn new() -> Self {
            let home = tempfile::tempdir().unwrap();
            let path = home.path().canonicalize().unwrap();
            fs::create_dir_all(path.join("library/skills/one")).unwrap();
            fs::write(path.join("library/skills/one/SKILL.md"), "mine").unwrap();
            fs::create_dir_all(path.join("tools/target")).unwrap();
            Self {
                _home: home,
                home: path,
            }
        }

        fn library(&self, target: &str) -> Library {
            let settings = json!({
                "sourceRepoPath": self.home.join("library"),
                "targets": {"tool": {"enabled": true, "kind": "custom", "path": self.home.join(target), "scope": "system"}},
            });
            let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
            Library::new(settings, self.home.to_str().unwrap(), clock()).unwrap()
        }

        fn plan(&self) -> ProjectionAction {
            self.library("tools/target").preview().unwrap().actions.pop().unwrap()
        }

        fn apply(&self, action: &ProjectionAction) -> Result<(), SkillsError> {
            apply(self.home.to_str().unwrap(), action, &clock())
        }

        fn target(&self) -> PathBuf {
            self.home.join("tools/target")
        }
    }

    fn clock() -> Clock {
        Clock::from_environment().unwrap()
    }

    #[test]
    fn the_projection_lock_directory_regains_owner_read_access() {
        use std::os::unix::fs::PermissionsExt as _;
        for mode in [0o300, 0o200, 0o000] {
            let place = Place::new();
            let locks = place.home.join(".config/ai-usage/skills-projection-locks");
            fs::create_dir_all(&locks).unwrap();
            fs::set_permissions(&locks, fs::Permissions::from_mode(mode)).unwrap();
            place.apply(&place.plan()).unwrap();
            assert_eq!(fs::metadata(&locks).unwrap().permissions().mode() & 0o777, 0o700);
            assert!(place.target().join("one").is_symlink());
        }
    }

    #[test]
    fn repairing_lock_permissions_never_follows_a_replacement_link() {
        use std::os::unix::fs::PermissionsExt as _;
        let place = Place::new();
        let locks = place.home.join(".config/ai-usage/skills-projection-locks");
        let other = place.home.join("other");
        fs::create_dir_all(&locks).unwrap();
        fs::create_dir(&other).unwrap();
        fs::set_permissions(&other, fs::Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(&locks, fs::Permissions::from_mode(0o300)).unwrap();
        let action = place.plan();
        let home = place.home.clone();
        let swap = move || {
            fs::rename(&locks, home.join("moved")).unwrap();
            symlink(home.join("other"), locks).unwrap();
        };
        let (result, acted) = moment::meanwhile(0, swap, || place.apply(&action));
        assert!(acted && result.is_err());
        fs::set_permissions(place.home.join("moved"), fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(fs::metadata(&other).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(fs::read_dir(other).unwrap().count(), 0);
        assert_eq!(fs::read_dir(place.target()).unwrap().count(), 0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_last_permission_check_and_the_system_call_both_protect_replacements() {
        use std::os::unix::fs::PermissionsExt as _;
        for late in [false, true] {
            let place = Place::new();
            let locks = place.home.join(".config/ai-usage/skills-projection-locks");
            let other = place.home.join("other");
            fs::create_dir_all(&locks).unwrap();
            fs::create_dir(&other).unwrap();
            fs::set_permissions(&other, fs::Permissions::from_mode(0o755)).unwrap();
            fs::set_permissions(&locks, fs::Permissions::from_mode(0o300)).unwrap();
            let action = place.plan();
            let home = place.home.clone();
            let swap = move || {
                fs::rename(&locks, home.join("moved")).unwrap();
                if late {
                    symlink(home.join("other"), locks).unwrap();
                } else {
                    fs::rename(home.join("other"), locks).unwrap();
                }
            };
            let result = if late {
                let mut swap = Some(swap);
                moment::intercept(
                    move |call, _| {
                        if call == "chmod" {
                            swap.take().unwrap()();
                        }
                        Ok(())
                    },
                    || place.apply(&action),
                )
            } else {
                moment::meanwhile(0, swap, || place.apply(&action)).0
            };
            assert!(result.is_err());
            let replacement = place.home.join(".config/ai-usage/skills-projection-locks");
            assert_eq!(replacement.is_symlink(), late);
            assert_eq!(fs::metadata(replacement).unwrap().permissions().mode() & 0o777, 0o755);
            fs::set_permissions(place.home.join("moved"), fs::Permissions::from_mode(0o700)).unwrap();
        }
    }

    #[test]
    fn no_replacement_directory_receives_a_link() {
        for changes in 0.. {
            let place = Place::new();
            let action = place.plan();
            let home = place.home.clone();
            let installed = std::rc::Rc::new(std::cell::Cell::new(false));
            let before = installed.clone();
            let swap = move || {
                before.set(home.join("tools/target/one").is_symlink());
                fs::rename(home.join("tools/target"), home.join("moved")).unwrap();
                fs::create_dir(home.join("tools/target")).unwrap();
            };
            let (result, acted) = moment::meanwhile(changes, swap, || place.apply(&action));
            if !acted {
                result.unwrap();
                assert!(place.target().join("one").is_symlink());
                break;
            }
            let moved = place.home.join("moved/one");
            assert_eq!(moved.is_symlink(), installed.get());
            if installed.get() {
                // The change was made while releasing the lock.
                result.unwrap();
                assert_eq!(fs::read_link(moved).unwrap(), place.home.join("library/skills/one"));
            } else {
                assert!(
                    matches!(result, Err(SkillsError::TargetChanged)),
                    "at {changes}: {result:?}"
                );
            }
            assert_eq!(fs::read_dir(place.target()).unwrap().count(), 0, "change {changes}");
        }
        let place = Place::new();
        let action = place.plan();
        fs::rename(place.target(), place.home.join("gone")).unwrap();
        fs::create_dir(place.target()).unwrap();
        assert!(matches!(place.apply(&action), Err(SkillsError::TargetChanged)));
    }

    #[test]
    fn only_a_real_directory_can_be_the_deepest_existing_ancestor() {
        let place = Place::new();
        let alias = place.home.join("alias");
        symlink("tools", &alias).unwrap();
        let library = place.library("alias/target");
        library.reconcile_all().unwrap();
        assert_eq!(
            fs::read_link(place.target().join("one")).unwrap(),
            place.home.join("library/skills/one")
        );
        place.library("alias/target/new/deep").create_target("tool").unwrap();
        assert!(place.target().join("new/deep").is_dir());
        for path in ["alias", "alias/new"] {
            let error = place.library(path).create_target("tool").unwrap_err();
            assert!(matches!(error, SkillsError::UnsafeAncestor(path) if path == alias.to_str().unwrap()));
        }
    }

    #[test]
    fn redirecting_an_ancestor_after_planning_leaves_both_directories_alone() {
        let place = Place::new();
        let alias = place.home.join("alias");
        let other = place.home.join("other/target");
        fs::create_dir_all(&other).unwrap();
        symlink("tools", &alias).unwrap();
        let action = place.library("alias/target").preview().unwrap().actions.pop().unwrap();
        fs::remove_file(&alias).unwrap();
        symlink("other", &alias).unwrap();
        assert!(matches!(place.apply(&action), Err(SkillsError::TargetChanged)));
        for directory in [place.target(), other] {
            assert_eq!(fs::read_dir(directory).unwrap().count(), 0);
        }
    }

    #[test]
    fn a_target_replaced_by_a_link_to_the_original_is_refused() {
        let place = Place::new();
        let action = place.plan();
        let original = place.home.join("original");
        fs::rename(place.target(), &original).unwrap();
        symlink(&original, place.target()).unwrap();
        assert!(matches!(place.apply(&action), Err(SkillsError::TargetChanged)));
        assert_eq!(fs::read_dir(original).unwrap().count(), 0);
    }

    #[test]
    fn a_link_to_a_moved_parent_changes_the_planned_canonical_path() {
        let place = Place::new();
        let action = place.plan();
        let moved = place.home.join("moved");
        fs::rename(place.home.join("tools"), &moved).unwrap();
        symlink(&moved, place.home.join("tools")).unwrap();
        assert!(matches!(place.apply(&action), Err(SkillsError::TargetChanged)));
        assert_eq!(fs::read_dir(moved.join("target")).unwrap().count(), 0);
    }

    #[test]
    fn redirected_ancestors_are_checked_before_making_a_directory() {
        let place = Place::new();
        let alias = place.home.join("alias");
        symlink("tools", &alias).unwrap();
        let other = place.home.join("other/target");
        fs::create_dir_all(&other).unwrap();
        let library = place.library("alias/target/new");
        let home = place.home.clone();
        let redirect = move |_| {
            let locks = home.join(".config/ai-usage/skills-projection-locks");
            if locks.is_dir()
                && fs::read_dir(locks)?.next().is_some()
                && fs::read_link(&alias)? == std::path::Path::new("tools")
            {
                fs::remove_file(&alias)?;
                symlink("other", &alias)?;
            }
            Ok(())
        };
        let answer = moment::before_each(redirect, || library.create_target("tool"));
        assert!(matches!(answer, Err(SkillsError::AncestorChanged)));
        for directory in [place.target(), other] {
            assert_eq!(fs::read_dir(directory).unwrap().count(), 0);
        }
    }

    #[test]
    fn the_same_lock_guards_a_missing_target_and_its_links_through_an_alias() {
        let place = Place::new();
        symlink("tools", place.home.join("alias")).unwrap();
        let library = place.library("alias/target/new");
        let target = place.target().join("new");
        let digest = Digest::of(target.to_str().unwrap().as_bytes());
        let lock = place
            .home
            .join(".config/ai-usage/skills-projection-locks")
            .join(format!("{}.lock", digest.as_str()));
        fs::create_dir_all(lock.parent().unwrap()).unwrap();
        symlink("no-lock", &lock).unwrap();
        assert!(matches!(
            library.create_target("tool"),
            Err(SkillsError::Lock(lock::LockError::IsLink(_)))
        ));
        assert!(!target.exists());
        fs::create_dir(&target).unwrap();
        assert!(matches!(
            library.reconcile_all(),
            Err(SkillsError::Lock(lock::LockError::IsLink(_)))
        ));
        assert_eq!(fs::read_dir(target).unwrap().count(), 0);
    }

    #[test]
    fn a_changed_ancestor_does_not_get_a_new_directory() {
        for changes in 0.. {
            let place = Place::new();
            let home = place.home.clone();
            let created = std::rc::Rc::new(std::cell::Cell::new(false));
            let before = created.clone();
            let swap = move || {
                before.set(home.join("tools/target/new/deep").is_dir());
                fs::rename(home.join("tools"), home.join("gone")).unwrap();
                fs::create_dir_all(home.join("tools/target")).unwrap();
            };
            let create = || {
                create(
                    place.home.to_str().unwrap(),
                    place.target().join("new/deep").to_str().unwrap(),
                    &clock(),
                )
            };
            let (result, acted) = moment::meanwhile(changes, swap, create);
            if !acted {
                result.unwrap();
                assert!(place.target().join("new/deep").is_dir());
                break;
            }
            assert_eq!(place.home.join("gone/target/new/deep").is_dir(), created.get());
            if created.get() {
                result.unwrap();
            } else {
                match result {
                    Err(SkillsError::AncestorChanged) => {}
                    Err(SkillsError::Io(error)) if matches!(error.get_ref(), Some(cause) if cause.is::<DirectoryChanged>()) =>
                        {}
                    other => panic!("at {changes}: {other:?}"),
                }
            }
            assert_eq!(fs::read_dir(place.target()).unwrap().count(), 0);
        }
    }

    #[test]
    fn the_directory_of_the_skills_is_never_unlinked() {
        let place = Place::new();
        let library = place.library("library/skills");
        let answer = library.toggle_skill(&SkillName::parse("one").unwrap(), false).unwrap();
        assert!(matches!(answer.actions[0].step, Step::RefuseUnmanagedMutation { .. }));
        assert_eq!(
            fs::read_to_string(place.home.join("library/skills/one/SKILL.md")).unwrap(),
            "mine"
        );
    }

    #[test]
    fn a_replacement_link_even_to_the_same_place_is_left_alone() {
        let place = Place::new();
        let link = place.target().join("one");
        symlink("gone", &link).unwrap();
        let action = place.plan();
        fs::rename(&link, place.home.join("original")).unwrap();
        symlink("gone", &link).unwrap();
        assert!(matches!(place.apply(&action), Err(SkillsError::ProjectionChanged)));
        assert_eq!(fs::read_link(link).unwrap(), PathBuf::from("gone"));
    }

    #[test]
    fn a_foreign_entry_at_either_name_is_kept() {
        for kind in ["directory", "file", "link"] {
            for at_claim in [false, true] {
                for changes in 0.. {
                    let place = Place::new();
                    let target = place.target();
                    let link = target.join("one");
                    symlink("gone", &link).unwrap();
                    let action = place.plan();
                    let inserted = std::rc::Rc::new(std::cell::RefCell::new(None));
                    let saved = inserted.clone();
                    let replace = move || {
                        let path = if at_claim {
                            let Some(entry) = fs::read_dir(target).unwrap().find(|entry| {
                                entry
                                    .as_ref()
                                    .unwrap()
                                    .path()
                                    .extension()
                                    .is_some_and(|ext| ext == "old")
                            }) else {
                                return;
                            };
                            entry.unwrap().path()
                        } else {
                            link
                        };
                        if path.is_symlink() {
                            fs::remove_file(&path).unwrap();
                        }
                        match kind {
                            "directory" => {
                                fs::create_dir(&path).unwrap();
                                fs::write(path.join("keep"), "theirs").unwrap();
                            }
                            "link" => symlink("theirs", &path).unwrap(),
                            _ => fs::write(&path, "theirs").unwrap(),
                        }
                        saved.replace(Some(path));
                    };
                    let (result, acted) = moment::meanwhile(changes, replace, || place.apply(&action));
                    if !acted {
                        break;
                    }
                    let name = place.target().join("one");
                    if let Some(path) = inserted.borrow().as_ref() {
                        if at_claim {
                            assert!(result.is_err());
                            assert_eq!(path.extension().unwrap(), "old");
                        } else {
                            assert_eq!(*path, name);
                        }
                        match kind {
                            "directory" => assert_eq!(fs::read_to_string(path.join("keep")).unwrap(), "theirs"),
                            "link" => assert_eq!(fs::read_link(path).unwrap(), PathBuf::from("theirs")),
                            _ => assert_eq!(fs::read_to_string(path).unwrap(), "theirs"),
                        }
                    } else {
                        result.as_ref().unwrap();
                        assert_eq!(fs::read_link(name).unwrap(), place.home.join("library/skills/one"));
                    }
                    if let Err(SkillsError::Retained(path)) = result {
                        assert_eq!(fs::read_link(path).unwrap(), PathBuf::from("gone"));
                    }
                }
            }
        }
    }

    #[test]
    fn a_broken_link_can_have_non_utf8_bytes() {
        use std::os::unix::ffi::OsStrExt as _;
        let place = Place::new();
        let link = place.target().join("one");
        symlink(std::ffi::OsStr::from_bytes(b"gone\xff"), &link).unwrap();
        place.apply(&place.plan()).unwrap();
        assert_eq!(fs::read_link(link).unwrap(), place.home.join("library/skills/one"));
    }

    #[test]
    fn a_failed_removal_puts_the_link_back_or_names_the_claim() {
        for refuse_restore in [false, true] {
            let place = Place::new();
            let link = place.target().join("one");
            symlink("gone", &link).unwrap();
            let mut action = place.plan();
            let Step::RepairSymlink {
                observed_source_path,
                source_path,
                target_identity,
            } = action.step
            else {
                panic!()
            };
            action.step = Step::UnlinkManagedSymlink {
                observed_source_path,
                source_path,
                target_identity,
            };
            let name = link.clone();
            let mut failed = false;
            let fail = move |_| {
                if !name.is_symlink() {
                    if !failed {
                        failed = true;
                        return Err(io::Error::other("cannot remove"));
                    }
                    if refuse_restore {
                        return Err(io::Error::other("cannot restore"));
                    }
                }
                Ok(())
            };
            let failure = moment::before_each(fail, || place.apply(&action)).unwrap_err();
            assert!(failure.to_string().contains("cannot remove"));
            if refuse_restore {
                assert!(failure.to_string().contains("cannot restore"));
                let SkillsError::RestoreProjection { path, .. } = failure else {
                    panic!()
                };
                assert_eq!(fs::read_link(path).unwrap(), PathBuf::from("gone"));
            } else {
                assert_eq!(fs::read_link(link).unwrap(), PathBuf::from("gone"));
            }
            assert_eq!(fs::read_dir(place.target()).unwrap().count(), 1);
        }
    }

    #[test]
    fn both_operations_hold_the_lock_named_by_the_canonical_target() {
        use std::cell::Cell;
        use std::rc::Rc;
        let place = Place::new();
        let target = place.target();
        let digest = Digest::of(target.to_str().unwrap().as_bytes());
        let lock = place
            .home
            .join(".config/ai-usage/skills-projection-locks")
            .join(format!("{}.lock", digest.as_str()));
        let action = place.plan();
        for creating in [false, true] {
            let path = lock.clone();
            let held = Rc::new(Cell::new(false));
            let observed = held.clone();
            let look = move |_| {
                if path.exists() {
                    observed.set(true);
                }
                Ok(())
            };
            let work = || {
                if creating {
                    create(place.home.to_str().unwrap(), target.to_str().unwrap(), &clock())
                } else {
                    place.apply(&action)
                }
            };
            moment::before_each(look, work).unwrap();
            assert!(held.get() && !lock.exists());
        }
    }

    #[test]
    fn other_crates_take_the_same_lock_in_the_directory_that_they_name() {
        use std::os::unix::fs::PermissionsExt as _;
        let place = Place::new();
        let target = place.target();
        let digest = Digest::of(target.to_str().unwrap().as_bytes());
        for (name, mode) in [("open", Some(0o755)), ("missing/state", None)] {
            let state = place.home.join(name);
            if let Some(mode) = mode {
                fs::create_dir(&state).unwrap();
                fs::set_permissions(&state, fs::Permissions::from_mode(mode)).unwrap();
            }
            let lock = state
                .join("skills-projection-locks")
                .join(format!("{}.lock", digest.as_str()));
            let alone = || {
                let target = format!("{}/../target/", target.display());
                alone_at(state.to_str().unwrap(), &target, &clock(), || lock.exists())
            };
            assert!(alone().unwrap() && !lock.exists());
            // Only a directory that was missing is closed to others.
            assert_eq!(
                fs::metadata(&state).unwrap().permissions().mode() & 0o777,
                mode.unwrap_or(0o700)
            );
            symlink("no-lock", &lock).unwrap();
            assert!(matches!(alone(), Err(SkillsError::Lock(lock::LockError::IsLink(_)))));
        }
    }

    #[test]
    fn a_failed_install_restores_the_original_link_without_replacing_an_interloper() {
        let place = Place::new();
        let target = place.target();
        let link = target.join("one");
        symlink("../other", &link).unwrap();
        let mut action = place.plan();
        if let Step::RepairSymlink { source_path, .. } = &mut action.step {
            *source_path = "\0".to_owned();
        }
        assert!(place.apply(&action).is_err());
        assert_eq!(fs::read_link(&link).unwrap(), PathBuf::from("../other"));
        let occupy = move |_| {
            if !link.is_symlink() && !link.exists() {
                fs::write(&link, "theirs")?;
            }
            Ok(())
        };
        let Err(SkillsError::Retained(path)) = moment::before_each(occupy, || place.apply(&action)) else {
            panic!("the claim should stay");
        };
        assert_eq!(fs::read_link(path).unwrap(), PathBuf::from("../other"));
        assert_eq!(fs::read_to_string(target.join("one")).unwrap(), "theirs");
    }
}
