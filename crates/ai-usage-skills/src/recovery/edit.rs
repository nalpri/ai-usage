//! An edit under the Markdown lock, in the steps of `writeSkillMarkdownWithHooks`.

use std::io;

use rustix::fs::Mode;
use serde_json::json;
use uuid::Uuid;

use super::{
    Artifact, CLAIM, JOURNAL, Journal, MARKDOWN, Phase, Record, Recovery, clean, is_unchanged, read_journal, recover,
    validate,
};
use crate::digest::Digest;
use crate::directory::Directory;
use crate::files::Contents;
use crate::library::Refusal;
use crate::markdown::MOST_BYTES;
use crate::write;

/// What a file gets that replaces none.
const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR);

impl Journal {
    fn line(&self) -> String {
        let phase = match self.phase {
            Phase::Prepared => "prepared",
            Phase::Claimed => "claimed",
            Phase::Published => "published",
        };
        let line = json!({
            "baseSha256": self.base,
            "newSha256": self.new,
            "operationId": self.operation,
            "phase": phase,
            "tempName": self.temporary(),
            "version": 1,
        });
        format!("{line}\n")
    }

    /// `writeSkillMarkdownJournal`.
    fn write(&self, directory: &Directory) -> io::Result<()> {
        write::atomic(directory, JOURNAL, self.line().as_bytes(), PRIVATE)
    }
}

/// Two errors, as the second one kept the first one from being undone.
#[derive(Debug, thiserror::Error)]
#[error("{failure}. Restoring SKILL.md also failed: {restore}")]
pub(super) struct NotRestored {
    pub(super) failure: io::Error,
    pub(super) restore: io::Error,
}

/// The caller holds the lock, and has it last.
pub(crate) fn edit(directory: &Directory, base: &Digest, text: &[u8]) -> io::Result<Option<Refusal>> {
    if recover(directory, &|| Ok(()))? == Recovery::Blocked {
        return Ok(Some(Refusal::Conflict));
    }
    if let Some(refusal) = refusal(&directory.read(MARKDOWN, MOST_BYTES), base) {
        return Ok(Some(refusal));
    }
    let mut journal = Journal {
        base: base.clone(),
        new: Digest::of(text),
        operation: Uuid::new_v4().to_string(),
        phase: Phase::Prepared,
    };
    journal.write(directory)?;
    if !claim(directory)? {
        let is_clean = clean(directory, &journal, None)?;
        return Ok(Some(if is_clean { Refusal::NotFound } else { Refusal::Conflict }));
    }
    // When this fails, the journal still says `prepared`, and the next reader takes the edit back.
    directory.sync()?;
    journal.phase = Phase::Claimed;
    journal.write(directory)?;
    if let Some(refusal) = refusal(&directory.read(CLAIM, MOST_BYTES), base) {
        return restore(directory, &journal, refusal).map(Some);
    }
    let temporary = journal.temporary();
    let written =
        write::mode_or(directory, CLAIM, PRIVATE).and_then(|mode| write::exclusive(directory, &temporary, text, mode));
    if let Err(failure) = written {
        return Err(restore_after(directory, &journal, failure));
    }
    match directory.link(&temporary, MARKDOWN) {
        Ok(true) => {}
        Ok(false) => {
            clean(directory, &journal, None)?;
            return Ok(Some(Refusal::Conflict));
        }
        Err(failure) => return Err(restore_after(directory, &journal, failure)),
    }
    // When this fails, the journal still says `claimed`, and the next reader finishes the edit.
    directory.sync()?;
    journal.phase = Phase::Published;
    journal.write(directory)?;
    if finish(directory, &journal)? {
        Ok(None)
    } else {
        Err(io::Error::other(
            "skill markdown recovery artifacts changed before cleanup",
        ))
    }
}

/// Why a file is not the one that is edited.
fn refusal(contents: &Contents, base: &Digest) -> Option<Refusal> {
    match contents {
        Contents::Longer(_) => Some(Refusal::TooLarge),
        Contents::Missing | Contents::NoFile | Contents::Unreadable => Some(Refusal::NotFound),
        Contents::Whole { bytes, .. } => (Digest::of(bytes) != *base).then_some(Refusal::Conflict),
    }
}

/// `claimSkillMarkdown`.
fn claim(directory: &Directory) -> io::Result<bool> {
    if directory.entry(CLAIM)?.is_some() {
        return Ok(false);
    }
    match directory.rename(MARKDOWN, CLAIM) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        renamed => renamed.map(|()| true),
    }
}

/// The new text has its name, and what is left of the edit goes unless somebody changed any of it.
fn finish(directory: &Directory, journal: &Journal) -> io::Result<bool> {
    let record = read_journal(directory);
    let temporary = validate(directory, &journal.temporary(), &journal.new);
    let markdown = directory.read(MARKDOWN, MOST_BYTES);
    let claim = validate(directory, CLAIM, &journal.base);
    let (Record::Valid(there, identity), Contents::Whole { identity: file, .. }, Artifact::Valid(claim)) =
        (record, markdown, claim)
    else {
        return Ok(false);
    };
    Ok(there == *journal
        && temporary == Artifact::Valid(file)
        && is_unchanged(directory, journal, identity)
        && directory.remove(CLAIM, claim)?
        && clean(directory, journal, Some((identity, temporary)))?)
}

/// `restoreClaimAndCleanupJournal`: gives the claim its name back. The answer is `refusal`, or a conflict when somebody
/// changed anything.
fn restore(directory: &Directory, journal: &Journal, refusal: Refusal) -> io::Result<Refusal> {
    let record = read_journal(directory);
    let temporary = validate(directory, &journal.temporary(), &journal.new);
    let Record::Valid(there, identity) = record else {
        return Ok(Refusal::Conflict);
    };
    if there != *journal || temporary == Artifact::Invalid {
        return Ok(Refusal::Conflict);
    }
    let Artifact::Valid(claim) = validate(directory, CLAIM, &journal.base) else {
        return Ok(Refusal::Conflict);
    };
    if directory.identity_of(CLAIM)? != claim
        || !is_unchanged(directory, journal, identity)
        || !directory.link(CLAIM, MARKDOWN)?
    {
        return Ok(Refusal::Conflict);
    }
    // When this fails, all of it stays, and the next reader does the rest.
    directory.sync()?;
    let is_clean = clean(directory, journal, Some((identity, temporary)))? && directory.remove(CLAIM, claim)?;
    Ok(if is_clean { refusal } else { Refusal::Conflict })
}

/// `restoreClaimAndRethrow`.
fn restore_after(directory: &Directory, journal: &Journal, failure: io::Error) -> io::Error {
    match restore(directory, journal, Refusal::Conflict) {
        Ok(_) => failure,
        Err(restore) => io::Error::other(NotRestored { failure, restore }),
    }
}
