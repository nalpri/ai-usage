//! The files that another machine exported its usage to.

use std::fs::OpenOptions;
use std::io::{self, Read as _};
use std::os::unix::fs::OpenOptionsExt as _;

use ai_usage_reports::portable::{InvalidSnapshot, MAX_BYTES, Merged, Snapshot};
use ai_usage_store::text_order::TextOrder;
use rustix::fs::OFlags;

/// The person learns which file it is, and not what is wrong with it.
#[derive(Debug, thiserror::Error)]
#[error("Cannot read usage snapshot file: {path}")]
pub(crate) struct SnapshotFileError {
    path: String,
    source: SnapshotFault,
}

#[derive(Debug, thiserror::Error)]
enum SnapshotFault {
    #[error(transparent)]
    Io(#[from] io::Error),
    #[error("It is no regular file of at most {MAX_BYTES} bytes.")]
    NotAFile,
    #[error("It is no UTF-8.")]
    NoText,
    #[error(transparent)]
    Invalid(#[from] InvalidSnapshot),
}

/// Reads the files one after the other. The first that cannot be used ends it.
pub(crate) fn merge_files(paths: Vec<String>, order: &TextOrder) -> Result<Merged, SnapshotFileError> {
    let mut merged = Merged::default();
    for path in paths {
        match read(&path, order) {
            Ok(snapshot) => merged.add(snapshot),
            Err(source) => return Err(SnapshotFileError { path, source }),
        }
    }
    Ok(merged)
}

fn read(path: &str, order: &TextOrder) -> Result<Snapshot, SnapshotFault> {
    // A pipe that nobody writes to would never be opened, and a link may lead anywhere.
    let flags = OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(flags.bits().cast_signed())
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > MAX_BYTES {
        return Err(SnapshotFault::NotAFile);
    }
    // It may have grown since.
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if u64::try_from(bytes.len()).map_or(true, |length| length > MAX_BYTES) {
        return Err(SnapshotFault::NotAFile);
    }
    let text = String::from_utf8(bytes).map_err(|_| SnapshotFault::NoText)?;
    Ok(Snapshot::parse(text.strip_prefix('\u{feff}').unwrap_or(&text), order)?)
}
