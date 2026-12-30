//! A whole file takes its name at once. In particular neither application ever sees a partial journal or a partial
//! Markdown temporary file. Both would have to treat either as somebody else's work and block recovery.

use std::io::{self, Write as _};

use rustix::fs::Mode;

#[cfg(test)]
use crate::directory::moment;
use crate::directory::{Directory, before_change, sync_file};
use crate::files::{Contents, Identity};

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
    let mut file = directory.create(temporary)?;
    let stat = || {
        #[cfg(test)]
        moment::at_call("fstat", temporary)?;
        rustix::fs::fstat(&file)
    };
    let identity = match stat() {
        Ok(stat) => Identity::of(&stat),
        Err(error) => {
            // Nothing tells this file from another one of its name, but an empty one is no loss.
            let is_empty = || Ok(matches!(directory.read(temporary, 0), Contents::Whole { .. }));
            drop(directory.remove_if(temporary, is_empty));
            return Err(error.into());
        }
    };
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
        sync_file(&file)?;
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
