//! How a file is written: [`publish`] is for the switches of the Skills, [`atomic`] and [`exclusive`] are for an edit of a
//! `SKILL.md`. An edit makes the calls of `packages/skills/src/filesystem.ts`, in the same order.

use std::fs::File;
use std::io::{self, Write as _};

use rustix::fs::{FileType, Mode};
use uuid::Uuid;

#[cfg(test)]
use crate::directory::moment;
use crate::directory::{Directory, before_call, before_change, sync_file};
use crate::files::{Contents, Identity, kind_of};
use crate::path;

/// The file still has to be the one that was read, with the same bytes.
pub(crate) fn unchanged(directory: &Directory, name: &str, file: Identity, expected: &[u8]) -> bool {
    matches!(directory.read(name, expected.len()), Contents::Whole { identity, bytes }
        if identity == file && bytes == expected)
}

pub(crate) fn mode(directory: &Directory, name: &str, file: Identity) -> io::Result<Mode> {
    let stat = directory
        .entry(name)?
        .filter(|stat| Identity::of(stat) == file)
        .ok_or_else(|| io::Error::other("the file was replaced"))?;
    Ok(Mode::from_raw_mode(stat.st_mode) & Mode::from_bits_truncate(0o777))
}

/// Returns the new identity, or none if the destination or the temporary file changed meanwhile.
/// The caller records that identity before syncing the directory. Even a failed sync leaves the new name.
pub(crate) fn publish(
    directory: &Directory,
    name: &str,
    temporary: &str,
    text: &[u8],
    mode: Mode,
    previous: Option<(Identity, &[u8])>,
) -> io::Result<Option<Identity>> {
    let mut file = directory.create(temporary, Mode::RUSR | Mode::WUSR)?;
    let identity = Identity::of(&rustix::fs::fstat(&file)?);
    let mut written = 0;
    let result = (|| {
        while written < text.len() {
            before_change()?;
            if !text
                .get(..written)
                .is_some_and(|bytes| unchanged(directory, temporary, identity, bytes))
            {
                return Ok(None);
            }
            let rest = text.get(written..).ok_or_else(|| io::Error::other("short write"))?;
            let count = file.write(rest)?;
            if count == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            written += count;
        }
        before_change()?;
        rustix::fs::fchmod(&file, mode)?;
        before_change()?;
        file.sync_all()?;
        let check = || {
            unchanged(directory, temporary, identity, text)
                && previous.is_none_or(|(id, old)| unchanged(directory, name, id, old))
        };
        if !directory.publish_if(temporary, name, previous.is_some(), || Ok(check()))? {
            return Ok(None);
        }
        Ok(Some(identity))
    })();
    if !matches!(result, Ok(Some(_))) {
        drop(directory.remove_if(temporary, || {
            Ok(text
                .get(..written)
                .is_some_and(|bytes| unchanged(directory, temporary, identity, bytes)))
        }));
    }
    result
}

/// `atomicWriteFile`: puts a whole file in the place of whatever has the name, and keeps the mode of that.
pub(crate) fn atomic(directory: &Directory, name: &str, text: &[u8], otherwise: Mode) -> io::Result<()> {
    let mode = mode_or(directory, name, otherwise)?;
    let temporary = format!(".{name}.{}.tmp", Uuid::new_v4());
    exclusive(directory, &temporary, text, mode)?;
    if let Err(error) = directory.rename(&temporary, name) {
        drop(directory.remove_if(&temporary, || Ok(true)));
        return Err(error);
    }
    directory.sync()
}

/// `writeExclusiveFile`: writes a file where there is none. One that could not be written does not stay.
pub(crate) fn exclusive(directory: &Directory, name: &str, text: &[u8], mode: Mode) -> io::Result<()> {
    let mut file = directory.create(name, mode)?;
    let written = fill(&mut file, name, text, mode);
    if written.is_err() {
        drop(directory.remove_if(name, || Ok(true)));
    }
    written
}

fn fill(file: &mut File, name: &str, text: &[u8], mode: Mode) -> io::Result<()> {
    before_call("chmod", &[name])?;
    rustix::fs::fchmod(&*file, mode)?;
    #[cfg(test)]
    moment::at_write(file, name, text)?;
    file.write_all(text)?;
    sync_file(file, name)
}

/// `existingRegularFileMode`: the mode of a file, or `otherwise` when there is none.
pub(crate) fn mode_or(directory: &Directory, name: &str, otherwise: Mode) -> io::Result<Mode> {
    let file = match directory.open(name) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(otherwise),
        opened => opened?,
    };
    before_call("stat", &[name])?;
    let stat = rustix::fs::fstat(&file)?;
    if kind_of(&stat) != FileType::RegularFile {
        let path = path::join(&directory.path, &[name]);
        let message = format!("atomic write destination must be a regular file: {path}");
        return Err(io::Error::other(message));
    }
    Ok(Mode::from_raw_mode(stat.st_mode) & Mode::from_bits_truncate(0o777))
}
