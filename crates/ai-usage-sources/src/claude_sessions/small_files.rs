//! The files beside the transcripts, which are small and read whole.

use std::io::Read as _;
use std::path::Path;

use crate::input::{HistoryFault, OpenFile, database_path};

/// The text of a regular file. The directory that holds it may be a link, and the file may not.
pub(super) fn text_of(path: &Path, most_bytes: u64) -> Result<String, HistoryFault> {
    let path = database_path(path)?;
    let opened = OpenFile::open(&path, most_bytes)?;
    let mut bytes = Vec::new();
    // It may have grown since it was measured.
    let read = (&opened.file).take(most_bytes + 1).read_to_end(&mut bytes)?;
    if u64::try_from(read).is_ok_and(|read| read > most_bytes) {
        return Err(HistoryFault::TooLarge(most_bytes));
    }
    opened.is_still_at(&path)?;
    let text = String::from_utf8(bytes).map_err(|_| HistoryFault::NotUtf8)?;
    Ok(text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(text))
}

/// The same for a file that the person writes, and may keep somewhere else behind a link.
pub(super) fn settings_text(path: &Path, most_bytes: u64) -> Result<String, HistoryFault> {
    text_of(&path.canonicalize()?, most_bytes)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use tempfile::TempDir;

    use super::*;

    #[test]
    fn a_small_file_is_read_whole_or_not_at_all() {
        let home = TempDir::new().unwrap();
        let path = home.path().join("file");
        fs::write(&path, "\u{feff}text").unwrap();
        assert_eq!(text_of(&path, 7).unwrap(), "text");
        assert!(matches!(text_of(&path, 6), Err(HistoryFault::TooLarge(6))));
        fs::write(&path, [b't', 0xff]).unwrap();
        assert!(matches!(text_of(&path, 7), Err(HistoryFault::NotUtf8)));
    }

    #[test]
    fn a_link_is_followed_to_settings_only() {
        let home = TempDir::new().unwrap();
        let (real, link) = (home.path().join("real"), home.path().join("link"));
        fs::create_dir(&real).unwrap();
        fs::write(real.join("file"), "text").unwrap();
        symlink(&real, &link).unwrap();
        symlink(real.join("file"), home.path().join("settings")).unwrap();
        assert_eq!(text_of(&link.join("file"), 9).unwrap(), "text");
        assert!(matches!(
            text_of(&home.path().join("settings"), 9),
            Err(HistoryFault::NotAFile)
        ));
        assert_eq!(settings_text(&home.path().join("settings"), 9).unwrap(), "text");
    }
}
