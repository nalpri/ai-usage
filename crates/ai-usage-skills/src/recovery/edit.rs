//! An edit under the Markdown lock. At each step the journal and the names already suffice for either reader.

use std::io;
use std::os::unix::fs::FileExt as _;

use rustix::fs::Mode;
use serde_json::json;
use uuid::Uuid;

use super::{
    CLAIM, JOURNAL, Journal, MARKDOWN, Phase, Recovery, Rest, Seen, clean, is_unchanged, recover, rest, with_both,
};
use crate::digest::Digest;
use crate::directory::Directory;
use crate::files::{Contents, Identity};
use crate::library::Refusal;
use crate::markdown::MOST_BYTES;
use crate::write;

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

    fn record(&self, directory: &Directory, previous: Option<(Identity, &[u8])>) -> io::Result<Identity> {
        let line = self.line();
        match write::publish(
            directory,
            JOURNAL,
            &scratch(directory, &Digest::of(line.as_bytes()))?,
            line.as_bytes(),
            Mode::RUSR | Mode::WUSR,
            previous,
        )? {
            Some(identity) => Ok(identity),
            // Once the text has its name, retry a missing journal once without replacing anything.
            None if self.phase == Phase::Published && previous.is_some() && directory.entry(JOURNAL)?.is_none() => {
                self.record(directory, None)
            }
            None => Err(io::Error::other("skill markdown journal changed")),
        }
    }
}

impl Seen {
    fn advance(&mut self, directory: &Directory, phase: Phase) -> io::Result<()> {
        let before = self.journal.line();
        let mut next = self.journal.clone();
        next.phase = phase;
        self.identity = next.record(directory, Some((self.identity, before.as_bytes())))?;
        self.journal = next;
        directory.sync()
    }
}

pub(crate) fn edit(directory: &Directory, owner: Uuid, base: &Digest, text: &[u8]) -> io::Result<Option<Refusal>> {
    if recover(directory, &Directory::sync)? == Recovery::Blocked {
        return Ok(Some(Refusal::Conflict));
    }
    let old = match directory.read(MARKDOWN, MOST_BYTES) {
        Contents::Longer(_) => return Ok(Some(Refusal::TooLarge)),
        Contents::Whole { bytes, identity } => {
            if Digest::of(&bytes) != *base {
                return Ok(Some(Refusal::Conflict));
            }
            identity
        }
        Contents::Missing | Contents::Unreadable | Contents::NoFile => return Ok(Some(Refusal::NotFound)),
    };
    let journal = Journal {
        base: base.clone(),
        new: Digest::of(text),
        operation: owner.to_string(),
        phase: Phase::Prepared,
    };
    let mut seen = Seen {
        identity: journal.record(directory, None)?,
        journal,
        temporary: Rest::Missing,
    };
    directory.sync()?;
    let unchanged = || Ok(rest(directory, MARKDOWN, base) == Rest::Known(old) && is_unchanged(directory, &seen));
    match directory.publish_if(MARKDOWN, CLAIM, false, unchanged) {
        Ok(true) => {}
        Err(error) if !matches!(error.kind(), io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound) => {
            return Err(after_failure(directory, &mut seen, error));
        }
        Ok(false) | Err(_) => {
            return Ok(Some(
                if clean(directory, &seen)? && directory.entry(MARKDOWN)?.is_none() {
                    Refusal::NotFound
                } else {
                    Refusal::Conflict
                },
            ));
        }
    }

    let temporary = seen.journal.temporary();
    let mut publish = || {
        if rest(directory, CLAIM, base) != Rest::Known(old) {
            return Ok(None);
        }
        directory.sync()?;
        seen.advance(directory, Phase::Claimed)?;
        if rest(directory, CLAIM, base) != Rest::Known(old) {
            return Ok(None);
        }
        let mode = write::mode(directory, CLAIM, old)?;
        let scratch = scratch(directory, &seen.journal.new)?;
        let Some(new) = write::publish(directory, &temporary, &scratch, text, mode, None)? else {
            return Ok(None);
        };
        seen.temporary = Rest::Known(new);
        directory.sync()?;
        let unchanged = || {
            is_unchanged(directory, &seen)
                && rest(directory, CLAIM, base) == Rest::Known(old)
                && rest(directory, &temporary, &seen.journal.new) == Rest::Known(new)
        };
        Ok(directory.link_if(&temporary, MARKDOWN, unchanged)?.then_some(new))
    };
    let new = match publish() {
        Ok(Some(new)) => new,
        Ok(None) => {
            rollback(directory, &mut seen)?;
            return Ok(Some(Refusal::Conflict));
        }
        Err(error) => return Err(after_failure(directory, &mut seen, error)),
    };
    directory.sync()?;
    seen.advance(directory, Phase::Published)?;
    if with_both(directory, &seen, old, (text, new), &Directory::sync)? == Recovery::Blocked {
        return Err(io::Error::other(
            "skill markdown recovery artifacts changed before cleanup",
        ));
    }
    Ok(None)
}

/// A failed rename or link may have taken effect. Only the names on disk tell which text was published.
fn after_failure(directory: &Directory, seen: &mut Seen, error: io::Error) -> io::Error {
    match finish_own_edit(directory, seen) {
        Ok(()) => error,
        Err(restore) => io::Error::new(
            error.kind(),
            format!("{error}. Restoring SKILL.md also failed: {restore}"),
        ),
    }
}

/// A journal rename may have succeeded. A different operation may even have taken over the lock.
fn finish_own_edit(directory: &Directory, previous: &mut Seen) -> io::Result<()> {
    let record = directory.read(JOURNAL, super::MOST_JOURNAL_BYTES);
    let Some((journal, identity)) = super::journal_in(&record) else {
        // An unreadable journal may still be valid. The next reader will try again.
        if !matches!(record, Contents::Unreadable) && directory.entry(MARKDOWN)?.is_none() {
            rollback(directory, previous)?;
        }
        return Ok(());
    };
    if journal.operation != previous.journal.operation
        || journal.base != previous.journal.base
        || journal.new != previous.journal.new
    {
        return Ok(());
    }
    let mut seen = Seen::on_disk(directory, journal, identity);
    if super::recover_seen(directory, &seen, &Directory::sync)? == Recovery::Ready {
        return Ok(());
    }
    // A save or deletion just before a failed claim leaves only our prepared journal.
    if seen.journal.phase == Phase::Prepared && seen.temporary == Rest::Missing && directory.entry(CLAIM)?.is_none() {
        directory.remove_if(JOURNAL, || {
            Ok(is_unchanged(directory, &seen)
                && directory.entry(CLAIM)?.is_none()
                && directory.entry(&seen.journal.temporary())?.is_none())
        })?;
    } else if seen.temporary != Rest::Foreign && directory.entry(MARKDOWN)?.is_none() && is_unchanged(directory, &seen)
    {
        rollback(directory, &mut seen)?;
    }
    Ok(())
}

/// A writer holding the old file can change it even after the rename. Both readers need its actual digest
/// before they can finish a rollback. Correct just the fixed-width digest in our own journal in one write.
fn correct_base(directory: &Directory, seen: &mut Seen, base: Digest) -> io::Result<()> {
    let line = seen.journal.line();
    let offset = line
        .find(seen.journal.base.as_str())
        .ok_or(io::ErrorKind::InvalidData)?;
    let file = directory.writable(JOURNAL)?;
    crate::directory::before_change()?;
    let stat = rustix::fs::fstat(&file)?;
    if Identity::of(&stat) != seen.identity
        || stat.st_nlink != 1
        || !write::unchanged(directory, JOURNAL, seen.identity, line.as_bytes())
    {
        return Err(io::Error::other("skill markdown journal changed"));
    }
    let bytes = base.as_str().as_bytes();
    if file.write_at(bytes, offset as u64)? != bytes.len() {
        return Err(io::ErrorKind::WriteZero.into());
    }
    seen.journal.base = base;
    crate::directory::before_change()?;
    file.sync_all()
}

/// Only the live editor knows it moved the claim. A later reader must still refuse an unknown claim.
fn rollback(directory: &Directory, seen: &mut Seen) -> io::Result<()> {
    if directory.entry(MARKDOWN)?.is_some() {
        clean(directory, seen)?;
        return Ok(());
    }
    let Some(stat) = directory.entry(CLAIM)? else {
        return Ok(());
    };
    let claim = Identity::of(&stat);
    let mut correction = Ok(());
    if let Contents::Whole { bytes, .. } = directory.read(CLAIM, MOST_BYTES) {
        let digest = Digest::of(&bytes);
        if digest != seen.journal.base && is_unchanged(directory, seen) {
            correction = correct_base(directory, seen, digest);
        }
        if correction.is_ok()
            && is_unchanged(directory, seen)
            && super::restore(directory, seen, claim, &Directory::sync)? == Recovery::Ready
        {
            return Ok(());
        }
        if directory.entry(MARKDOWN)?.is_some() {
            clean(directory, seen)?;
            return correction;
        }
    }
    // A missing or invalid journal must not strand the only copy. A valid one may belong to another writer.
    let can_restore = || {
        let record = directory.read(JOURNAL, super::MOST_JOURNAL_BYTES);
        if matches!(record, Contents::Unreadable) {
            return Err(io::Error::other("cannot read the skill markdown journal"));
        }
        Ok(super::journal_in(&record).is_none_or(|(journal, id)| journal == seen.journal && id == seen.identity))
    };
    if !directory.publish_if(CLAIM, MARKDOWN, false, || {
        Ok(can_restore()? && directory.entry(CLAIM)?.is_some_and(|stat| Identity::of(&stat) == claim))
    })? {
        return correction;
    }
    directory.sync()?;
    // Only the live writer still knows the temporary file's identity if the journal is gone.
    if !clean(directory, seen)?
        && let Rest::Known(id) = seen.temporary
    {
        let temporary = seen.journal.temporary();
        directory.remove_if(&temporary, || {
            Ok(can_restore()? && rest(directory, &temporary, &seen.journal.new) == Rest::Known(id))
        })?;
    }
    correction
}

/// Without hard links the rename removes the claim. Only a prepared journal accepts that state with the old text.
pub(super) fn restore_by_rename(
    directory: &Directory,
    seen: &Seen,
    claim: Identity,
    sync: super::Sync<'_>,
) -> io::Result<Recovery> {
    let mut prepared = Seen {
        journal: seen.journal.clone(),
        identity: seen.identity,
        temporary: Rest::Missing,
    };
    if let Rest::Known(id) = seen.temporary {
        let temporary = seen.journal.temporary();
        if !directory.remove_if(&temporary, || {
            Ok(is_unchanged(directory, seen)
                && rest(directory, CLAIM, &seen.journal.base) == Rest::Known(claim)
                && rest(directory, &temporary, &seen.journal.new) == Rest::Known(id))
        })? {
            return Ok(Recovery::Blocked);
        }
    }
    if seen.journal.phase != Phase::Prepared {
        let Contents::Whole { bytes, .. } = directory.read(JOURNAL, super::MOST_JOURNAL_BYTES) else {
            return Ok(Recovery::Blocked);
        };
        if !is_unchanged(directory, seen) {
            return Ok(Recovery::Blocked);
        }
        prepared.journal.phase = Phase::Prepared;
        prepared.identity = prepared.journal.record(directory, Some((seen.identity, &bytes)))?;
        sync(directory)?;
    }
    let unchanged = || {
        Ok(is_unchanged(directory, &prepared) && rest(directory, CLAIM, &prepared.journal.base) == Rest::Known(claim))
    };
    if !directory.publish_if(CLAIM, MARKDOWN, false, unchanged)? {
        return Ok(Recovery::Blocked);
    }
    sync(directory)?;
    Ok(Recovery::ready_if(clean(directory, &prepared)?))
}

/// TypeScript may already have removed both the stale lock and the journal. Bind a scratch name to
/// this directory and the complete text. Neither a copied tree nor an edited file is ours to clean.
fn prefix(directory: &Directory) -> io::Result<String> {
    let Identity { device, inode } = directory.identity()?;
    Ok(format!(".SKILL.md.ai-usage.{device}.{inode}."))
}

fn scratch(directory: &Directory, digest: &Digest) -> io::Result<String> {
    Ok(format!(
        "{}{}.{}.pending",
        prefix(directory)?,
        Uuid::new_v4(),
        digest.as_str()
    ))
}

/// A directory may allow access by name only. The journal and the claim are still reachable.
pub(super) fn pending_files(directory: &Directory) -> io::Result<Vec<(String, Digest)>> {
    let prefix = prefix(directory)?;
    let mut files = Vec::new();
    for entry in directory.entries()?.take(crate::source::MOST_FILES) {
        #[cfg(test)]
        let entry = crate::directory::moment::at_call("list entry", &directory.path).and(entry);
        let entry = entry?;
        if let Ok(name) = entry.file_name().to_str()
            && let Some(suffix) = name
                .strip_prefix(&prefix)
                .and_then(|name| name.strip_suffix(".pending"))
            && let Some((owner, digest)) = suffix.split_once('.')
            && Uuid::parse_str(owner).is_ok_and(|id| id.to_string() == owner)
            && let Some(digest) = Digest::parse(digest)
        {
            files.push((name.to_owned(), digest));
        }
    }
    Ok(files)
}

pub(super) fn discard_leftovers(directory: &Directory) -> io::Result<()> {
    for (name, digest) in pending_files(directory)? {
        if let Contents::Whole { identity, bytes } = directory.read(&name, MOST_BYTES)
            && (bytes.is_empty() || Digest::of(&bytes) == digest)
        {
            directory.remove_if(&name, || Ok(write::unchanged(directory, &name, identity, &bytes)))?;
        }
    }
    Ok(())
}

fn pending(operation: &str) -> String {
    format!(".SKILL.md.ai-usage.{operation}.pending")
}

/// Older scratch names can only be recognized while the abandoned lock still identifies them.
/// A short write cannot be told from somebody else's edit and stays for inspection.
pub(crate) fn discard_pending(directory: &Directory, owner: Uuid) -> io::Result<()> {
    let operation = owner.to_string();
    let name = pending(&operation);
    let Contents::Whole { identity, bytes } = directory.read(&name, MOST_BYTES) else {
        return Ok(());
    };
    let is_record = std::str::from_utf8(&bytes)
        .ok()
        .and_then(Journal::parse)
        .is_some_and(|journal| journal.operation == operation && journal.line().as_bytes() == bytes);
    let is_text = || {
        super::journal_in(&directory.read(JOURNAL, super::MOST_JOURNAL_BYTES)).is_some_and(|(journal, _)| {
            journal.operation == operation && journal.phase == Phase::Claimed && journal.new == Digest::of(&bytes)
        })
    };
    if bytes.is_empty() || is_record || is_text() {
        directory.remove_if(&name, || Ok(write::unchanged(directory, &name, identity, &bytes)))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Write as _;
    use std::os::unix::fs::MetadataExt as _;
    use std::path::{Path, PathBuf};

    use ai_usage_platform::clock::Clock;

    use super::*;
    use crate::directory::moment;
    use crate::library::SkillsError;
    use crate::lock;
    use crate::recovery::LOCK;
    use rustix::io::Errno;

    const OLD: &[u8] = b"before";
    const NEW: &[u8] = b"after";
    const THEIRS: &[u8] = b"somebody else's text";

    struct Place {
        _home: tempfile::TempDir,
        path: PathBuf,
        directory: Directory,
    }

    impl Place {
        fn new() -> Self {
            let home = tempfile::tempdir().unwrap();
            let path = home.path().canonicalize().unwrap();
            fs::write(path.join(MARKDOWN), OLD).unwrap();
            let directory = Directory::at(path.to_str().unwrap()).unwrap();
            Self {
                _home: home,
                path,
                directory,
            }
        }

        fn save(&self) -> Result<Option<Refusal>, SkillsError> {
            let clock = Clock::from_environment().unwrap();
            lock::alone_to_look(&self.directory, LOCK, &clock, |held| {
                held.sync()?;
                Ok(edit(&self.directory, held.owner, &Digest::of(OLD), NEW)?)
            })
        }

        fn intervene_after(
            &self,
            destination: &'static str,
            change: impl FnOnce(&Path, &str) + 'static,
        ) -> Result<Option<Refusal>, SkillsError> {
            let path = self.path.clone();
            let mut change = Some(change);
            moment::intercept(
                move |call, name| {
                    if matches!(call, "renamed" | "linked")
                        && name.ends_with(destination)
                        && let Some(change) = change.take()
                    {
                        change(&path, name);
                    }
                    Ok(())
                },
                || self.save(),
            )
        }

        fn failed_save(&self, hook: impl FnMut(&str, &str) -> Result<(), Errno> + 'static) {
            let Err(SkillsError::Io(error)) = moment::intercept(hook, || self.save()) else {
                panic!("expected the original I/O error");
            };
            assert_eq!(error.raw_os_error(), Some(Errno::IO.raw_os_error()), "{error}");
        }

        fn only_text(&self, expected: &[u8]) {
            assert_eq!(fs::read(self.path.join(MARKDOWN)).unwrap(), expected);
            assert_eq!(fs::read_dir(&self.path).unwrap().count(), 1);
            assert_eq!(self.read_again(), expected);
            assert_eq!(fs::read_dir(&self.path).unwrap().count(), 1);
        }

        fn read_again(&self) -> Vec<u8> {
            // Even a writer killed before signing its lock can now be replaced.
            let now = Clock::from_environment().unwrap().now();
            let clock = Clock::frozen(now + jiff::SignedDuration::from_secs(60));
            lock::alone(&self.directory, LOCK, &clock, || {
                assert_eq!(recover(&self.directory, &Directory::sync)?, Recovery::Ready);
                Ok::<_, SkillsError>(fs::read(self.path.join(MARKDOWN))?)
            })
            .unwrap()
        }
    }

    fn changes_in_a_save() -> usize {
        let changes = std::rc::Rc::new(std::cell::Cell::new(0));
        let count = changes.clone();
        let place = Place::new();
        let saved = moment::before_each(
            move |before| {
                count.set(before + 1);
                Ok(())
            },
            || place.save(),
        );
        assert_eq!(saved.unwrap(), None);
        changes.get()
    }

    #[test]
    fn the_next_reader_finishes_an_edit_killed_after_any_change() {
        for changes in 0..=changes_in_a_save() {
            let place = Place::new();
            let result = moment::killed_after(changes, || place.save());
            let text = place.read_again();
            assert!(text == OLD || text == NEW, "after {changes}");
            let left: Vec<_> = fs::read_dir(&place.path)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            assert_eq!(left, [MARKDOWN], "after {changes}");
            if matches!(result, Ok(None)) {
                assert_eq!(text, NEW);
            }
        }
    }

    #[test]
    fn failure_while_listing_does_not_prevent_restoring_the_claim() {
        for error in [Errno::MFILE, Errno::IO] {
            let place = Place::new();
            let mut failed = false;
            place.failed_save(move |call, name| {
                if call == "renamed" && name == CLAIM {
                    failed = true;
                    return Err(Errno::IO);
                }
                if failed && call == "list" {
                    return Err(error);
                }
                Ok(())
            });
            place.only_text(OLD);
        }
    }

    #[test]
    fn failure_while_claiming_after_an_external_save_or_deletion_leaves_no_journal() {
        for delete in [false, true] {
            let place = Place::new();
            let file = place.path.join(MARKDOWN);
            place.failed_save(move |call, name| {
                if call == "rename" && name == MARKDOWN {
                    if delete {
                        fs::remove_file(&file).unwrap();
                    } else {
                        fs::write(&file, THEIRS).unwrap();
                    }
                    return Err(Errno::IO);
                }
                Ok(())
            });
            if delete {
                assert_eq!(fs::read_dir(&place.path).unwrap().count(), 0);
                assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Ready);
            } else {
                place.only_text(THEIRS);
            }
        }
    }

    fn failure_with_changed_claim(destination: &'static str) {
        let place = Place::new();
        let mut open = fs::File::options().write(true).open(place.path.join(MARKDOWN)).unwrap();
        let path = place.path.clone();
        place.failed_save(move |call, name| {
            if call == "renamed" && name.ends_with(destination) && path.join(CLAIM).exists() {
                open.set_len(0).unwrap();
                open.write_all(THEIRS).unwrap();
                return Err(Errno::IO);
            }
            Ok(())
        });
        place.only_text(THEIRS);
    }

    #[test]
    fn failure_while_advancing_the_journal_and_an_open_writer_changes_the_claim() {
        failure_with_changed_claim(JOURNAL);
    }

    #[test]
    fn failure_while_reading_the_journal_leaves_the_claim_for_the_next_reader() {
        let place = Place::new();
        let mut failed = false;
        place.failed_save(move |call, name| {
            if call == "renamed" && name.ends_with(".tmp") {
                failed = true;
                return Err(Errno::IO);
            }
            if failed && call == "read" && name == JOURNAL {
                return Err(Errno::IO);
            }
            Ok(())
        });
        assert!(!place.path.join(MARKDOWN).exists());
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
        assert_eq!(place.read_again(), OLD);
        assert_eq!(fs::read_dir(place.path).unwrap().count(), 1);
    }

    #[test]
    fn failure_while_publishing_the_temporary_and_an_open_writer_changes_the_claim() {
        failure_with_changed_claim(".tmp");
    }

    #[test]
    fn deleting_the_journal_after_the_claim_returns_the_old_text() {
        let place = Place::new();
        let result = place.intervene_after(CLAIM, |path, _| fs::remove_file(path.join(JOURNAL)).unwrap());
        place.only_text(OLD);
        assert_eq!(result.unwrap_err().to_string(), "skill markdown journal changed");
    }

    #[test]
    fn deleting_the_journal_after_the_temporary_leaves_only_the_old_text() {
        let place = Place::new();
        let result = place.intervene_after(".tmp", |path, _| fs::remove_file(path.join(JOURNAL)).unwrap());
        place.only_text(OLD);
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
    }

    #[test]
    fn deleting_the_journal_after_publication_leaves_only_the_new_text() {
        let place = Place::new();
        let result = place.intervene_after(MARKDOWN, |path, _| fs::remove_file(path.join(JOURNAL)).unwrap());
        place.only_text(NEW);
        assert_eq!(result.unwrap(), None);
    }

    #[test]
    fn without_a_journal_the_temporary_must_still_be_our_file() {
        let place = Place::new();
        let result = place.intervene_after(".tmp", |path, name| {
            fs::remove_file(path.join(JOURNAL)).unwrap();
            fs::write(path.join("other"), NEW).unwrap();
            fs::rename(path.join("other"), path.join(name)).unwrap();
        });
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), OLD);
        assert!(contains(&place.path, NEW));
        assert_eq!(place.read_again(), OLD);
        assert!(contains(&place.path, NEW));
    }

    #[test]
    fn a_directory_in_place_of_the_journal_keeps_its_contents() {
        for destination in [CLAIM, ".tmp"] {
            let place = Place::new();
            let result = place.intervene_after(destination, |path, _| {
                let journal = path.join(JOURNAL);
                fs::remove_file(&journal).unwrap();
                fs::create_dir(&journal).unwrap();
                fs::write(journal.join("keep"), THEIRS).unwrap();
            });
            assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), OLD);
            let journal = place.path.join(JOURNAL);
            assert_eq!(fs::read(journal.join("keep")).unwrap(), THEIRS);
            assert_eq!(fs::read_dir(&place.path).unwrap().count(), 2);
            assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Blocked);
            fs::remove_file(journal.join("keep")).unwrap();
            fs::remove_dir(journal).unwrap();
            place.only_text(OLD);
            if destination == CLAIM {
                assert_eq!(result.unwrap_err().to_string(), "skill markdown journal changed");
            } else {
                assert_eq!(result.unwrap(), Some(Refusal::Conflict));
            }
        }
    }

    #[test]
    fn a_missing_claim_before_publication_is_a_conflict() {
        let place = Place::new();
        let result = place.intervene_after(".tmp", |path, _| fs::remove_file(path.join(CLAIM)).unwrap());
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        assert!(!place.path.join(MARKDOWN).exists());
        let journal = Journal::parse(&fs::read_to_string(place.path.join(JOURNAL)).unwrap()).unwrap();
        assert_eq!(journal.phase, Phase::Claimed);
        assert_eq!(fs::read(place.path.join(journal.temporary())).unwrap(), NEW);
    }

    fn another_journal() -> Journal {
        Journal {
            base: Digest::of(OLD),
            new: Digest::of(NEW),
            operation: Uuid::new_v4().to_string(),
            phase: Phase::Claimed,
        }
    }

    #[test]
    fn another_journal_before_publication_is_a_conflict() {
        let place = Place::new();
        let other = another_journal();
        let line = other.line();
        let result = place.intervene_after(".tmp", move |path, _| {
            fs::write(path.join("other"), &line).unwrap();
            fs::rename(path.join("other"), path.join(JOURNAL)).unwrap();
        });
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        assert!(!place.path.join(MARKDOWN).exists());
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
        assert_eq!(fs::read_to_string(place.path.join(JOURNAL)).unwrap(), other.line());
    }

    #[test]
    fn failure_while_another_writer_holds_the_lock_leaves_its_journal_alone() {
        let place = Place::new();
        let other = another_journal();
        let path = place.path.clone();
        let line = other.line();
        let temporary = other.temporary();
        place.failed_save(move |call, name| {
            if call == "renamed" && name == CLAIM {
                fs::write(path.join("other"), &line).unwrap();
                fs::rename(path.join("other"), path.join(JOURNAL)).unwrap();
                fs::write(path.join(&temporary), NEW).unwrap();
                return Err(Errno::IO);
            }
            Ok(())
        });
        assert!(!place.path.join(MARKDOWN).exists());
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
        assert_eq!(fs::read_to_string(place.path.join(JOURNAL)).unwrap(), other.line());
        assert_eq!(fs::read(place.path.join(other.temporary())).unwrap(), NEW);
        assert_eq!(place.read_again(), OLD);
    }

    #[test]
    fn failure_while_the_journal_changes_again_before_the_last_rename() {
        let place = Place::new();
        let other = another_journal();
        let journal = place.path.join(JOURNAL);
        let replace = move |call: &str, name: &str| {
            if call == "renamed" && name == CLAIM {
                fs::write(&journal, THEIRS).unwrap();
                return Err(Errno::IO);
            }
            Ok(())
        };
        let journal = place.path.join(JOURNAL);
        let record = other.line();
        let take_over = move |_| {
            if fs::read(&journal).is_ok_and(|bytes| bytes == THEIRS) {
                fs::write(&journal, &record)?;
            }
            Ok(())
        };
        let result = moment::intercept(replace, || moment::before_each(take_over, || place.save()));
        assert!(
            result
                .unwrap_err()
                .to_string()
                .contains(&io::Error::from(Errno::IO).to_string())
        );
        assert_eq!(fs::read_to_string(place.path.join(JOURNAL)).unwrap(), other.line());
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
        assert!(!place.path.join(MARKDOWN).exists());
        assert_eq!(place.read_again(), OLD);
    }

    #[test]
    fn a_completed_call_can_still_report_an_io_error() {
        for (call, destination, expected) in [
            ("linked", MARKDOWN, NEW),
            ("renamed", CLAIM, OLD),
            ("renamed", JOURNAL, OLD),
            ("renamed", ".tmp", OLD),
        ] {
            let place = Place::new();
            let mut first_record = true;
            let fail = move |operation: &str, name: &str| {
                if call == operation && name.ends_with(destination) {
                    if name == JOURNAL && first_record {
                        first_record = false;
                    } else {
                        return Err(Errno::IO);
                    }
                }
                Ok(())
            };
            place.failed_save(fail);
            place.only_text(expected);
        }
    }

    #[test]
    fn an_oversized_claim_or_a_replaced_journal_does_not_strand_the_text() {
        for replace_journal in [false, true] {
            let place = Place::new();
            let path = place.path.clone();
            let mut changed = false;
            let intervene = move |_| {
                if !changed && path.join(CLAIM).exists() {
                    changed = true;
                    if replace_journal {
                        fs::write(path.join("other"), THEIRS)?;
                        fs::rename(path.join("other"), path.join(JOURNAL))?;
                    } else {
                        fs::write(path.join(CLAIM), vec![b'x'; MOST_BYTES + 1])?;
                    }
                }
                Ok(())
            };
            let result = moment::before_each(intervene, || place.save());
            let text = fs::read(place.path.join(MARKDOWN)).unwrap();
            assert!(!place.path.join(CLAIM).exists());
            if replace_journal {
                assert_eq!(result.unwrap_err().to_string(), "skill markdown journal changed");
                assert_eq!(text, OLD);
                assert_eq!(fs::read(place.path.join(JOURNAL)).unwrap(), THEIRS);
            } else {
                assert_eq!(result.unwrap(), Some(Refusal::Conflict));
                assert_eq!(text, vec![b'x'; MOST_BYTES + 1]);
                assert_eq!(fs::read_dir(place.path).unwrap().count(), 1);
            }
        }
    }

    #[test]
    fn a_single_failed_change_leaves_a_complete_text() {
        let count = changes_in_a_save();
        for changes in 0..count {
            let place = Place::new();
            let result = moment::refused_after(changes, || place.save());
            let text = fs::read(place.path.join(MARKDOWN)).unwrap();
            assert!(text == OLD || text == NEW, "at {changes}");
            if changes + 1 == count {
                // A failed lock removal leaves a stale lock after success.
                assert_eq!(result.unwrap(), None);
                assert_eq!(text, NEW);
                assert!(place.path.join(LOCK).exists());
            } else {
                let error = result.unwrap_err();
                assert!(error.to_string().contains("the disk is full"), "at {changes}: {error}");
                assert!(!place.path.join(LOCK).exists());
            }
            if text == OLD {
                assert!(!place.path.join(CLAIM).exists());
            } else if place.path.join(CLAIM).exists() {
                assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
            }
            let mut expected = vec![MARKDOWN.to_owned()];
            if place.path.join(LOCK).exists() {
                expected.push(LOCK.to_owned());
            }
            if place.path.join(CLAIM).exists() {
                expected.push(CLAIM.to_owned());
            }
            if place.path.join(JOURNAL).exists() {
                expected.push(JOURNAL.to_owned());
                let journal = Journal::parse(&fs::read_to_string(place.path.join(JOURNAL)).unwrap()).unwrap();
                assert_eq!(journal.base, Digest::of(OLD));
                assert_eq!(journal.new, Digest::of(NEW));
                if text == OLD {
                    assert_eq!(journal.phase, Phase::Prepared);
                }
                if place.path.join(journal.temporary()).exists() {
                    assert_eq!(text, NEW);
                    assert_eq!(fs::read(place.path.join(journal.temporary())).unwrap(), NEW);
                    expected.push(journal.temporary());
                }
            }
            assert_eq!(
                fs::read_dir(&place.path).unwrap().count(),
                expected.len(),
                "at {changes}: {expected:?}"
            );
            assert_eq!(place.read_again(), text);
            assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1);
        }
    }

    fn contains(path: &Path, text: &[u8]) -> bool {
        fs::read_dir(path)
            .unwrap()
            .any(|entry| fs::read(entry.unwrap().path()).unwrap() == text)
    }

    #[test]
    fn a_save_into_an_open_file_or_over_its_name_survives_every_change() {
        for replace in [false, true] {
            for changes in 0.. {
                let place = Place::new();
                let file = place.path.join(MARKDOWN);
                let mut open = fs::File::options().write(true).open(&file).unwrap();
                let had_name = std::rc::Rc::new(std::cell::Cell::new(false));
                let named = had_name.clone();
                let published = std::rc::Rc::new(std::cell::Cell::new(false));
                let already = published.clone();
                let save = move || {
                    already.set(fs::read(&file).as_deref().is_ok_and(|text| text == NEW));
                    if replace {
                        let other = file.with_extension("other");
                        fs::write(&other, THEIRS).unwrap();
                        fs::rename(other, file).unwrap();
                    } else if open.metadata().unwrap().nlink() > 0 {
                        named.set(true);
                        open.set_len(0).unwrap();
                        open.write_all(THEIRS).unwrap();
                    }
                };
                let (result, acted) = moment::meanwhile(changes, save, || place.save());
                if !acted {
                    break;
                }
                let markdown = fs::read(place.path.join(MARKDOWN)).unwrap();
                let claim = fs::read(place.path.join(CLAIM)).ok();
                if replace {
                    assert_eq!(markdown, THEIRS, "at {changes}");
                    assert!(claim.is_none() || claim.as_deref() == Some(OLD));
                } else if had_name.get() {
                    if markdown == NEW {
                        assert_eq!(claim.as_deref(), Some(THEIRS), "at {changes}");
                    } else {
                        assert_eq!(markdown, THEIRS, "at {changes}");
                        assert!(claim.is_none());
                    }
                } else {
                    assert_eq!(markdown, NEW);
                }
                if !published.get() {
                    assert_eq!(result.unwrap(), Some(Refusal::Conflict), "at {changes}");
                } else if claim.is_some() {
                    assert_eq!(
                        result.unwrap_err().to_string(),
                        "skill markdown recovery artifacts changed before cleanup"
                    );
                } else {
                    assert_eq!(result.unwrap(), None, "at {changes}");
                }
            }
        }
    }
    #[test]
    fn a_replacement_at_any_of_the_edit_names_survives() {
        for suffix in [".pending", ".tmp", ".claim", ".journal.json"] {
            let mut replaced = 0;
            for changes in 0.. {
                let place = Place::new();
                let path = place.path.clone();
                let saved = std::rc::Rc::new(std::cell::Cell::new(false));
                let did_save = saved.clone();
                let replace = move || {
                    let entries = fs::read_dir(&path).unwrap().map(|entry| entry.unwrap().path());
                    for file in entries {
                        if file.to_str().unwrap().ends_with(suffix) {
                            let other = path.join("other");
                            fs::write(&other, THEIRS).unwrap();
                            fs::rename(other, file).unwrap();
                            did_save.set(true);
                        }
                    }
                };
                let (_, acted) = moment::meanwhile(changes, replace, || place.save());
                if !acted {
                    break;
                }
                if saved.get() {
                    replaced += 1;
                    assert!(contains(&place.path, THEIRS), "{suffix} at {changes}");
                }
            }
            assert!(replaced > 0);
        }
    }

    #[test]
    fn neither_opening_nor_reading_the_scratch_listing_is_required() {
        let place = Place::new();
        let file = place.path.join(scratch(&place.directory, &Digest::of(OLD)).unwrap());
        fs::write(&file, OLD).unwrap();
        for operation in ["list", "list entry"] {
            for error in [Errno::ACCESS, Errno::IO, Errno::MFILE] {
                let fail = move |call: &str, _: &str| if call == operation { Err(error) } else { Ok(()) };
                moment::intercept(fail, || {
                    assert!(!crate::recovery::is_needed(&place.directory).unwrap());
                    assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Ready);
                    assert_eq!(fs::read(&file).unwrap(), OLD);
                });
            }
        }
        assert_eq!(
            moment::refused_after(0, || recover(&place.directory, &Directory::sync)).unwrap(),
            Recovery::Ready
        );
        assert!(file.exists());
        assert_eq!(place.read_again(), OLD);
        assert!(!file.exists());
    }

    #[test]
    fn scratch_cleanup_stops_at_the_scan_limit() {
        let place = Place::new();
        let count = crate::source::MOST_FILES + 5;
        for _ in 0..count {
            let name = scratch(&place.directory, &Digest::of(OLD)).unwrap();
            fs::write(place.path.join(name), OLD).unwrap();
        }
        let found = pending_files(&place.directory).unwrap();
        assert!(!found.is_empty() && found.len() <= crate::source::MOST_FILES);
        assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Ready);
        assert_eq!(fs::read_dir(place.path).unwrap().count(), count + 1 - found.len());
    }

    #[test]
    fn an_abandoned_lock_only_identifies_its_own_complete_scratch_file() {
        let place = Place::new();
        let owner = Uuid::new_v4();
        let journal = Journal {
            phase: Phase::Claimed,
            operation: owner.to_string(),
            base: Digest::of(OLD),
            new: Digest::of(NEW),
        };
        let file = place.path.join(pending(&journal.operation));
        fs::write(place.path.join(JOURNAL), journal.line()).unwrap();
        for bytes in [b"".as_slice(), NEW, journal.line().as_bytes()] {
            fs::write(&file, bytes).unwrap();
            discard_pending(&place.directory, Uuid::new_v4()).unwrap();
            assert_eq!(fs::read(&file).unwrap(), bytes);
            discard_pending(&place.directory, owner).unwrap();
            assert!(!file.exists());
        }
        for bytes in [THEIRS, b"aft"] {
            fs::write(&file, bytes).unwrap();
            discard_pending(&place.directory, owner).unwrap();
            assert_eq!(fs::read(&file).unwrap(), bytes);
        }
    }

    #[test]
    fn legacy_scratch_cleanup_checks_the_phase_owner_and_last_contents() {
        let place = Place::new();
        let owner = Uuid::new_v4();
        let file = place.path.join(pending(&owner.to_string()));
        fs::write(&file, NEW).unwrap();
        for (phase, id) in [
            (Phase::Prepared, owner),
            (Phase::Claimed, Uuid::new_v4()),
            (Phase::Claimed, owner),
        ] {
            let journal = Journal {
                phase,
                operation: id.to_string(),
                base: Digest::of(OLD),
                new: Digest::of(NEW),
            };
            fs::write(place.path.join(JOURNAL), journal.line()).unwrap();
            let path = file.clone();
            let (result, acted) = moment::meanwhile(
                0,
                move || fs::write(path, THEIRS).unwrap(),
                || discard_pending(&place.directory, owner),
            );
            result.unwrap();
            assert_eq!(acted, phase == Phase::Claimed && id == owner);
            assert_eq!(fs::read(&file).unwrap(), if acted { THEIRS } else { NEW });
        }
    }

    #[test]
    fn a_copied_or_changed_scratch_file_belongs_to_somebody_else() {
        let place = Place::new();
        let other = Place::new();
        let changed = scratch(&place.directory, &Digest::of(OLD)).unwrap();
        let copied = scratch(&other.directory, &Digest::of(THEIRS)).unwrap();
        for name in [&changed, &copied] {
            fs::write(place.path.join(name), THEIRS).unwrap();
        }
        assert_eq!(place.read_again(), OLD);
        for name in [changed, copied] {
            assert_eq!(fs::read(place.path.join(name)).unwrap(), THEIRS);
        }
    }

    #[test]
    fn a_replacement_between_the_last_check_and_the_rename_gets_its_name_back() {
        for delete in [false, true] {
            let place = Place::new();
            let file = place.path.join(MARKDOWN);
            let swap = move |call: &str, name: &str| {
                if call == "rename" && name == MARKDOWN {
                    if delete {
                        fs::remove_file(&file).unwrap();
                    } else {
                        let other = file.with_extension("other");
                        fs::write(&other, THEIRS).unwrap();
                        fs::rename(other, &file).unwrap();
                    }
                }
                Ok(())
            };
            let answer = moment::intercept(swap, || place.save()).unwrap();
            if delete {
                assert_eq!(answer, Some(Refusal::NotFound));
                assert_eq!(fs::read_dir(&place.path).unwrap().count(), 0);
            } else {
                assert_eq!(answer, Some(Refusal::Conflict));
                assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), THEIRS);
                assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1);
            }
        }
    }

    #[test]
    fn deletion_before_the_last_check_is_not_found() {
        let place = Place::new();
        let path = place.path.clone();
        let delete = move |_| {
            if path.join(JOURNAL).exists() && path.join(MARKDOWN).exists() {
                fs::remove_file(path.join(MARKDOWN))?;
            }
            Ok(())
        };
        assert_eq!(
            moment::before_each(delete, || place.save()).unwrap(),
            Some(Refusal::NotFound)
        );
        assert_eq!(fs::read_dir(&place.path).unwrap().count(), 0);
    }

    #[test]
    fn denied_hard_links_fail_publication_but_allow_rollback_and_recovery() {
        for error in [Errno::PERM, Errno::NOTSUP] {
            let refuse = move |call: &str, _: &str| if call == "link" { Err(error) } else { Ok(()) };
            let place = Place::new();
            let result = moment::intercept(refuse, || place.save());
            let Err(SkillsError::Io(failure)) = result else {
                panic!("{result:?}")
            };
            assert_eq!(failure.raw_os_error(), Some(error.raw_os_error()));
            assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), OLD);
            assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1);
            for phase in [Phase::Prepared, Phase::Claimed] {
                let journal = Journal {
                    phase,
                    operation: Uuid::new_v4().to_string(),
                    base: Digest::of(OLD),
                    new: Digest::of(NEW),
                };
                fs::write(place.path.join(JOURNAL), journal.line()).unwrap();
                fs::rename(place.path.join(MARKDOWN), place.path.join(CLAIM)).unwrap();
                if phase == Phase::Claimed {
                    fs::write(place.path.join(journal.temporary()), NEW).unwrap();
                }
                assert_eq!(moment::intercept(refuse, || place.read_again()), OLD);
                assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1);
            }
        }
    }

    #[test]
    fn a_second_failure_does_not_hide_the_first() {
        let place = Place::new();
        let fail = |call: &str, name: &str| match (call, name) {
            ("link", CLAIM) => Err(Errno::IO),
            ("link", _) => Err(Errno::NOSPC),
            _ => Ok(()),
        };
        let failure = moment::intercept(fail, || place.save()).unwrap_err().to_string();
        for error in [Errno::NOSPC, Errno::IO] {
            assert!(failure.contains(&io::Error::from(error).to_string()), "{failure}");
        }
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
        assert_eq!(place.read_again(), OLD);
    }

    #[test]
    fn both_early_and_late_conflicts_survive_every_step_of_rollback() {
        for late in [false, true] {
            for cut in 0.. {
                let place = Place::new();
                let path = place.path.clone();
                let file = path.join(MARKDOWN);
                let mut open = fs::File::options().write(true).open(file).unwrap();
                let mut changed = false;
                let mut remaining = cut;
                let mut rolling_back = false;
                let interrupt = move |_| {
                    let has_temp = fs::read_dir(&path)?
                        .flatten()
                        .any(|entry| entry.path().extension().is_some_and(|ext| ext == "tmp"));
                    if !changed && path.join(CLAIM).exists() && late == has_temp {
                        open.set_len(0)?;
                        open.write_all(THEIRS)?;
                        changed = true;
                    }
                    rolling_back |= changed
                        && fs::read_to_string(path.join(JOURNAL))
                            .unwrap_or_default()
                            .contains(Digest::of(THEIRS).as_str());
                    if rolling_back {
                        if remaining == 0 {
                            return Err(io::Error::other("killed"));
                        }
                        remaining -= 1;
                    }
                    Ok(())
                };
                let result = moment::before_each(interrupt, || place.save());
                if !place.path.join(LOCK).exists() {
                    assert_eq!(result.unwrap(), Some(Refusal::Conflict));
                    assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), THEIRS);
                    assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1);
                    assert!(cut >= 5);
                    break;
                }
                assert_eq!(place.read_again(), THEIRS, "at {cut}");
                assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1);
            }
        }
    }

    #[test]
    fn a_name_taken_during_rollback_keeps_both_texts() {
        let place = Place::new();
        let path = place.path.clone();
        let mut changed = false;
        let intervene = move |_| {
            if path.join(CLAIM).exists() && !changed {
                fs::write(path.join(CLAIM), THEIRS)?;
                changed = true;
            }
            Ok(())
        };
        let path = place.path.clone();
        let occupy = move |call: &str, name: &str| {
            if call == "link" && name == CLAIM {
                fs::write(path.join(MARKDOWN), "another").unwrap();
            }
            Ok(())
        };
        let result = moment::intercept(occupy, || moment::before_each(intervene, || place.save()));
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), THEIRS);
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), b"another");
        assert_eq!(fs::read_dir(&place.path).unwrap().count(), 2);
    }
}
