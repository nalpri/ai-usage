//! A directory that stays the same one whatever takes its name.
//!
//! What is written goes through a [`Directory`], which was opened and then found to be the one at its path: a link that takes
//! the place of the directory, or of one above it, changes nothing for whoever holds it.

use std::fs::File;
use std::io;
use std::os::fd::OwnedFd;

use rustix::fs::{AtFlags, Mode, OFlags, RenameFlags, Stat};
use rustix::io::Errno;

use crate::files::{self, Contents, Identity, READING};
use crate::path;

/// A directory that nobody may list can still be written to by name.
#[cfg(target_os = "linux")]
const REACHING: OFlags = OFlags::PATH;
#[cfg(not(target_os = "linux"))]
const REACHING: OFlags = OFlags::RDONLY;

/// A directory of its own, whatever takes its name later.
#[derive(Debug)]
pub(crate) struct Directory {
    handle: OwnedFd,
}

impl Directory {
    /// The directory at a path that has no link in it. One that a link leads to by now is refused.
    pub(crate) fn at(canonical: &str) -> io::Result<Self> {
        let flags = REACHING | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let handle = rustix::fs::open(canonical, flags, Mode::empty())?;
        let opened = Identity::of(&rustix::fs::fstat(&handle)?);
        // A link above it may have led elsewhere when it was opened. It is not the same directory then, or there still is
        // a link.
        let is_there = path::canonical(canonical)? == canonical;
        if is_there && Identity::of(&rustix::fs::lstat(canonical)?) == opened {
            Ok(Self { handle })
        } else {
            Err(io::Error::other("another directory took its place"))
        }
    }

    pub(crate) fn identity(&self) -> io::Result<Identity> {
        Ok(Identity::of(&rustix::fs::fstat(&self.handle)?))
    }

    /// The directory that one name after the other leads to. None of them may be a link.
    pub(crate) fn through(self, names: &str) -> io::Result<Self> {
        names
            .split('/')
            .filter(|name| !name.is_empty())
            .try_fold(self, |directory, name| directory.below(name))
    }

    /// A directory in it that is no link.
    pub(crate) fn below(&self, name: &str) -> io::Result<Self> {
        let flags = REACHING | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let handle = rustix::fs::openat(&self.handle, name, flags, Mode::empty())?;
        Ok(Self { handle })
    }

    /// Reaches a child without following a link, even when somebody else made it first.
    pub(crate) fn ensure(&self, name: &str, mode: Mode) -> io::Result<Self> {
        self.ensure_checked(name, mode, || Ok(()))
    }

    /// Check the parent after waiting and just before a missing name is made.
    pub(crate) fn ensure_checked(
        &self,
        name: &str,
        mode: Mode,
        check: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<Self> {
        let before = self.entry(name)?;
        if before.is_none() {
            before_change()?;
        }
        check()?;
        if before.is_none() {
            match rustix::fs::mkdirat(&self.handle, name, mode) {
                Ok(()) | Err(Errno::EXIST) => {}
                Err(error) => return Err(error.into()),
            }
        }
        let child = self.below(name)?;
        if let Some(stat) = before
            && child.identity()? != Identity::of(&stat)
        {
            return Err(io::Error::other("another directory took its place"));
        }
        Ok(child)
    }

    pub(crate) fn make_private(&self, check: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
        let opened = rustix::fs::openat(&self.handle, ".", flags, Mode::empty())?;
        before_change()?;
        check()?;
        Ok(rustix::fs::fchmod(opened, Mode::RWXU)?)
    }

    pub(crate) fn destination(&self, name: &str) -> io::Result<String> {
        let text = rustix::fs::readlinkat(&self.handle, name, Vec::new())?;
        text.into_string().map_err(io::Error::other)
    }

    pub(crate) fn symlink_if(&self, source: &str, name: &str, check: impl FnOnce() -> bool) -> io::Result<bool> {
        before_change()?;
        if !check() {
            return Ok(false);
        }
        rustix::fs::symlinkat(source, &self.handle, name)?;
        Ok(true)
    }

    /// Only a complete file may replace a known version under its lock.
    pub(crate) fn publish_if(
        &self,
        from: &str,
        to: &str,
        replace: bool,
        check: impl FnOnce() -> bool,
    ) -> io::Result<bool> {
        before_change()?;
        if !check() {
            return Ok(false);
        }
        if replace {
            rustix::fs::renameat(&self.handle, from, &self.handle, to)?;
        } else {
            rustix::fs::renameat_with(&self.handle, from, &self.handle, to, RenameFlags::NOREPLACE)?;
        }
        Ok(true)
    }

    pub(crate) fn read(&self, name: &str, most: usize) -> Contents {
        files::read_opened(rustix::fs::openat(&self.handle, name, READING, Mode::empty()), most)
    }

    /// What a name stands for, itself and not what it leads to.
    pub(crate) fn entry(&self, name: &str) -> io::Result<Option<Stat>> {
        match rustix::fs::statat(&self.handle, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(stat)),
            Err(Errno::NOENT) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) fn open(&self, name: &str) -> io::Result<File> {
        Ok(rustix::fs::openat(&self.handle, name, READING, Mode::empty())?.into())
    }

    /// Makes a file that nobody else can read, where there is nothing.
    pub(crate) fn create(&self, name: &str) -> io::Result<File> {
        before_change()?;
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        Ok(rustix::fs::openat(&self.handle, name, flags, Mode::RUSR | Mode::WUSR)?.into())
    }

    /// Gives a file a second name, where there is nothing. The answer is `false` when something is there.
    pub(crate) fn link_if(&self, name: &str, second: &str, check: impl FnOnce() -> bool) -> io::Result<bool> {
        before_change()?;
        if !check() {
            return Ok(false);
        }
        match rustix::fs::linkat(&self.handle, name, &self.handle, second, AtFlags::empty()) {
            Ok(()) => Ok(true),
            Err(Errno::EXIST) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// Takes a name away while it still stands for this file.
    pub(crate) fn remove(&self, name: &str, identity: Identity) -> io::Result<bool> {
        self.remove_if(name, || {
            let stat = self.entry(name)?;
            Ok(stat.is_some_and(|stat| Identity::of(&stat) == identity))
        })
    }

    /// Takes a name away if it is right to do so at the last moment.
    pub(crate) fn remove_if(&self, name: &str, is_right: impl FnOnce() -> io::Result<bool>) -> io::Result<bool> {
        before_change()?;
        if !is_right()? {
            return Ok(false);
        }
        match rustix::fs::unlinkat(&self.handle, name, AtFlags::empty()) {
            Ok(()) => Ok(true),
            Err(Errno::NOENT) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// The names that it has now stay after a power loss.
    pub(crate) fn sync(&self) -> io::Result<()> {
        before_change()?;
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
        let readable = rustix::fs::openat(&self.handle, ".", flags, Mode::empty())?;
        Ok(rustix::fs::fsync(readable)?)
    }
}

pub(crate) fn before_change() -> io::Result<()> {
    #[cfg(test)]
    moment::before_a_change()?;
    Ok(())
}

/// Lets a test do something before any change that is made.
#[cfg(test)]
pub(crate) mod moment {
    use std::cell::{Cell, RefCell};
    use std::io;
    use std::rc::Rc;

    type Act = Box<dyn FnMut(usize) -> io::Result<()>>;

    thread_local! {
        static CHANGES: Cell<usize> = const { Cell::new(0) };
        static ACT: RefCell<Option<Act>> = const { RefCell::new(None) };
    }

    /// Runs `work`, and `act` before each change, with how many there were before it. A change fails when `act` does.
    pub(crate) fn before_each<T>(act: impl FnMut(usize) -> io::Result<()> + 'static, work: impl FnOnce() -> T) -> T {
        CHANGES.set(0);
        ACT.set(Some(Box::new(act)));
        let done = work();
        ACT.set(None);
        done
    }

    /// Runs `work` until it has made so many changes. All that it tries afterwards fails, as it was killed.
    pub(crate) fn killed_after<T>(changes: usize, work: impl FnOnce() -> T) -> T {
        let act = move |made| {
            if made < changes {
                return Ok(());
            }
            Err(io::Error::other("the process was killed"))
        };
        before_each(act, work)
    }

    /// Runs `work`, and refuses the one change after so many.
    pub(crate) fn refused_after<T>(changes: usize, work: impl FnOnce() -> T) -> T {
        let act = move |made| {
            if made == changes {
                return Err(io::Error::other("the disk is full"));
            }
            Ok(())
        };
        before_each(act, work)
    }

    /// Runs `work`, and `act` before the change after so many. Says too whether there was one.
    pub(crate) fn meanwhile<T>(changes: usize, act: impl FnOnce() + 'static, work: impl FnOnce() -> T) -> (T, bool) {
        let has_acted = Rc::new(Cell::new(false));
        let (mut act, acted) = (Some(act), Rc::clone(&has_acted));
        let once = move |made| {
            if made == changes
                && let Some(act) = act.take()
            {
                act();
                acted.set(true);
            }
            Ok(())
        };
        (before_each(once, work), has_acted.get())
    }

    pub(crate) fn before_a_change() -> io::Result<()> {
        let made = CHANGES.get();
        CHANGES.set(made + 1);
        ACT.with_borrow_mut(|act| act.as_mut().map_or(Ok(()), |act| act(made)))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt as _, symlink};

    use super::*;

    fn text(path: &std::path::Path) -> &str {
        path.to_str().unwrap()
    }

    #[test]
    fn a_directory_behind_a_link_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("real/inner")).unwrap();
        symlink(root.join("real"), root.join("link")).unwrap();
        assert!(Directory::at(text(&root.join("real/inner"))).is_ok());
        assert!(Directory::at(text(&root.join("link"))).is_err());
        assert!(Directory::at(text(&root.join("link/inner"))).is_err());
    }

    #[test]
    fn a_directory_stays_the_one_that_was_opened() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let [place, moved, elsewhere] = ["place", "moved", "elsewhere"].map(|name| root.join(name));
        fs::create_dir(&place).unwrap();
        fs::create_dir(&elsewhere).unwrap();
        fs::write(place.join("a"), "").unwrap();
        fs::write(elsewhere.join("a"), "").unwrap();
        let directory = Directory::at(text(&place)).unwrap();
        fs::rename(&place, &moved).unwrap();
        symlink(&elsewhere, &place).unwrap();
        assert!(directory.link_if("a", "b", || true).unwrap());
        assert!(!directory.link_if("a", "b", || true).unwrap());
        let identity = Identity::of(&directory.entry("a").unwrap().unwrap());
        assert!(directory.remove("a", identity).unwrap());
        directory.sync().unwrap();
        assert!(moved.join("b").exists() && !moved.join("a").exists());
        assert!(elsewhere.join("a").exists() && !elsewhere.join("b").exists());
    }

    #[test]
    fn no_link_is_gone_through() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("one/two/three")).unwrap();
        symlink("one", root.join("link")).unwrap();
        symlink("two", root.join("one/link")).unwrap();
        let through = |names: &str| Directory::at(text(&root)).unwrap().through(names);
        let same = |names: &str, path: &str| {
            let expected = Identity::of(&rustix::fs::lstat(root.join(path)).unwrap());
            through(names).unwrap().identity().unwrap() == expected
        };
        assert!(same("one/two/three", "one/two/three") && same("one", "one") && same("", ""));
        for names in ["link/two", "one/link", "one/link/three", "link", "none"] {
            assert!(through(names).is_err(), "{names}");
        }
    }

    #[test]
    fn a_directory_that_nobody_may_list_is_reached_by_name() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        fs::write(root.join("a"), "text").unwrap();
        // macOS requires read access to open the handle. A handle already held still reaches the entries by name.
        let directory = Directory::at(text(&root)).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o300)).unwrap();
        #[cfg(target_os = "linux")]
        let directory = {
            drop(directory);
            Directory::at(text(&root)).unwrap()
        };
        assert!(matches!(directory.read("a", 9), Contents::Whole { bytes, .. } if bytes == b"text"));
        assert!(directory.link_if("a", "b", || true).unwrap());
        assert!(directory.sync().is_err());
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn only_the_file_that_was_seen_is_removed() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let directory = Directory::at(text(&root)).unwrap();
        // Kept, so that its number is not given to the next one.
        let first = directory.create("a").unwrap();
        let identity = Identity::of(&rustix::fs::fstat(&first).unwrap());
        fs::remove_file(root.join("a")).unwrap();
        assert!(!directory.remove("a", identity).unwrap());
        fs::write(root.join("a"), "").unwrap();
        assert!(!directory.remove("a", identity).unwrap());
        assert!(root.join("a").exists());
        assert_eq!(directory.create("a").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
    }
}
