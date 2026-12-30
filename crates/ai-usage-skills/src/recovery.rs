//! What is left of an edit of a `SKILL.md` that was cut off, and how it is finished or taken back.
//!
//! Whoever writes a `SKILL.md`, this application or the TypeScript one, writes a journal beside it and says there how far
//! it is:
//!
//! 1. `prepared`: the journal is there. The file is renamed to a claim, so that nobody else changes it unseen.
//! 2. `claimed`: the claim is the file as it was. The new text is written whole to a temporary file, which then gets the
//!    name `SKILL.md` as well. A link replaces nothing: a file that somebody put there meanwhile stays.
//! 3. `published`: the new text has its name. The claim, the temporary name and the journal go.
//!
//! A partially written `.pending` stays because its bytes cannot prove that the file is ours. A journal that somebody else
//! put in the place of ours gets another name, which ends in `.kept`. No reader looks at it.
//!
//! What is there afterwards is whole and either the old text or the new one. What does not fit together is left as it is,
//! all of it, for a person to look at: it is their file, and nobody else has a copy.
//!
//! Somebody may still write to a file that they opened before its name was taken, or give the name to another one. So each
//! file is looked at once more right before it goes. Whoever writes to it between that look and the removal loses what they
//! wrote: no system call does both.

#[cfg(test)]
mod cross;
#[cfg(test)]
mod disturbed;
mod edit;
pub(crate) use edit::{discard_pending, edit};

use std::io;

use ai_usage_domain::json_input;
use serde_json::Value;

use crate::digest::Digest;
use crate::directory::Directory;
use crate::files::{Contents, Identity, is_first_version};
use crate::markdown::MOST_BYTES;

pub(crate) const MARKDOWN: &str = "SKILL.md";
/// What every reader and writer of the file holds who may find such rests.
pub(crate) const LOCK: &str = "SKILL.md.ai-usage.lock";
const CLAIM: &str = ".SKILL.md.ai-usage.claim";
const JOURNAL: &str = ".SKILL.md.ai-usage.journal.json";
const MOST_JOURNAL_BYTES: usize = 4096;

/// Makes the names in a directory last, or fails. A test says here that it failed.
pub(crate) type Sync<'a> = &'a dyn Fn(&Directory) -> io::Result<()>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Recovery {
    /// No rest of an edit is there any more.
    Ready,
    /// Something is there that does not fit together, so a person has to look.
    Blocked,
}

impl Recovery {
    const fn ready_if(is_ready: bool) -> Self {
        if is_ready { Self::Ready } else { Self::Blocked }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Phase {
    Prepared,
    Claimed,
    Published,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct Journal {
    base: Digest,
    new: Digest,
    operation: String,
    phase: Phase,
}

impl Journal {
    fn parse(text: &str) -> Option<Self> {
        let journal: Value = json_input::from_str(text).ok()?;
        let text = |name: &str| journal.get(name)?.as_str();
        let operation = text("operationId")?;
        let is_plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-';
        let parsed = Self {
            base: Digest::parse(text("baseSha256")?)?,
            new: Digest::parse(text("newSha256")?)?,
            operation: operation.to_owned(),
            phase: match text("phase")? {
                "prepared" => Phase::Prepared,
                "claimed" => Phase::Claimed,
                "published" => Phase::Published,
                _ => return None,
            },
        };
        // The file of this name is removed in the end.
        let names_its_file =
            !operation.is_empty() && operation.bytes().all(is_plain) && text("tempName")? == parsed.temporary();
        (is_first_version(&journal) && names_its_file).then_some(parsed)
    }

    /// The file that the new text is written to before it has its name.
    fn temporary(&self) -> String {
        format!(".SKILL.md.ai-usage.{}.tmp", self.operation)
    }
}

/// A file that an edit leaves.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Rest {
    Missing,
    /// With the content that the journal says.
    Known(Identity),
    Foreign,
}

/// The journal and its file, as they were first seen. When anything of it changed, somebody else is at work.
struct Seen {
    journal: Journal,
    identity: Identity,
    temporary: Rest,
}

/// Whether an edit left anything that has to be finished or taken back. The caller holds the [`LOCK`].
pub(crate) fn is_needed(directory: &Directory) -> io::Result<bool> {
    Ok(directory.entry(JOURNAL)?.is_some()
        || directory.entry(CLAIM)?.is_some()
        || edit::pending_files(directory).is_ok_and(|files| !files.is_empty()))
}

/// Finishes an edit that was cut off, or takes it back. The caller holds the [`LOCK`].
///
/// The directory is synced before the last thing goes that could bring the file back. When that fails, all of it stays
/// for the next one who looks.
pub(crate) fn recover(directory: &Directory, sync: Sync<'_>) -> io::Result<Recovery> {
    let record = directory.read(JOURNAL, MOST_JOURNAL_BYTES);
    let state = if matches!(record, Contents::Missing) {
        without_journal(directory, sync)?
    } else if let Some((journal, identity)) = journal_in(&record) {
        recover_seen(directory, &Seen::on_disk(directory, journal, identity), sync)?
    } else {
        Recovery::Blocked
    };
    // Neither reader needs a directory listing to recover the document. While nothing has its name, a leftover may be all
    // that there is of it.
    if state == Recovery::Ready && directory.entry(MARKDOWN).is_ok_and(|there| there.is_some()) {
        drop(edit::discard_leftovers(directory));
    }
    Ok(state)
}

impl Seen {
    fn on_disk(directory: &Directory, journal: Journal, identity: Identity) -> Self {
        let temporary = rest(directory, &journal.temporary(), &journal.new);
        Self {
            journal,
            identity,
            temporary,
        }
    }
}

fn recover_seen(directory: &Directory, seen: &Seen, sync: Sync<'_>) -> io::Result<Recovery> {
    // The temporary file is written after the journal says `claimed`.
    if seen.temporary == Rest::Foreign || (seen.journal.phase == Phase::Prepared && seen.temporary != Rest::Missing) {
        return Ok(Recovery::Blocked);
    }
    let claim = rest(directory, CLAIM, &seen.journal.base);
    let markdown = directory.read(MARKDOWN, MOST_BYTES);
    match (claim, markdown) {
        (Rest::Missing, Contents::Whole { bytes, identity }) => without_claim(directory, seen, &bytes, identity),
        (Rest::Known(claim), Contents::Missing) => restore(directory, seen, claim, sync),
        (Rest::Known(claim), Contents::Whole { bytes, identity }) => {
            with_both(directory, seen, claim, (&bytes, identity), sync)
        }
        _ => Ok(Recovery::Blocked),
    }
}

/// A claim is one name too many when the file has its own again.
fn without_journal(directory: &Directory, sync: Sync<'_>) -> io::Result<Recovery> {
    let claim = match directory.read(CLAIM, MOST_BYTES) {
        Contents::Missing => return Ok(Recovery::Ready),
        Contents::Whole { identity, .. } => identity,
        Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => return Ok(Recovery::Blocked),
    };
    if !has_both_names(directory, claim) {
        return Ok(Recovery::Blocked);
    }
    // It could have been restored without being synced, and the claim is the last other name.
    sync(directory)?;
    let is_alone = || Ok(directory.entry(JOURNAL)?.is_none() && has_both_names(directory, claim));
    Ok(Recovery::ready_if(directory.remove_if(CLAIM, is_alone)?))
}

/// Either nothing was done yet, or all of it but the last removals.
fn without_claim(directory: &Directory, seen: &Seen, markdown: &[u8], identity: Identity) -> io::Result<Recovery> {
    let digest = Digest::of(markdown);
    let is_as_before = match seen.journal.phase {
        Phase::Prepared => digest == seen.journal.base,
        Phase::Claimed | Phase::Published => {
            let is_same_file = matches!(seen.temporary, Rest::Missing) || seen.temporary == Rest::Known(identity);
            digest == seen.journal.new && is_same_file
        }
    };
    Ok(Recovery::ready_if(is_as_before && clean(directory, seen)?))
}

/// The file has no name but that of the claim.
fn restore(directory: &Directory, seen: &Seen, claim: Identity, sync: Sync<'_>) -> io::Result<Recovery> {
    let unchanged =
        || rest(directory, CLAIM, &seen.journal.base) == Rest::Known(claim) && is_unchanged(directory, seen);
    match directory.link_if(CLAIM, MARKDOWN, unchanged) {
        Ok(true) => take_back(directory, seen, claim, sync),
        Ok(false) => Ok(Recovery::Blocked),
        Err(error) if is_refused(&error) => edit::restore_by_rename(directory, seen, claim, sync),
        Err(error) => Err(error),
    }
}

/// Whether the volume or the file takes no hard link.
fn is_refused(error: &io::Error) -> bool {
    use rustix::io::Errno;
    matches!(
        error.kind(),
        io::ErrorKind::PermissionDenied | io::ErrorKind::Unsupported | io::ErrorKind::TooManyLinks
    ) || error.raw_os_error().is_some_and(|code| {
        matches!(
            Errno::from_raw_os_error(code),
            Errno::NOTSUP | Errno::NOSYS | Errno::INVAL
        )
    })
}

/// The file has its name again. The claim is a second one, and goes last: without the journal it says nothing else.
fn take_back(directory: &Directory, seen: &Seen, claim: Identity, sync: Sync<'_>) -> io::Result<Recovery> {
    sync(directory)?;
    let is_taken_back = has_both_names(directory, claim)
        && clean(directory, seen)?
        && directory.remove_if(CLAIM, || Ok(has_both_names(directory, claim)))?;
    Ok(Recovery::ready_if(is_taken_back))
}

/// The new text has its name, or the old one has it again.
fn with_both(
    directory: &Directory,
    seen: &Seen,
    claim: Identity,
    (markdown, identity): (&[u8], Identity),
    sync: Sync<'_>,
) -> io::Result<Recovery> {
    let digest = Digest::of(markdown);
    // There is no temporary file as long as the journal says `prepared`.
    let is_published = digest == seen.journal.new && seen.temporary == Rest::Known(identity);
    let is_taken_back = digest == seen.journal.base && identity == claim;
    if !(is_published || is_taken_back) || !is_unchanged(directory, seen) {
        return Ok(Recovery::Blocked);
    }
    if is_taken_back {
        return take_back(directory, seen, claim, sync);
    }
    sync(directory)?;
    // The old text goes first: as long as the journal is there, it tells what the claim was. It has no other name, so the
    // new one has to be there.
    let is_as_before = || {
        Ok(is_unchanged(directory, seen)
            && rest(directory, MARKDOWN, &seen.journal.new) == Rest::Known(identity)
            && rest(directory, CLAIM, &seen.journal.base) == Rest::Known(claim))
    };
    Ok(Recovery::ready_if(
        directory.remove_if(CLAIM, is_as_before)? && clean(directory, seen)?,
    ))
}

/// Removes the temporary file and then the journal, if both are still the ones that were seen.
fn clean(directory: &Directory, seen: &Seen) -> io::Result<bool> {
    let temporary = seen.journal.temporary();
    let is_as_seen =
        || Ok(rest(directory, &temporary, &seen.journal.new) == seen.temporary && is_unchanged(directory, seen));
    let is_gone = seen.temporary == Rest::Missing || directory.remove_if(&temporary, is_as_seen)?;
    Ok(is_gone && directory.remove_if(JOURNAL, || Ok(is_unchanged(directory, seen)))?)
}

fn journal_in(contents: &Contents) -> Option<(Journal, Identity)> {
    let Contents::Whole { bytes, identity } = contents else {
        return None;
    };
    Some((Journal::parse(&String::from_utf8_lossy(bytes))?, *identity))
}

fn is_unchanged(directory: &Directory, seen: &Seen) -> bool {
    journal_in(&directory.read(JOURNAL, MOST_JOURNAL_BYTES))
        .is_some_and(|(journal, identity)| journal == seen.journal && identity == seen.identity)
}

/// Whether the file has its own name and that of the claim, so that no text is lost with one of them.
fn has_both_names(directory: &Directory, file: Identity) -> bool {
    [MARKDOWN, CLAIM]
        .into_iter()
        .all(|name| matches!(directory.read(name, MOST_BYTES), Contents::Whole { identity, .. } if identity == file))
}

fn rest(directory: &Directory, name: &str, digest: &Digest) -> Rest {
    match directory.read(name, MOST_BYTES) {
        Contents::Missing => Rest::Missing,
        Contents::Whole { bytes, identity } if Digest::of(&bytes) == *digest => Rest::Known(identity),
        Contents::Whole { .. } | Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => Rest::Foreign,
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::collections::BTreeMap;
    use std::fs;
    use std::io::Write as _;
    use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
    use std::path::Path;
    use std::rc::Rc;

    use serde::Deserialize;
    use serde_json::json;

    use super::*;
    use crate::directory::moment;

    #[derive(Debug, Deserialize)]
    struct Planted {
        entries: Vec<Entry>,
        /// Whether the TypeScript code said `ready`.
        is_ready: bool,
        /// What was there afterwards, with the texts.
        left: BTreeMap<String, String>,
    }

    #[derive(Debug, Deserialize)]
    struct Entry {
        path: String,
        text: Option<String>,
        link: Option<String>,
        same: Option<String>,
    }

    /// All that can be there, whether an edit leaves it or not: `tests/golden/make.js` wrote it.
    fn all() -> Vec<Planted> {
        let all: Vec<Planted> = serde_json::from_str(include_str!("../tests/golden/recoveries.json")).unwrap();
        assert!(all.len() > 300);
        all
    }

    impl Planted {
        /// Whether the new text has its name, so that the old one is in the claim alone.
        fn is_published(&self) -> bool {
            let mut entries = self.entries.iter();
            entries.any(|entry| entry.path == MARKDOWN && entry.same.as_ref().is_some_and(|other| other != CLAIM))
        }

        fn claim(&self) -> Option<&str> {
            self.entries.iter().find(|entry| entry.path == CLAIM)?.text.as_deref()
        }

        fn place(&self) -> tempfile::TempDir {
            let place = tempfile::tempdir().unwrap();
            for entry in &self.entries {
                let path = place.path().join(&entry.path);
                if let Some(text) = &entry.text {
                    fs::write(path, text).unwrap();
                } else if let Some(other) = &entry.same {
                    fs::hard_link(place.path().join(other), path).unwrap();
                } else {
                    symlink(entry.link.as_ref().unwrap(), path).unwrap();
                }
            }
            place
        }
    }

    /// Every name with the number of its file and the text in it.
    fn contents(place: &Path) -> BTreeMap<String, (u64, String)> {
        let entries = fs::read_dir(place).unwrap().map(|entry| {
            let path = entry.unwrap().path();
            let text = fs::read_link(&path)
                .map(|link| format!("-> {}", link.display()))
                .or_else(|_| fs::read_to_string(&path));
            let name = path.file_name().unwrap().to_str().unwrap().to_owned();
            (name, (path.symlink_metadata().unwrap().ino(), text.unwrap()))
        });
        entries.collect()
    }

    /// Every name with its text.
    fn texts(place: &Path) -> BTreeMap<String, String> {
        let contents = contents(place).into_iter();
        contents.map(|(name, (_, text))| (name, text)).collect()
    }

    fn opened(place: &Path) -> Directory {
        Directory::at(place.canonicalize().unwrap().to_str().unwrap()).unwrap()
    }

    #[test]
    fn an_edit_is_finished_or_taken_back_as_the_reference_does_it() {
        for planted in all() {
            let place = planted.place();
            let before = contents(place.path());
            let recovery = recover(&opened(place.path()), &Directory::sync).unwrap();
            let after = contents(place.path());
            assert_eq!(recovery == Recovery::Ready, planted.is_ready, "{planted:?}");
            assert_eq!(texts(place.path()), planted.left, "{planted:?}");
            if recovery == Recovery::Blocked {
                assert_eq!(after, before, "{planted:?}");
            }
        }
    }

    #[test]
    fn a_recovery_that_is_killed_anywhere_is_finished_by_the_next_one() {
        let mut killed = 0;
        for planted in all() {
            for changes in 0.. {
                let place = planted.place();
                let directory = opened(place.path());
                if moment::killed_after(changes, || recover(&directory, &Directory::sync)).is_ok() {
                    break;
                }
                killed += 1;
                let again = recover(&opened(place.path()), &Directory::sync).unwrap();
                assert_eq!(
                    again == Recovery::Ready,
                    planted.is_ready,
                    "{planted:?} after {changes}"
                );
                assert_eq!(texts(place.path()), planted.left, "{planted:?} after {changes}");
            }
        }
        assert!(killed > 20, "{killed}");
    }

    #[test]
    fn nothing_goes_before_the_name_of_the_text_lasts() {
        for planted in all().iter().filter(|planted| planted.is_ready) {
            let place = planted.place();
            let before = contents(place.path());
            let synced = RefCell::new(Vec::new());
            let sync = |directory: &Directory| {
                synced.borrow_mut().push(contents(place.path()));
                directory.sync()
            };
            recover(&opened(place.path()), &sync).unwrap();
            // Without a claim there is only one name left that could go.
            assert_eq!(
                synced.borrow().len(),
                usize::from(before.contains_key(CLAIM)),
                "{planted:?}"
            );
            for synced in synced.borrow().iter() {
                assert!(synced.contains_key(MARKDOWN), "{planted:?}");
                assert!(
                    before.iter().all(|(name, file)| synced.get(name) == Some(file)),
                    "{planted:?}"
                );
            }

            let place = planted.place();
            let fail = |_: &Directory| Err(io::Error::other("the disk is gone"));
            if recover(&opened(place.path()), &fail).is_err() {
                assert_eq!(
                    recover(&opened(place.path()), &Directory::sync).unwrap(),
                    Recovery::Ready
                );
                assert_eq!(texts(place.path()), planted.left, "{planted:?}");
            }
        }
    }

    /// The name of the text is synced right before the first file goes.
    #[test]
    fn nothing_goes_when_somebody_else_is_at_work_meanwhile() {
        /// What somebody does, and whether that stops the recovery once the new text was published or not.
        type Act = (fn(&Path), fn(bool) -> bool);
        let another_edit = |place: &Path| {
            let journal = place.join(JOURNAL);
            let text = fs::read_to_string(&journal).unwrap_or_default();
            fs::write(&journal, text.replace("an-edit", "another-edit")).unwrap();
        };
        let another_file = |place: &Path| {
            fs::write(place.join("new"), "theirs").unwrap();
            fs::rename(place.join("new"), place.join(MARKDOWN)).unwrap();
        };
        let more_in_the_old_file = |place: &Path| fs::write(place.join(CLAIM), "theirs").unwrap();
        // It has the same text, and is another file all the same.
        let another_claim = |place: &Path| {
            fs::copy(place.join(CLAIM), place.join("new")).unwrap();
            fs::rename(place.join("new"), place.join(CLAIM)).unwrap();
        };
        let nothing_in_it = |place: &Path| {
            fs::write(place.join(MARKDOWN), "").unwrap();
        };
        let no_file = |place: &Path| fs::remove_file(place.join(MARKDOWN)).unwrap();
        // Who writes to the old file writes to the one that has its name again, if the edit is taken back.
        let acts: [Act; 6] = [
            (another_edit, |_| true),
            (another_claim, |_| true),
            (another_file, |_| true),
            (more_in_the_old_file, |is_published| is_published),
            (nothing_in_it, |is_published| is_published),
            (no_file, |_| true),
        ];
        let mut blocked = [0; 6];
        for planted in all().iter().filter(|planted| planted.is_ready) {
            for ((act, blocks), blocked) in acts.iter().zip(&mut blocked) {
                let place = planted.place();
                let there = RefCell::new(None);
                let sync = |directory: &Directory| {
                    act(place.path());
                    there.replace(Some(contents(place.path())));
                    directory.sync()
                };
                let recovery = recover(&opened(place.path()), &sync).unwrap();
                // Without a claim nothing has to last before something goes.
                let Some(there) = there.into_inner() else {
                    continue;
                };
                if blocks(planted.is_published()) {
                    assert_eq!(recovery, Recovery::Blocked, "{planted:?}");
                    assert_eq!(contents(place.path()), there, "{planted:?}");
                    *blocked += 1;
                } else {
                    assert_eq!(recovery, Recovery::Ready, "{planted:?}");
                    assert!(texts(place.path()).keys().eq(planted.left.keys()), "{planted:?}");
                }
            }
        }
        assert!(blocked.iter().all(|blocked| *blocked > 0), "{blocked:?}");
    }

    #[test]
    fn what_does_not_fit_together_is_not_even_synced() {
        for planted in all().iter().filter(|planted| !planted.is_ready) {
            let place = planted.place();
            let fail = |_: &Directory| Err(io::Error::other("the disk is gone"));
            assert_eq!(
                recover(&opened(place.path()), &fail).unwrap(),
                Recovery::Blocked,
                "{planted:?}"
            );
        }
    }

    /// Whoever has the file open does not see that its name was taken, and saves into it. Another one may even give the name
    /// to a file of their own right before that. Once the last name is gone, nothing can be done for them any more.
    #[test]
    fn what_somebody_saves_into_an_open_file_stays() {
        const THEIRS: &str = "what was typed in the meantime\n";
        let mut saved = 0;
        for planted in all().iter().filter(|planted| planted.is_ready) {
            for (name, is_replaced) in [(CLAIM, false), (MARKDOWN, false), (CLAIM, true), (MARKDOWN, true)] {
                for changes in 0.. {
                    let place = planted.place();
                    let (new, markdown) = (place.path().join("new"), place.path().join(MARKDOWN));
                    let Ok(mut open) = fs::File::options().write(true).open(place.path().join(name)) else {
                        break;
                    };
                    let had_name = Rc::new(Cell::new(false));
                    let has_name = Rc::clone(&had_name);
                    let save = move || {
                        if is_replaced {
                            fs::write(&new, "another file").unwrap();
                            fs::rename(new, markdown).unwrap();
                        }
                        has_name.set(open.metadata().unwrap().nlink() > 0);
                        open.set_len(0).unwrap();
                        open.write_all(THEIRS.as_bytes()).unwrap();
                    };
                    let directory = opened(place.path());
                    let work = || recover(&directory, &Directory::sync).unwrap();
                    let (recovery, _) = moment::meanwhile(changes, save, work);
                    if !had_name.get() {
                        break;
                    }
                    saved += 1;
                    let left = texts(place.path());
                    let is_there = left.values().any(|text| text == THEIRS);
                    assert!(is_there, "{name} before change {changes}: {planted:?}\n{left:?}");
                    if is_replaced {
                        assert_eq!(
                            left[MARKDOWN], "another file",
                            "{name} before change {changes}: {planted:?}"
                        );
                    } else if recovery == Recovery::Ready {
                        assert_eq!(left[MARKDOWN], THEIRS, "{name} before change {changes}: {planted:?}");
                    }
                }
            }
        }
        assert!(saved > 50, "{saved}");
    }

    #[test]
    fn a_journal_that_somebody_changes_at_any_moment_stays() {
        let mut changed = 0;
        for planted in all().iter().filter(|planted| planted.is_ready) {
            for changes in 0.. {
                let place = planted.place();
                let journal = place.path().join(JOURNAL);
                let Ok(text) = fs::read_to_string(&journal) else {
                    break;
                };
                let another = text.replace("an-edit", "another-edit");
                let was_there = Rc::new(Cell::new(false));
                let (is_there, path, change) = (Rc::clone(&was_there), journal.clone(), another.clone());
                let act = move || {
                    if path.exists() {
                        fs::write(path, change).unwrap();
                        is_there.set(true);
                    }
                };
                let directory = opened(place.path());
                let work = || recover(&directory, &Directory::sync).unwrap();
                let (recovery, _) = moment::meanwhile(changes, act, work);
                if !was_there.get() {
                    break;
                }
                changed += 1;
                assert_eq!(recovery, Recovery::Blocked, "before change {changes}: {planted:?}");
                assert_eq!(fs::read_to_string(journal).unwrap(), another);
            }
        }
        assert!(changed > 40, "{changed}");
    }

    /// Most editors write a new file and give it the name of the old one.
    #[test]
    fn a_file_that_takes_the_name_meanwhile_stays_and_so_does_the_claim() {
        for planted in all().iter().filter(|planted| planted.is_ready) {
            for changes in 0.. {
                let place = planted.place();
                let (new, markdown) = (place.path().join("new"), place.path().join(MARKDOWN));
                fs::write(&new, "theirs").unwrap();
                let save = move || fs::rename(new, markdown).unwrap();
                let directory = opened(place.path());
                let work = || recover(&directory, &Directory::sync).unwrap();
                let (recovery, has_saved) = moment::meanwhile(changes, save, work);
                if !has_saved {
                    break;
                }
                let left = texts(place.path());
                assert_eq!(left[MARKDOWN], "theirs", "before change {changes}: {planted:?}");
                if let Some(claim) = planted.claim()
                    && !planted.is_published()
                {
                    assert_eq!(recovery, Recovery::Blocked, "before change {changes}: {planted:?}");
                    assert_eq!(left[CLAIM], claim, "before change {changes}: {planted:?}");
                }
            }
        }
    }

    #[test]
    fn a_file_that_grows_beyond_what_is_read_keeps_its_claim() {
        let place = tempfile::tempdir().unwrap();
        let [markdown, claim] = [MARKDOWN, CLAIM].map(|name| place.path().join(name));
        fs::write(&markdown, "text").unwrap();
        fs::hard_link(&markdown, &claim).unwrap();
        let growing = |directory: &Directory| {
            fs::write(&markdown, "x".repeat(MOST_BYTES + 1)).unwrap();
            directory.sync()
        };
        for sync in [&growing as Sync<'_>, &Directory::sync] {
            assert_eq!(recover(&opened(place.path()), sync).unwrap(), Recovery::Blocked);
            assert!(claim.exists());
        }
        fs::write(&markdown, "x".repeat(MOST_BYTES)).unwrap();
        assert_eq!(
            recover(&opened(place.path()), &Directory::sync).unwrap(),
            Recovery::Ready
        );
        assert!(!claim.exists());
    }

    #[test]
    fn what_nobody_may_read_blocks_a_recovery() {
        const TEMPORARY: &str = ".SKILL.md.ai-usage.an-edit.tmp";
        let (old, new) = ("the old text", "the new text");
        let journal = |phase: &str| {
            json!({
                "baseSha256": Digest::of(old.as_bytes()),
                "newSha256": Digest::of(new.as_bytes()),
                "operationId": "an-edit",
                "phase": phase,
                "tempName": TEMPORARY,
                "version": 1,
            })
            .to_string()
        };
        for (closed, files) in [
            (
                JOURNAL,
                vec![(MARKDOWN, old.to_owned()), (JOURNAL, journal("prepared"))],
            ),
            (CLAIM, vec![(MARKDOWN, old.to_owned()), (CLAIM, old.to_owned())]),
            (
                CLAIM,
                vec![
                    (MARKDOWN, new.to_owned()),
                    (CLAIM, old.to_owned()),
                    (JOURNAL, journal("published")),
                ],
            ),
            (
                TEMPORARY,
                vec![
                    (CLAIM, old.to_owned()),
                    (TEMPORARY, new.to_owned()),
                    (JOURNAL, journal("claimed")),
                ],
            ),
        ] {
            let place = tempfile::tempdir().unwrap();
            for (name, text) in &files {
                fs::write(place.path().join(name), text).unwrap();
            }
            fs::set_permissions(place.path().join(closed), fs::Permissions::from_mode(0o000)).unwrap();
            let recovery = recover(&opened(place.path()), &Directory::sync).unwrap();
            assert_eq!(recovery, Recovery::Blocked, "{closed}: {files:?}");
            assert_eq!(
                fs::read_dir(place.path()).unwrap().count(),
                files.len(),
                "{closed}: {files:?}"
            );
        }
    }

    #[test]
    fn a_text_that_nobody_reads_whole_blocks_a_recovery() {
        for (size, expected) in [(262_144, Recovery::Ready), (262_145, Recovery::Blocked)] {
            let place = tempfile::tempdir().unwrap();
            let old = "x".repeat(size);
            fs::write(place.path().join(MARKDOWN), &old).unwrap();
            let journal = json!({
                "baseSha256": Digest::of(old.as_bytes()),
                "newSha256": Digest::of(b"the new text"),
                "operationId": "an-edit",
                "phase": "prepared",
                "tempName": ".SKILL.md.ai-usage.an-edit.tmp",
                "version": 1,
            });
            fs::write(place.path().join(JOURNAL), journal.to_string()).unwrap();
            assert_eq!(
                recover(&opened(place.path()), &Directory::sync).unwrap(),
                expected,
                "{size}"
            );
        }
    }

    #[test]
    fn a_journal_is_read_up_to_its_limit() {
        for (size, expected) in [(4096, Recovery::Ready), (4097, Recovery::Blocked)] {
            let place = tempfile::tempdir().unwrap();
            fs::write(place.path().join(MARKDOWN), "the old text").unwrap();
            let journal = json!({
                "baseSha256": Digest::of(b"the old text"),
                "newSha256": Digest::of(b"the new text"),
                "operationId": "an-edit",
                "phase": "prepared",
                "tempName": ".SKILL.md.ai-usage.an-edit.tmp",
                "version": 1,
            })
            .to_string();
            fs::write(place.path().join(JOURNAL), format!("{journal:size$}")).unwrap();
            assert_eq!(
                recover(&opened(place.path()), &Directory::sync).unwrap(),
                expected,
                "{size}"
            );
        }
    }

    #[test]
    fn a_journal_names_no_file_but_its_own() {
        let digest = |text: &str| Digest::of(text.as_bytes());
        let known = json!({
            "baseSha256": digest("the old text"),
            "newSha256": digest("the new text"),
            "operationId": "an-edit",
            "phase": "claimed",
            "tempName": ".SKILL.md.ai-usage.an-edit.tmp",
            "version": 1,
        })
        .to_string();
        assert!(Journal::parse(&known).is_some());
        for (from, to) in [
            ("an-edit.tmp", "another.tmp"),
            ("an-edit", "../an-edit"),
            ("an-edit", "An-Edit"),
            ("an-edit", ""),
            ("\"version\":1", "\"version\":2"),
            ("claimed", "done"),
            ("\"operationId\":\"an-edit\",", ""),
            ("\"baseSha256\":\"", "\"baseSha256\":\"0"),
        ] {
            assert!(known.contains(from), "{from}");
            assert_eq!(Journal::parse(&known.replace(from, to)), None, "{from} {to}");
        }
    }
}
