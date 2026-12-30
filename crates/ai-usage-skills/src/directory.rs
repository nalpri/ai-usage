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

#[derive(Debug, thiserror::Error)]
#[error("another directory took its place")]
pub(crate) struct DirectoryChanged;

impl DirectoryChanged {
    pub(crate) fn explains(error: &io::Error) -> bool {
        matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory)
            || error.raw_os_error() == Some(Errno::LOOP.raw_os_error())
            || matches!(error.get_ref(), Some(cause) if cause.is::<Self>())
    }
}

/// A directory of its own, whatever takes its name later.
#[derive(Debug)]
pub(crate) struct Directory {
    handle: OwnedFd,
    pub(crate) path: String,
}

impl Directory {
    /// The directory at a path that has no link in it. One that a link leads to by now is refused.
    pub(crate) fn at(canonical: &str) -> io::Result<Self> {
        let flags = REACHING | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        before_call("open", &[canonical])?;
        let handle = rustix::fs::open(canonical, flags, Mode::empty())?;
        let opened = Identity::of(&rustix::fs::fstat(&handle)?);
        // A link above it may have led elsewhere when it was opened. It is not the same directory then, or there still is
        // a link.
        let is_there = path::canonical(canonical)? == canonical;
        if is_there && Identity::of(&rustix::fs::lstat(canonical)?) == opened {
            Ok(Self {
                handle,
                path: canonical.to_owned(),
            })
        } else {
            Err(io::Error::other(DirectoryChanged))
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
        Ok(Self {
            handle,
            path: path::join(&self.path, &[name]),
        })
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
            return Err(io::Error::other(DirectoryChanged));
        }
        Ok(child)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn reopen_private(
        &self,
        name: &str,
        identity: Identity,
        check: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<()> {
        before_change()?;
        check()?;
        if !self.entry(name)?.is_some_and(|stat| {
            Identity::of(&stat) == identity && files::kind_of(&stat) == rustix::fs::FileType::Directory
        }) {
            return Err(io::Error::other(DirectoryChanged));
        }
        before_call("chmod", &[name])?;
        Ok(rustix::fs::chmodat(
            &self.handle,
            name,
            Mode::RWXU,
            AtFlags::SYMLINK_NOFOLLOW,
        )?)
    }

    pub(crate) fn make_private(&self, check: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
        before_change()?;
        check()?;
        // Looking up "." requires search permission. Procfs names the open directory itself.
        #[cfg(target_os = "linux")]
        {
            use std::os::fd::AsRawFd as _;
            let path = format!("/proc/self/fd/{}", self.handle.as_raw_fd());
            rustix::fs::chmodat(rustix::fs::CWD, path, Mode::RWXU, AtFlags::empty())?;
        }
        #[cfg(not(target_os = "linux"))]
        rustix::fs::fchmod(&self.handle, Mode::RWXU)?;
        Ok(())
    }

    pub(crate) fn destination(&self, name: &str) -> io::Result<Vec<u8>> {
        let text = rustix::fs::readlinkat(&self.handle, name, Vec::new())?;
        Ok(text.into_bytes())
    }

    pub(crate) fn symlink_if(
        &self,
        source: &str,
        name: &str,
        check: impl FnOnce() -> io::Result<bool>,
    ) -> io::Result<bool> {
        before_change()?;
        if !check()? {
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
        check: impl FnOnce() -> io::Result<bool>,
    ) -> io::Result<bool> {
        before_change()?;
        if !check()? {
            return Ok(false);
        }
        if replace {
            rustix::fs::renameat(&self.handle, from, &self.handle, to)?;
        } else {
            let rename = || {
                before_call("rename", &[from, to])?;
                rustix::fs::renameat_with(&self.handle, from, &self.handle, to, RenameFlags::NOREPLACE)
            };
            match rename() {
                Ok(()) => {}
                // On these volumes the lock and the last lookup are all that either application has.
                Err(Errno::INVAL | Errno::NOTSUP | Errno::NOSYS) => {
                    if self.entry(to)?.is_some() {
                        return Err(Errno::EXIST.into());
                    }
                    rustix::fs::renameat(&self.handle, from, &self.handle, to)?;
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(true)
    }

    /// Gives a file another name, whatever had it before.
    pub(crate) fn rename(&self, from: &str, to: &str) -> io::Result<()> {
        before_change()?;
        before_call("rename", &[from, to])?;
        Ok(rustix::fs::renameat(&self.handle, from, &self.handle, to)?)
    }

    pub(crate) fn read(&self, name: &str, most: usize) -> Contents {
        files::read_opened(self.opened(name), name, most)
    }

    /// What a name stands for, itself and not what it leads to.
    pub(crate) fn entry(&self, name: &str) -> io::Result<Option<Stat>> {
        before_call("lstat", &[name])?;
        match rustix::fs::statat(&self.handle, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(stat)),
            Err(Errno::NOENT) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    /// The file that a name stands for. That there is none is an error here.
    pub(crate) fn identity_of(&self, name: &str) -> io::Result<Identity> {
        Ok(Identity::of(&self.entry(name)?.ok_or(Errno::NOENT)?))
    }

    fn opened(&self, name: &str) -> Result<OwnedFd, Errno> {
        before_call("open", &[name])?;
        rustix::fs::openat(&self.handle, name, READING, Mode::empty())
    }

    pub(crate) fn open(&self, name: &str) -> io::Result<File> {
        Ok(self.opened(name)?.into())
    }

    /// Makes a file, where there is nothing.
    pub(crate) fn create(&self, name: &str, mode: Mode) -> io::Result<File> {
        before_change()?;
        before_call("create", &[name])?;
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        Ok(rustix::fs::openat(&self.handle, name, flags, mode)?.into())
    }

    /// Gives a file a second name, where there is nothing. The answer is `false` when something is there.
    pub(crate) fn link(&self, name: &str, second: &str) -> io::Result<bool> {
        before_change()?;
        before_call("link", &[name, second])?;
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
        before_call("unlink", &[name])?;
        match rustix::fs::unlinkat(&self.handle, name, AtFlags::empty()) {
            Ok(()) => Ok(true),
            Err(Errno::NOENT) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// The names that it has now stay after a power loss.
    pub(crate) fn sync(&self) -> io::Result<()> {
        before_change()?;
        before_call("open", &["."])?;
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
        let readable = rustix::fs::openat(&self.handle, ".", flags, Mode::empty())?;
        before_call("sync", &["."])?;
        #[cfg(test)]
        if moment::is_quick() {
            return Ok(());
        }
        Ok(rustix::fs::fsync(readable)?)
    }
}

/// What a file holds now stays after a power loss.
pub(crate) fn sync_file(file: &File, name: &str) -> io::Result<()> {
    before_change()?;
    before_call("sync", &[name])?;
    #[cfg(test)]
    if moment::is_quick() {
        return Ok(());
    }
    file.sync_all()
}

/// Which call comes now, and on which names. A test may do something first, or have it fail.
#[cfg(not(test))]
pub(crate) const fn before_call(_call: &str, _names: &[&str]) -> Result<(), Errno> {
    Ok(())
}
#[cfg(test)]
pub(crate) use moment::at_call as before_call;

pub(crate) fn before_change() -> io::Result<()> {
    #[cfg(test)]
    moment::before_a_change()?;
    Ok(())
}

/// Lets a test do something before any change that is made.
#[cfg(test)]
pub(crate) mod moment {
    use std::cell::{Cell, RefCell};
    use std::fs::File;
    use std::io::{self, Write as _};
    use std::rc::Rc;

    use rustix::io::Errno;

    type Call = Box<dyn FnMut(&str, &[&str]) -> Result<(), Errno>>;
    thread_local! {
        static CALL: RefCell<Option<Call>> = const { RefCell::new(None) };
    }

    /// Intervene after the last check, at the system call itself.
    pub(crate) fn at_call(call: &str, names: &[&str]) -> Result<(), Errno> {
        CALL.with_borrow_mut(|hook| hook.as_mut().map_or(Ok(()), |hook| hook(call, names)))
    }

    /// A disk that is full still takes the first half of a text.
    pub(crate) fn at_write(file: &mut File, name: &str, text: &[u8]) -> io::Result<()> {
        let called = at_call("write", &[name]);
        if called == Err(Errno::NOSPC) {
            file.write_all(&text[..text.len() / 2])?;
        }
        Ok(called?)
    }

    pub(crate) fn intercept<T>(
        hook: impl FnMut(&str, &[&str]) -> Result<(), Errno> + 'static,
        work: impl FnOnce() -> T,
    ) -> T {
        CALL.set(Some(Box::new(hook)));
        let result = work();
        CALL.set(None);
        result
    }

    thread_local! {
        static IS_QUICK: Cell<bool> = const { Cell::new(false) };
    }

    /// Runs `work` without waiting for the disk, for a test that does it thousands of times.
    pub(crate) fn quickly<T>(work: impl FnOnce() -> T) -> T {
        IS_QUICK.set(true);
        let result = work();
        IS_QUICK.set(false);
        result
    }

    pub(crate) fn is_quick() -> bool {
        IS_QUICK.get()
    }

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
        assert!(directory.link("a", "b").unwrap());
        assert!(!directory.link("a", "b").unwrap());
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
        assert!(directory.link("a", "b").unwrap());
        assert!(directory.sync().is_err());
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn only_the_file_that_was_seen_is_removed() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let directory = Directory::at(text(&root)).unwrap();
        // Kept, so that its number is not given to the next one.
        let first = directory.create("a", Mode::RUSR).unwrap();
        let identity = Identity::of(&rustix::fs::fstat(&first).unwrap());
        fs::remove_file(root.join("a")).unwrap();
        assert!(!directory.remove("a", identity).unwrap());
        fs::write(root.join("a"), "").unwrap();
        assert!(!directory.remove("a", identity).unwrap());
        assert!(root.join("a").exists());
        assert_eq!(
            directory.create("a", Mode::RUSR).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
    }

    #[test]
    fn a_volume_without_exclusive_rename_still_checks_the_destination() {
        for error in [Errno::INVAL, Errno::NOTSUP, Errno::NOSYS] {
            let home = tempfile::tempdir().unwrap();
            let root = home.path().canonicalize().unwrap();
            let directory = Directory::at(text(&root)).unwrap();
            fs::write(root.join("a"), "mine").unwrap();
            fs::write(root.join("b"), "theirs").unwrap();
            let rename = |to| {
                moment::intercept(
                    move |call, _| if call == "rename" { Err(error) } else { Ok(()) },
                    || directory.publish_if("a", to, false, || Ok(true)),
                )
            };
            assert_eq!(rename("b").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(fs::read_to_string(root.join("b")).unwrap(), "theirs");
            assert!(rename("c").unwrap());
            assert_eq!(fs::read_to_string(root.join("c")).unwrap(), "mine");
        }
    }
}
