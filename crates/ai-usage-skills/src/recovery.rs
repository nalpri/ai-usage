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
//! What is there afterwards is whole and either the old text or the new one. What does not fit together is left as it is,
//! all of it, for a person to look at: it is their file, and nobody else has a copy.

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
    /// Something is there that no edit leaves.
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

/// Finishes an edit that was cut off, or takes it back. The caller holds the [`LOCK`].
///
/// The directory is synced before the last thing goes that could bring the file back. When that fails, all of it stays
/// for the next one who looks.
pub(crate) fn recover(directory: &Directory, sync: Sync<'_>) -> io::Result<Recovery> {
    let journal = directory.read(JOURNAL, MOST_JOURNAL_BYTES);
    if matches!(journal, Contents::Missing) {
        return without_journal(directory, sync);
    }
    let Some((journal, identity)) = journal_in(&journal) else {
        return Ok(Recovery::Blocked);
    };
    let temporary = rest(directory, &journal.temporary(), &journal.new);
    // The temporary file is written after the journal says `claimed`.
    if temporary == Rest::Foreign || (journal.phase == Phase::Prepared && temporary != Rest::Missing) {
        return Ok(Recovery::Blocked);
    }
    let claim = rest(directory, CLAIM, &journal.base);
    let markdown = directory.read(MARKDOWN, MOST_BYTES);
    let seen = Seen {
        journal,
        identity,
        temporary,
    };
    match (claim, markdown) {
        (Rest::Missing, Contents::Whole { bytes, identity }) => without_claim(directory, &seen, &bytes, identity),
        (Rest::Known(claim), Contents::Missing) => restore(directory, &seen, claim, sync),
        (Rest::Known(claim), Contents::Whole { bytes, identity }) => {
            with_both(directory, &seen, claim, (&bytes, identity), sync)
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
    if !is_still(directory, MARKDOWN, claim)? {
        return Ok(Recovery::Blocked);
    }
    // It could have been restored without being synced, and the claim is the last other name.
    sync(directory)?;
    Ok(Recovery::ready_if(directory.remove(CLAIM, claim)?))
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
    let is_restored =
        is_still(directory, CLAIM, claim)? && is_unchanged(directory, seen) && directory.link(CLAIM, MARKDOWN)?;
    if !is_restored {
        return Ok(Recovery::Blocked);
    }
    sync(directory)?;
    Ok(Recovery::ready_if(
        clean(directory, seen)? && directory.remove(CLAIM, claim)?,
    ))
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
    sync(directory)?;
    if is_taken_back {
        return Ok(Recovery::ready_if(
            clean(directory, seen)? && directory.remove(CLAIM, claim)?,
        ));
    }
    // The old text goes first: as long as the journal is there, it tells what the claim was.
    Ok(Recovery::ready_if(
        directory.remove(CLAIM, claim)? && clean(directory, seen)?,
    ))
}

/// Removes the temporary file and then the journal, if both are still the ones that were seen.
fn clean(directory: &Directory, seen: &Seen) -> io::Result<bool> {
    let temporary = seen.journal.temporary();
    if rest(directory, &temporary, &seen.journal.new) != seen.temporary || !is_unchanged(directory, seen) {
        return Ok(false);
    }
    if let Rest::Known(identity) = seen.temporary
        && !directory.remove(&temporary, identity)?
    {
        return Ok(false);
    }
    directory.remove(JOURNAL, seen.identity)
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

fn is_still(directory: &Directory, name: &str, identity: Identity) -> io::Result<bool> {
    Ok(directory
        .entry(name)?
        .is_some_and(|stat| Identity::of(&stat) == identity))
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
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::fs;
    use std::os::unix::fs::{MetadataExt as _, symlink};
    use std::path::Path;

    use serde::Deserialize;
    use serde_json::json;

    use super::*;
    use crate::directory::kill;

    #[derive(Debug, Deserialize)]
    struct Planted {
        entries: Vec<Entry>,
        /// Whether the TypeScript code said `ready`.
        is_ready: bool,
        /// The names that were there afterwards.
        left: Vec<String>,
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
            assert_eq!(
                after.keys().collect::<Vec<_>>(),
                planted.left.iter().collect::<Vec<_>>()
            );
            if recovery == Recovery::Blocked {
                assert_eq!(after, before, "{planted:?}");
            }
            for (name, (_, text)) in after {
                let is_from_before = before.values().any(|(_, before)| *before == text);
                assert!(is_from_before, "{name}: {planted:?}");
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
                if kill::after(changes, || recover(&directory, &Directory::sync)).is_ok() {
                    break;
                }
                killed += 1;
                let again = recover(&opened(place.path()), &Directory::sync).unwrap();
                assert_eq!(
                    again == Recovery::Ready,
                    planted.is_ready,
                    "{planted:?} after {changes}"
                );
                let left = contents(place.path());
                assert_eq!(left.keys().collect::<Vec<_>>(), planted.left.iter().collect::<Vec<_>>());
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
                let left = contents(place.path());
                assert_eq!(left.keys().collect::<Vec<_>>(), planted.left.iter().collect::<Vec<_>>());
            }
        }
    }

    #[test]
    fn a_journal_that_somebody_changes_meanwhile_stays_with_its_files() {
        let mut blocked = 0;
        for planted in all().iter().filter(|planted| planted.is_ready) {
            let place = planted.place();
            let journal = place.path().join(JOURNAL);
            if !journal.exists() {
                continue;
            }
            let changing = |directory: &Directory| {
                let text = fs::read_to_string(&journal).unwrap();
                fs::write(&journal, text.replace("an-edit", "another-edit")).unwrap();
                directory.sync()
            };
            if recover(&opened(place.path()), &changing).unwrap() == Recovery::Blocked {
                blocked += 1;
                let left = contents(place.path());
                assert!(left[JOURNAL].1.contains("another-edit"), "{planted:?}");
                // The text has its name, and the file that was written to is there for whoever changed the journal.
                assert!(left.contains_key(MARKDOWN), "{planted:?}");
                let had_temporary = planted.entries.iter().any(|entry| entry.path.ends_with(".tmp"));
                assert_eq!(
                    left.keys().any(|name| name.ends_with(".tmp")),
                    had_temporary,
                    "{planted:?}"
                );
            }
        }
        assert!(blocked > 5, "{blocked}");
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
