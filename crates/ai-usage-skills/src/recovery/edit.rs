//! An edit under the Markdown lock, in the order in which the TypeScript application makes it. At each step the journal and
//! the names already suffice for either reader.
//!
//! Whatever somebody else does meanwhile, and whatever the disk refuses:
//!
//! - As long as nothing is named `SKILL.md`, neither the claim nor the temporary file goes, nor the journal that tells of
//!   them.
//! - A file is ours by the operation and by both digests. What is not ours stays.
//! - No step leads from what [`recover`] can take up again to what it cannot.

use std::io;

use rustix::fs::{FileType, Mode, Stat};
use serde_json::json;
use uuid::Uuid;

use super::{CLAIM, JOURNAL, Journal, MARKDOWN, Phase, Recovery, Rest, Seen, clean, is_unchanged, recover, rest};
use crate::digest::Digest;
use crate::directory::Directory;
use crate::files::{Contents, Identity, kind_of};
use crate::library::Refusal;
use crate::markdown::MOST_BYTES;
use crate::write;

/// How often the journal is tried when somebody else is at it at the same time.
const TRIES: usize = 3;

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

    /// The answer is none when something else is there by now, or when what this one replaces has changed.
    fn record(&self, directory: &Directory, previous: Option<(Identity, &[u8])>) -> io::Result<Option<Identity>> {
        let line = self.line();
        let scratch = scratch(directory, &Digest::of(line.as_bytes()))?;
        let mode = Mode::RUSR | Mode::WUSR;
        match write::publish(directory, JOURNAL, &scratch, line.as_bytes(), mode, previous) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(None),
            recorded => recorded,
        }
    }
}

/// The new text has its name, and yet the edit did not end as it should. The next reader puts the rest in order.
fn changed() -> io::Error {
    io::Error::other("skill markdown recovery artifacts changed before cleanup")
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
    let mut edit = Edit {
        directory,
        base,
        journal: Journal {
            base: base.clone(),
            new: Digest::of(text),
            operation: owner.to_string(),
            phase: Phase::Prepared,
        },
        new: None,
    };
    edit.record(Phase::Prepared)?;
    let is_as_before = || {
        // Without the journal no reader could give the claim its name back.
        edit.record(Phase::Prepared)?;
        Ok(rest(directory, MARKDOWN, base) == Rest::Known(old))
    };
    match directory.publish_if(MARKDOWN, CLAIM, false, is_as_before) {
        Ok(true) => {}
        Err(error) if !matches!(error.kind(), io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound) => {
            return Err(edit.after_failure(error));
        }
        Ok(false) | Err(_) => {
            let is_clean = edit.clean()?;
            return Ok(Some(if is_clean && directory.entry(MARKDOWN)?.is_none() {
                Refusal::NotFound
            } else {
                Refusal::Conflict
            }));
        }
    }
    match edit.publish(text) {
        Ok(true) => {}
        Ok(false) => return edit.give_back().map(|()| Some(Refusal::Conflict)),
        Err(error) => return Err(edit.after_failure(error)),
    }
    directory.sync()?;
    let recorded = edit.record(Phase::Published);
    let is_clean = edit.clean()?;
    if !is_clean {
        // Somebody may have deleted the document. A reader gives the name to the claim only, and that may be gone.
        edit.give_back()?;
    }
    recorded?;
    if is_clean { Ok(None) } else { Err(changed()) }
}

/// An edit that is under way.
struct Edit<'a> {
    directory: &'a Directory,
    /// The digest of the text that is replaced.
    base: &'a Digest,
    /// As it was last written, or was to be. Its base is what the claim holds.
    journal: Journal,
    /// The file with the new text, once there is one.
    new: Option<Identity>,
}

impl Edit<'_> {
    /// Whether this is the journal of this edit, in whatever file a tool has put it and with whatever phase. One that was
    /// cut off has to say the whole operation: anything shorter may be the beginning of another one.
    fn is_ours(&self, line: &[u8]) -> bool {
        let line = String::from_utf8_lossy(line);
        let whole = Journal::parse(&line);
        [self.base, &self.journal.base].into_iter().any(|base| {
            [Phase::Prepared, Phase::Claimed, Phase::Published]
                .into_iter()
                .any(|phase| {
                    let own = Journal {
                        base: base.clone(),
                        phase,
                        ..self.journal.clone()
                    };
                    let is_cut_off = line.contains(&own.operation) && own.line().starts_with(&*line);
                    is_cut_off || whole.as_ref() == Some(&own)
                })
        })
    }

    /// Has the journal say this phase, whatever became of its last line. TypeScript writes over what somebody else put
    /// there. Here that keeps another name.
    fn record(&mut self, phase: Phase) -> io::Result<()> {
        self.journal.phase = phase;
        let directory = self.directory;
        for _ in 0..TRIES {
            let there = directory.read(JOURNAL, MOST_BYTES);
            let previous = match &there {
                Contents::Missing => None,
                Contents::Whole { bytes, identity } => Some((*identity, bytes.as_slice())),
                Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => break,
            };
            if let Some((_, line)) = previous {
                if line == self.journal.line().as_bytes() {
                    return Ok(());
                }
                if !line.is_empty() && !self.is_ours(line) {
                    match directory.link_if(JOURNAL, &format!("{JOURNAL}.{}.kept", Uuid::new_v4()), || true) {
                        // It has just gone.
                        Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                        kept => kept?,
                    };
                }
            }
            if self.journal.record(directory, previous)?.is_some() {
                return directory.sync();
            }
        }
        Err(io::Error::other("the journal of a skill markdown cannot be written"))
    }

    /// Gives the new text the name. The answer is `false` when something else has it or is to get it back.
    fn publish(&mut self, text: &[u8]) -> io::Result<bool> {
        let (directory, base) = (self.directory, self.base);
        directory.sync()?;
        self.record(Phase::Claimed)?;
        let claim = directory.entry(CLAIM)?.filter(is_file);
        let mode = claim.map_or(Mode::RUSR | Mode::WUSR, |stat| {
            Mode::from_raw_mode(stat.st_mode) & Mode::from_bits_truncate(0o777)
        });
        let temporary = self.journal.temporary();
        let scratch = scratch(directory, &self.journal.new)?;
        self.new = write::publish(directory, &temporary, &scratch, text, mode, None)?;
        directory.sync()?;
        // What somebody wrote into the claim gets the name back. When the claim is gone, the new text is the last one.
        let is_free = || match directory.read(CLAIM, MOST_BYTES) {
            Contents::Whole { bytes, .. } => Digest::of(&bytes) == *base,
            Contents::Missing | Contents::NoFile => true,
            Contents::Longer(_) | Contents::Unreadable => false,
        };
        // A link replaces nothing. So the journal does not matter here, and a failed read is no reason to stop.
        let is_ours = || match directory.read(&temporary, MOST_BYTES) {
            Contents::Whole { bytes, .. } => Digest::of(&bytes) == self.journal.new,
            Contents::Unreadable => true,
            Contents::Missing | Contents::NoFile | Contents::Longer(_) => false,
        };
        directory.link_if(&temporary, MARKDOWN, || is_free() && is_ours())
    }

    /// A call that failed may have taken effect. Only the names on disk tell.
    fn after_failure(&mut self, error: io::Error) -> io::Error {
        match self.give_back() {
            Ok(()) => error,
            Err(second) => io::Error::new(
                error.kind(),
                format!("{error}. Restoring SKILL.md also failed: {second}"),
            ),
        }
    }

    /// Gives the claim its name back, whatever it holds by now. A link replaces nothing, so a look that fails is no reason
    /// to stop.
    fn give_back(&mut self) -> io::Result<()> {
        let directory = self.directory;
        let mut given = Ok(());
        let markdown = directory.entry(MARKDOWN);
        if !matches!(markdown, Ok(Some(_))) {
            if self.is_taken_over() {
                return Ok(());
            }
            if markdown.is_ok()
                && let Contents::Whole { bytes, .. } = directory.read(CLAIM, MOST_BYTES)
            {
                // For the next reader, if this process ends here. The link does without it.
                self.journal.base = Digest::of(&bytes);
                drop(self.record(self.journal.phase));
            }
            // When the claim is gone, the temporary file is all that is left.
            for name in [CLAIM, &self.journal.temporary()] {
                // A directory refuses a link as a volume without any does, so a look that fails is taken again.
                let stat = directory.entry(name).or_else(|_| directory.entry(name));
                if matches!(stat, Ok(stat) if !stat.as_ref().is_some_and(is_file)) {
                    continue;
                }
                match directory.link_if(name, MARKDOWN, || true) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                    // Without hard links it takes more steps, and the reader knows them.
                    Err(error) if super::is_refused(&error) => {
                        return match recover(directory, &Directory::sync)? {
                            Recovery::Ready => Ok(()),
                            Recovery::Blocked => Err(error),
                        };
                    }
                    linked => {
                        if linked? && name != CLAIM {
                            given = Err(changed());
                        }
                    }
                }
                break;
            }
        }
        directory.sync()?;
        self.clean()?;
        given
    }

    /// Whether another writer has taken over, whose journal tells what the claim holds. That one gives the name back, or
    /// the next reader does.
    fn is_taken_over(&self) -> bool {
        let record = self.directory.read(JOURNAL, super::MOST_JOURNAL_BYTES);
        super::journal_in(&record).is_some_and(|(journal, _)| {
            journal.operation != self.journal.operation
                && matches!(rest(self.directory, CLAIM, &journal.base), Rest::Known(_))
        })
    }

    /// Takes away what is left of this edit, once a text has the name. The answer is `false` when somebody else was at it.
    fn clean(&self) -> io::Result<bool> {
        let directory = self.directory;
        let temporary = self.journal.temporary();
        let file = |name: &str| Ok::<_, io::Error>(directory.entry(name)?.map(|stat| Identity::of(&stat)));
        let has = |name: &str, digest: &Digest| matches!(rest(directory, name, digest), Rest::Known(_));
        let named = file(MARKDOWN)?;
        let mut has_claim = true;
        if named.is_some() && (named == self.new || named == file(&temporary)?) {
            // The old text goes first: as long as the journal is there, it tells what the claim was.
            let is_old = || Ok(has(MARKDOWN, &self.journal.new) && has(CLAIM, self.base));
            has_claim = file(CLAIM)?.is_some();
            if has_claim && !directory.remove_if(CLAIM, is_old)? {
                return Ok(false);
            }
        } else if self.journal.phase == Phase::Published {
            return Ok(false);
        }
        let remove = |name: &str, is_ours: &dyn Fn() -> io::Result<bool>| {
            // Somebody may delete the document before it is claimed, or once this edit has taken the rest away. The journal is
            // all that is left then, and would only be in the way. In between, whoever took the rest may bring it back.
            let is_alone = || {
                let has_no_rest = self.journal.phase != Phase::Claimed;
                Ok::<_, io::Error>(
                    has_no_rest && name == JOURNAL && file(CLAIM)?.is_none() && file(&temporary)?.is_none(),
                )
            };
            let is_right = || Ok((file(MARKDOWN)?.is_some() || is_alone()?) && is_ours()?);
            Ok::<_, io::Error>(file(name)?.is_none() || directory.remove_if(name, is_right)?)
        };
        let is_own_journal = || {
            let record = directory.read(JOURNAL, MOST_BYTES);
            Ok(matches!(record, Contents::Whole { bytes, .. } if self.is_ours(&bytes)))
        };
        // What somebody put in the place of the temporary file stays, and with the journal it would block every reader. One
        // that cannot be read may be ours.
        let is_theirs = match directory.read(&temporary, MOST_BYTES) {
            Contents::Whole { bytes, .. } => Digest::of(&bytes) != self.journal.new,
            Contents::Longer(_) | Contents::NoFile => true,
            Contents::Missing | Contents::Unreadable => false,
        };
        Ok(
            (is_theirs || remove(&temporary, &|| Ok(has(&temporary, &self.journal.new)))?)
                && remove(JOURNAL, &is_own_journal)?
                // Once it has its name back, this is one too many.
                && remove(CLAIM, &|| Ok(file(CLAIM)? == file(MARKDOWN)?))?
                && has_claim
                && !is_theirs,
        )
    }
}

fn is_file(stat: &Stat) -> bool {
    kind_of(stat) == FileType::RegularFile
}

/// Without hard links the rename takes the claim away. Only a prepared journal accepts the old text without its claim, and
/// only without a temporary file.
pub(super) fn restore_by_rename(
    directory: &Directory,
    seen: &Seen,
    claim: Identity,
    sync: super::Sync<'_>,
) -> io::Result<Recovery> {
    let is_as_seen =
        |seen: &Seen| is_unchanged(directory, seen) && rest(directory, CLAIM, &seen.journal.base) == Rest::Known(claim);
    if let Rest::Known(new) = seen.temporary {
        // Nothing has the name yet, so the new text only makes way. It goes with the other scratch files in the end.
        let temporary = seen.journal.temporary();
        let aside = scratch(directory, &seen.journal.new)?;
        let is_right = || Ok(is_as_seen(seen) && rest(directory, &temporary, &seen.journal.new) == Rest::Known(new));
        if !directory.publish_if(&temporary, &aside, false, is_right)? {
            return Ok(Recovery::Blocked);
        }
    }
    let mut prepared = Seen {
        journal: Journal {
            phase: Phase::Prepared,
            ..seen.journal.clone()
        },
        identity: seen.identity,
        temporary: Rest::Missing,
    };
    if seen.journal.phase != Phase::Prepared {
        let Contents::Whole { bytes, .. } = directory.read(JOURNAL, super::MOST_JOURNAL_BYTES) else {
            return Ok(Recovery::Blocked);
        };
        if !is_unchanged(directory, seen) {
            return Ok(Recovery::Blocked);
        }
        let Some(identity) = prepared.journal.record(directory, Some((seen.identity, &bytes)))? else {
            return Ok(Recovery::Blocked);
        };
        prepared.identity = identity;
        sync(directory)?;
    }
    match directory.publish_if(CLAIM, MARKDOWN, false, || Ok(is_as_seen(&prepared))) {
        Ok(true) => {}
        // Somebody took the name or the claim at the last moment.
        Err(error) if !matches!(error.kind(), io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound) => {
            return Err(error);
        }
        Ok(false) | Err(_) => return Ok(Recovery::Blocked),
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

        /// What the files hold whose names end like this.
        fn texts(&self, end: &str) -> Vec<Vec<u8>> {
            let files = fs::read_dir(&self.path).unwrap().map(|entry| entry.unwrap().path());
            files
                .filter(|file| file.extension().is_some_and(|extension| extension == end))
                .map(|file| fs::read(file).unwrap())
                .collect()
        }

        /// The journals of others that made way.
        fn kept(&self) -> Vec<String> {
            let texts = self.texts("kept").into_iter();
            texts.map(|text| String::from_utf8(text).unwrap()).collect()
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
        // Somebody may also have deleted the journal before the file was claimed.
        for (changes, is_deleted) in (0..=changes_in_a_save()).flat_map(|changes| [(changes, false), (changes, true)]) {
            let place = Place::new();
            let delete = move |path: &Path, _: &str| {
                if is_deleted {
                    fs::remove_file(path.join(JOURNAL)).unwrap();
                }
            };
            let result = moment::killed_after(changes, || place.intervene_after(JOURNAL, delete));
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

    /// The files are, in this order, the journal, the journal once the file is claimed, the new text and the journal once
    /// this one is published.
    #[test]
    fn a_file_that_fails_right_after_its_creation_does_not_stay() {
        for (nth, text) in [(1, OLD), (2, OLD), (3, OLD), (4, NEW)] {
            let place = Place::new();
            let mut created = 0;
            place.failed_save(move |call, _| {
                created += usize::from(call == "fstat");
                if call == "fstat" && created == nth {
                    return Err(Errno::IO);
                }
                Ok(())
            });
            place.only_text(text);
        }
    }

    #[test]
    fn what_somebody_wrote_into_a_file_that_fails_right_after_its_creation_stays() {
        let place = Place::new();
        let path = place.path.clone();
        let mut is_first = true;
        place.failed_save(move |call, name| {
            if call == "fstat" && std::mem::take(&mut is_first) {
                fs::write(path.join(name), THEIRS).unwrap();
                return Err(Errno::IO);
            }
            Ok(())
        });
        assert_eq!(place.read_again(), OLD);
        assert_eq!(place.texts("pending"), [THEIRS]);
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
        let open = fs::File::options().write(true).open(place.path.join(MARKDOWN)).unwrap();
        let mut open = Some(open);
        let path = place.path.clone();
        place.failed_save(move |call, name| {
            if call == "renamed"
                && name.ends_with(destination)
                && path.join(CLAIM).exists()
                && let Some(mut open) = open.take()
            {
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
    fn a_journal_that_cannot_be_read_does_not_keep_the_old_text_from_its_name() {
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
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), OLD);
        // It may be somebody else's by then, so it stays, and with it what it tells of.
        assert!(place.path.join(JOURNAL).exists() && place.path.join(CLAIM).exists());
        assert_eq!(place.read_again(), OLD);
        place.only_text(OLD);
    }

    #[test]
    fn failure_while_publishing_the_temporary_and_an_open_writer_changes_the_claim() {
        failure_with_changed_claim(".tmp");
    }

    #[test]
    fn a_deleted_journal_is_written_again() {
        for destination in [CLAIM, ".tmp", MARKDOWN] {
            let place = Place::new();
            let result = place.intervene_after(destination, |path, _| fs::remove_file(path.join(JOURNAL)).unwrap());
            assert_eq!(result.unwrap(), None, "{destination}");
            place.only_text(NEW);
        }
    }

    #[test]
    fn a_copy_of_the_new_text_is_as_good_as_our_file() {
        for destination in [".tmp", MARKDOWN] {
            let place = Place::new();
            let result = place.intervene_after(destination, |path, _| {
                fs::remove_file(path.join(JOURNAL)).unwrap();
                replace(&temporary_in(path).unwrap(), NEW);
            });
            assert_eq!(result.unwrap(), None, "{destination}");
            place.only_text(NEW);
        }
    }

    #[test]
    fn a_directory_in_place_of_the_journal_keeps_its_contents() {
        for (destination, is_deleted, left) in [
            (CLAIM, false, OLD),
            (".tmp", false, NEW),
            (MARKDOWN, false, NEW),
            (MARKDOWN, true, OLD),
        ] {
            let place = Place::new();
            let result = place.intervene_after(destination, move |path, _| {
                let journal = path.join(JOURNAL);
                fs::remove_file(&journal).unwrap();
                fs::create_dir(&journal).unwrap();
                fs::write(journal.join("keep"), THEIRS).unwrap();
                if is_deleted {
                    fs::remove_file(path.join(MARKDOWN)).unwrap();
                }
            });
            let error = result.unwrap_err().to_string();
            assert!(error.contains("journal"), "{destination}: {error}");
            assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), left, "{destination}");
            let journal = place.path.join(JOURNAL);
            assert_eq!(fs::read(journal.join("keep")).unwrap(), THEIRS);
            assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Blocked);
            // Nothing else is in the way.
            fs::remove_file(journal.join("keep")).unwrap();
            fs::remove_dir(journal).unwrap();
            assert_eq!(place.read_again(), left, "{destination}");
            assert_eq!(fs::read_dir(&place.path).unwrap().count(), 1 + usize::from(is_deleted));
        }
    }

    #[test]
    fn a_claim_that_another_writer_made_keeps_the_journal_that_tells_of_it() {
        let place = Place::new();
        let result = place.intervene_after(JOURNAL, |path, _| {
            fs::rename(path.join(MARKDOWN), path.join(CLAIM)).unwrap();
        });
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        assert_eq!(place.read_again(), OLD);
        place.only_text(OLD);
    }

    #[test]
    fn what_a_tool_takes_away_and_brings_back_is_taken_up_again() {
        let place = Place::new();
        let elsewhere = tempfile::tempdir().unwrap();
        let away = elsewhere.path().to_owned();
        let result = place.intervene_after(".tmp", move |path, name| {
            for name in [CLAIM, name] {
                fs::rename(path.join(name), away.join(name)).unwrap();
            }
        });
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        for file in fs::read_dir(elsewhere.path()).unwrap() {
            let file = file.unwrap();
            fs::rename(file.path(), place.path.join(file.file_name())).unwrap();
        }
        assert_eq!(place.read_again(), OLD);
        place.only_text(OLD);
    }

    #[test]
    fn once_the_claim_is_gone_the_new_text_has_the_name() {
        for (destination, is_directory) in [(CLAIM, false), (".tmp", false), (CLAIM, true), (".tmp", true)] {
            let place = Place::new();
            let result = place.intervene_after(destination, move |path, _| {
                fs::remove_file(path.join(CLAIM)).unwrap();
                if is_directory {
                    fs::create_dir(path.join(CLAIM)).unwrap();
                }
            });
            assert_eq!(result.unwrap_err().to_string(), changed().to_string());
            assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), NEW, "{destination}");
            if is_directory {
                // Nothing else is in the way.
                assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Blocked);
                fs::remove_dir(place.path.join(CLAIM)).unwrap();
            }
            assert_eq!(place.read_again(), NEW, "{destination}");
            place.only_text(NEW);
        }
    }

    #[test]
    fn a_claim_that_goes_at_the_last_moment_leaves_the_new_text_too() {
        let place = Place::new();
        let path = place.path.clone();
        let intervene = move |call: &str, name: &str| {
            if call == "renamed" && name.ends_with(".tmp") {
                fs::write(path.join(CLAIM), THEIRS).unwrap();
            } else if call == "link" && name == CLAIM {
                fs::remove_file(path.join(CLAIM)).unwrap();
            }
            Ok(())
        };
        let result = moment::intercept(intervene, || place.save());
        assert_eq!(result.unwrap_err().to_string(), changed().to_string());
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), NEW);
        assert_eq!(place.read_again(), NEW);
        place.only_text(NEW);
    }

    #[test]
    fn a_look_that_fails_once_decides_nothing() {
        for (after, unread, expected) in [
            (("renamed", ".tmp"), CLAIM, THEIRS),
            (("renamed", ".tmp"), ".tmp", NEW),
            (("remove", CLAIM), ".tmp", NEW),
        ] {
            let place = Place::new();
            let path = place.path.clone();
            let mut is_next = false;
            let intervene = move |call: &str, name: &str| {
                if call == after.0 && name.ends_with(after.1) {
                    is_next = true;
                    if unread == CLAIM {
                        fs::write(path.join(CLAIM), THEIRS).unwrap();
                    }
                } else if is_next && call == "read" && name.ends_with(unread) {
                    is_next = false;
                    return Err(Errno::IO);
                }
                Ok(())
            };
            let result = moment::intercept(intervene, || place.save()).unwrap();
            assert_eq!(result, (unread == CLAIM).then_some(Refusal::Conflict));
            place.only_text(expected);
        }
    }

    #[test]
    fn what_somebody_wrote_into_the_claim_stays_when_nobody_can_tell_whether_a_text_has_the_name() {
        let place = Place::new();
        let path = place.path.clone();
        let mut is_next = false;
        place.failed_save(move |call, name| {
            let is_document = name == MARKDOWN;
            if call == "linked" && is_document {
                is_next = true;
                fs::write(path.join(CLAIM), THEIRS).unwrap();
                return Err(Errno::IO);
            }
            if is_next && call == "look up" && is_document {
                is_next = false;
                return Err(Errno::IO);
            }
            Ok(())
        });
        // Two texts are there, and a person has to choose.
        assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Blocked);
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), NEW);
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), THEIRS);
    }

    #[test]
    fn what_somebody_wrote_in_place_of_the_new_text_only_gets_the_name_when_nothing_else_is_left() {
        for is_claim_gone in [false, true] {
            let place = Place::new();
            let result = place.intervene_after(".tmp", move |path, name| {
                if is_claim_gone {
                    fs::remove_file(path.join(CLAIM)).unwrap();
                }
                replace(&path.join(name), THEIRS);
            });
            let text = fs::read(place.path.join(MARKDOWN)).unwrap();
            if is_claim_gone {
                assert_eq!(result.unwrap_err().to_string(), changed().to_string());
                assert_eq!(text, THEIRS);
            } else {
                assert_eq!(result.unwrap(), Some(Refusal::Conflict));
                assert_eq!(text, OLD);
            }
            // It stays, and yet keeps nobody from the document.
            assert_eq!(place.read_again(), text);
            assert_eq!(fs::read(temporary_in(&place.path).unwrap()).unwrap(), THEIRS);
        }
    }

    #[test]
    fn what_somebody_did_to_the_rest_after_the_publication_blocks_nobody() {
        for (is_claim_gone, temporary) in [(false, THEIRS), (true, THEIRS), (true, NEW)] {
            let place = Place::new();
            let result = place.intervene_after(MARKDOWN, move |path, _| {
                if is_claim_gone {
                    fs::remove_file(path.join(CLAIM)).unwrap();
                }
                replace(&temporary_in(path).unwrap(), temporary);
            });
            assert_eq!(result.unwrap_err().to_string(), changed().to_string());
            assert_eq!(place.read_again(), NEW);
            let left = temporary_in(&place.path).map(|file| fs::read(file).unwrap());
            assert_eq!(left.as_deref(), (temporary == THEIRS).then_some(THEIRS));
        }
    }

    #[test]
    fn a_new_text_that_somebody_changed_together_with_the_journal_stays() {
        let place = Place::new();
        let result = place.intervene_after(".tmp", |path, name| {
            let journal = path.join(JOURNAL);
            let line = fs::read_to_string(&journal).unwrap();
            let [new, theirs] = [NEW, THEIRS].map(Digest::of);
            fs::write(&journal, line.replace(new.as_str(), theirs.as_str())).unwrap();
            fs::write(path.join(name), THEIRS).unwrap();
            fs::write(path.join(MARKDOWN), "another").unwrap();
        });
        assert_eq!(result.unwrap(), Some(Refusal::Conflict));
        assert_eq!(fs::read(temporary_in(&place.path).unwrap()).unwrap(), THEIRS);
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), b"another");
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
        let line = fs::read_to_string(place.path.join(JOURNAL)).unwrap();
        assert!(line.contains(Digest::of(THEIRS).as_str()), "{line}");
    }

    #[test]
    fn without_hard_links_a_text_saved_at_the_last_moment_blocks_a_reader() {
        let place = Place::new();
        let journal = another_journal();
        fs::rename(place.path.join(MARKDOWN), place.path.join(CLAIM)).unwrap();
        fs::write(place.path.join(JOURNAL), journal.line()).unwrap();
        let path = place.path.clone();
        let intervene = move |call: &str, name: &str| {
            if call == "link" {
                return Err(Errno::PERM);
            }
            if call == "rename" && name == CLAIM {
                fs::write(path.join(MARKDOWN), THEIRS).unwrap();
            }
            Ok(())
        };
        let recovery = moment::intercept(intervene, || recover(&place.directory, &Directory::sync));
        assert_eq!(recovery.unwrap(), Recovery::Blocked);
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), THEIRS);
        assert_eq!(fs::read(place.path.join(CLAIM)).unwrap(), OLD);
    }

    /// Gives the name to another file, as a tool does that copies or restores files.
    fn replace(file: &Path, text: &[u8]) {
        let other = file.with_file_name("other");
        fs::write(&other, text).unwrap();
        fs::rename(other, file).unwrap();
    }

    /// What a tool that copies or restores files does to the journal.
    #[derive(Clone, Copy, Debug)]
    enum Act {
        Copy,
        /// Puts the first line back.
        Restore,
        /// Leaves only so many bytes.
        Cut(usize),
    }

    impl Act {
        fn on(self, file: &Path) {
            let text = fs::read_to_string(file).unwrap();
            match self {
                Self::Copy => replace(file, text.as_bytes()),
                Self::Restore => replace(file, text.replace("claimed", "prepared").as_bytes()),
                Self::Cut(bytes) => replace(file, &text.as_bytes()[..bytes]),
            }
        }
    }

    fn temporary_in(path: &Path) -> Option<PathBuf> {
        let mut entries = fs::read_dir(path).unwrap().map(|entry| entry.unwrap().path());
        entries.find(|file| file.extension().is_some_and(|extension| extension == "tmp"))
    }

    #[test]
    fn our_journal_in_another_file_or_an_older_line_of_it_is_still_ours() {
        for destination in [CLAIM, ".tmp", MARKDOWN] {
            for act in [Act::Copy, Act::Restore] {
                let place = Place::new();
                let result = place.intervene_after(destination, move |path, _| act.on(&path.join(JOURNAL)));
                assert_eq!(result.unwrap(), None, "{destination}, {act:?}");
                place.only_text(NEW);
            }
        }
    }

    #[test]
    fn a_journal_that_was_cut_off_is_ours_once_it_says_the_operation() {
        // Up to the last letter of the operation.
        const OPERATION: usize = 211;
        for destination in [CLAIM, ".tmp", MARKDOWN] {
            for bytes in [0, 1, 200, OPERATION - 1, OPERATION, OPERATION + 20] {
                let place = Place::new();
                let result = place.intervene_after(destination, move |path, _| Act::Cut(bytes).on(&path.join(JOURNAL)));
                assert_eq!(result.unwrap(), None, "{destination}, {bytes}");
                assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), NEW);
                let kept = place.kept().into_iter().map(|text| text.len());
                let is_theirs = (1..OPERATION).contains(&bytes);
                assert!(kept.eq(is_theirs.then_some(bytes)), "{destination}, {bytes}");
                assert_eq!(place.read_again(), NEW);
            }
        }
        // When nothing is left to write, it is in the way.
        for (bytes, is_ours) in [(1, false), (OPERATION - 1, false), (OPERATION, true)] {
            let place = Place::new();
            let path = place.path.clone();
            let cut = move |call: &str, name: &str| {
                let is_published = || {
                    let line = fs::read_to_string(path.join(JOURNAL)).unwrap();
                    line.contains("published")
                };
                if call == "look up" && name == MARKDOWN && path.join(JOURNAL).exists() && is_published() {
                    Act::Cut(bytes).on(&path.join(JOURNAL));
                }
                Ok(())
            };
            let result = moment::intercept(cut, || place.save());
            assert_eq!(result.is_ok(), is_ours, "{bytes}");
            assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), NEW);
            let journal = fs::read(place.path.join(JOURNAL)).ok().map(|line| line.len());
            assert_eq!(journal, (!is_ours).then_some(bytes));
        }
    }

    #[test]
    fn our_journal_in_another_file_does_not_keep_the_name_from_what_somebody_wrote() {
        for act in [Act::Copy, Act::Restore] {
            let place = Place::new();
            let mut open = fs::File::options().write(true).open(place.path.join(MARKDOWN)).unwrap();
            let result = place.intervene_after(".tmp", move |path, _| {
                open.set_len(0).unwrap();
                open.write_all(THEIRS).unwrap();
                act.on(&path.join(JOURNAL));
            });
            assert_eq!(result.unwrap(), Some(Refusal::Conflict));
            place.only_text(THEIRS);
        }
    }

    #[test]
    fn deleting_the_journal_while_a_failure_is_undone_returns_the_old_text() {
        let place = Place::new();
        let path = place.path.clone();
        let mut failed = false;
        place.failed_save(move |call, name| {
            if call == "renamed" && name.ends_with(".tmp") {
                failed = true;
                return Err(Errno::IO);
            }
            if failed && call == "read" && name == CLAIM && path.join(JOURNAL).exists() {
                fs::remove_file(path.join(JOURNAL)).unwrap();
            }
            Ok(())
        });
        place.only_text(OLD);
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
    fn another_journal_keeps_another_name_and_does_not_stop_the_edit() {
        for destination in [CLAIM, ".tmp", MARKDOWN] {
            for base in [OLD, THEIRS] {
                let place = Place::new();
                let line = Journal {
                    base: Digest::of(base),
                    ..another_journal()
                }
                .line();
                let theirs = line.clone();
                let result = place.intervene_after(destination, move |path, _| {
                    replace(&path.join(JOURNAL), theirs.as_bytes());
                });
                assert_eq!(result.unwrap(), None, "{destination}");
                assert_eq!(place.kept(), [line], "{destination}");
                assert_eq!(fs::read_dir(&place.path).unwrap().count(), 2);
                assert_eq!(place.read_again(), NEW);
            }
        }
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
        assert!(place.kept().contains(&other.line()));
        assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), OLD);
        assert!(!place.path.join(CLAIM).exists());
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
                assert_eq!(result.unwrap(), None);
                assert_eq!(text, NEW);
                assert_eq!(place.kept(), [std::str::from_utf8(THEIRS).unwrap()]);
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
    fn a_scratch_file_stays_while_nothing_has_the_name() {
        let place = Place::new();
        let left = place.path.join(scratch(&place.directory, &Digest::of(NEW)).unwrap());
        fs::write(&left, NEW).unwrap();
        fs::remove_file(place.path.join(MARKDOWN)).unwrap();
        assert_eq!(recover(&place.directory, &Directory::sync).unwrap(), Recovery::Ready);
        assert_eq!(fs::read(&left).unwrap(), NEW);
        fs::write(place.path.join(MARKDOWN), OLD).unwrap();
        assert_eq!(place.read_again(), OLD);
        assert!(!left.exists());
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
