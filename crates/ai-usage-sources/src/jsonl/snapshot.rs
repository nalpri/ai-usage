//! Replaying a history must see precisely the prefix parsed on the first pass.
//! Keep one descriptor, not the contents. The digest also catches a truncation
//! followed by a rewrite long enough to reach the original end.
use std::io::{Read as _, Seek as _};
use std::path::Path;

use sha2::{Digest as _, Sha256};
use tokio_util::sync::CancellationToken;

use super::{Archive, HistoryError, HistoryFault, OpenFile, ReadLimits, Records, WholeText};

pub(crate) struct Snapshot {
    source: OpenFile,
    limits: ReadLimits,
    digest: Option<[u8; 32]>,
}

impl Snapshot {
    pub(crate) fn open(path: &Path, limits: ReadLimits) -> Result<Self, HistoryError> {
        let source = OpenFile::open(path, limits.file_bytes).map_err(|e| e.at(path))?;
        #[cfg(test)]
        AFTER_OPEN.with(|hook| change(hook, path));
        Ok(Self {
            source,
            limits,
            digest: None,
        })
    }

    pub(crate) fn read(
        &mut self,
        path: &Path,
        cancel: &CancellationToken,
        visit: impl FnMut(&str),
    ) -> Result<WholeText, HistoryError> {
        self.pass(path, cancel, visit).map_err(|e| e.at(path))
    }

    fn pass(
        &mut self,
        path: &Path,
        cancel: &CancellationToken,
        visit: impl FnMut(&str),
    ) -> Result<WholeText, HistoryFault> {
        let source = &mut self.source;
        if self.digest.is_some() {
            #[cfg(test)]
            BEFORE_REPLAY.with(|hook| change(hook, path));
            source.is_still_at(path)?;
            source.file.rewind()?;
        }
        let mut digest = Sha256::new();
        let mut records = Records::new(self.limits.record_bytes, visit);
        records.digest = Some(&mut digest);
        let text = if path.extension().is_some_and(|ext| ext == "zst") {
            let bound = self.limits.archive_content_bytes.min(self.limits.file_bytes);
            let mut archive = Archive::open(&source.file, source.size, bound, cancel)?;
            let read = records.read_all(&mut archive, bound, cancel);
            archive.finish(read)?
        } else {
            let mut prefix = (&source.file).take(source.size);
            let text = records.read_all(&mut prefix, self.limits.file_bytes, cancel)?;
            if prefix.limit() != 0 {
                return Err(HistoryFault::Changed);
            }
            text
        };
        source.is_still_at(path)?;
        let hash: [u8; 32] = digest.finalize().into();
        if self.digest.is_some_and(|first| first != hash) {
            return Err(HistoryFault::Changed);
        }
        self.digest = Some(hash);
        Ok(text)
    }
}

/// What a test does to the files at that moment.
#[cfg(test)]
type Change = std::cell::Cell<Option<fn(&Path)>>;

#[cfg(test)]
thread_local! {
    pub(crate) static AFTER_OPEN: Change = const { Change::new(None) };
    pub(crate) static BEFORE_REPLAY: Change = const { Change::new(None) };
}

#[cfg(test)]
fn change(hook: &Change, path: &Path) {
    if let Some(change) = hook.take() {
        change(path);
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test that stops says where")]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_replay_stops_mid_read_and_refuses_a_rewritten_prefix() {
        let home = tempfile::TempDir::new().unwrap();
        let path = home.path().join("history.jsonl");
        let text = "a\n".repeat(super::super::CHUNK_BYTES);
        fs::write(&path, &text).unwrap();
        let limits = ReadLimits {
            file_bytes: 200_000,
            archive_content_bytes: 200_000,
            record_bytes: 100,
        };
        let mut input = Snapshot::open(&path, limits).unwrap();
        let cancel = CancellationToken::new();
        input.read(&path, &cancel, |_| {}).unwrap();
        let mut count = 0;
        let error = input
            .read(&path, &cancel, |_| {
                count += 1;
                cancel.cancel();
            })
            .unwrap_err();
        assert!(error.is_cancelled() && count > 0 && count < text.len() / 2);
        fs::write(&path, text.replace('a', "b")).unwrap();
        let error = input.read(&path, &CancellationToken::new(), |_| {}).unwrap_err();
        assert!(matches!(error.fault, HistoryFault::Changed));
    }
}
