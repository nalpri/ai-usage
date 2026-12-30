//! What is left of an edit of a `SKILL.md` that was cut off, and how it is finished or taken back.
//!
//! Whoever writes a `SKILL.md`, this application or the TypeScript one, writes a journal beside it and says there how far
//! it is:
//!
//! 1. `prepared`: the journal is there. The file is renamed to a claim, so that nobody else changes it unseen.
//! 2. `claimed`: the claim is the file as it was. The new text is written to a temporary file, which then gets the name
//!    `SKILL.md` as well. A link replaces nothing: a file that somebody put there meanwhile stays.
//! 3. `published`: the new text has its name. The claim, the temporary name and the journal go.
//!
//! Either application may find what the other one left, so both take the same steps. This follows
//! `packages/skills/src/skill-markdown-io.ts` function by function: the same calls to the disk in the same order, and the
//! same consequence of each. `disturbed` compares them call by call. What does not fit together stays as it is, for a
//! person to look at.

#[cfg(test)]
mod cross;
#[cfg(test)]
mod disturbed;
mod edit;
pub(crate) use edit::edit;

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

/// `SkillMarkdownJournalRead`.
enum Record {
    Missing,
    Invalid,
    Valid(Journal, Identity),
}

/// `readSkillMarkdownWriteJournal`.
fn read_journal(directory: &Directory) -> Record {
    match directory.read(JOURNAL, MOST_JOURNAL_BYTES) {
        Contents::Missing => Record::Missing,
        Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => Record::Invalid,
        Contents::Whole { bytes, identity } => Journal::parse(&String::from_utf8_lossy(&bytes))
            .map_or(Record::Invalid, |journal| Record::Valid(journal, identity)),
    }
}

/// `RecoveryArtifactValidation`: the claim or the temporary file, by what the journal says that it holds.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Artifact {
    Missing,
    Invalid,
    Valid(Identity),
}

/// `validateRecoveryArtifact`.
fn validate(directory: &Directory, name: &str, expected: &Digest) -> Artifact {
    match directory.read(name, MOST_BYTES) {
        Contents::Missing => Artifact::Missing,
        Contents::Whole { bytes, identity } if Digest::of(&bytes) == *expected => Artifact::Valid(identity),
        Contents::Whole { .. } | Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => Artifact::Invalid,
    }
}

/// `cleanupValidatedSkillMarkdownJournal`: the temporary file goes and then the journal. When `expected` tells which journal
/// and which temporary file were seen before, they have to be the same ones.
fn clean(directory: &Directory, journal: &Journal, expected: Option<(Identity, Artifact)>) -> io::Result<bool> {
    let name = journal.temporary();
    let temporary = validate(directory, &name, &journal.new);
    if temporary == Artifact::Invalid {
        return Ok(false);
    }
    let Record::Valid(there, identity) = read_journal(directory) else {
        return Ok(false);
    };
    if there != *journal || expected.is_some_and(|expected| expected != (identity, temporary)) {
        return Ok(false);
    }
    if let Artifact::Valid(temporary) = temporary
        && !directory.remove(&name, temporary)?
    {
        return Ok(false);
    }
    directory.remove(JOURNAL, identity)
}

/// `journalReadIsUnchanged`.
fn is_unchanged(directory: &Directory, journal: &Journal, identity: Identity) -> bool {
    matches!(read_journal(directory), Record::Valid(there, other) if other == identity && there == *journal)
}

/// `recoverSkillMarkdownWrite`: finishes an edit that was cut off, or takes it back. The caller holds the [`LOCK`], and has
/// it last with `hold` as soon as there is something to do. With nothing to do nobody waits for the disk.
///
/// The directory is synced before the last thing goes that could bring the file back. When that fails, all of it stays
/// for the next one who looks.
pub(crate) fn recover(directory: &Directory, hold: &dyn Fn() -> io::Result<()>) -> io::Result<Recovery> {
    let (journal, identity) = match read_journal(directory) {
        Record::Invalid => return Ok(Recovery::Blocked),
        Record::Missing => return without_journal(directory, hold),
        Record::Valid(journal, identity) => (journal, identity),
    };
    hold()?;
    let temporary = validate(directory, &journal.temporary(), &journal.new);
    // The temporary file is written after the journal says `claimed`.
    if temporary == Artifact::Invalid || (journal.phase == Phase::Prepared && temporary != Artifact::Missing) {
        return Ok(Recovery::Blocked);
    }
    let expected = Some((identity, temporary));
    let claim = validate(directory, CLAIM, &journal.base);
    if claim == Artifact::Invalid {
        return Ok(Recovery::Blocked);
    }
    let markdown = directory.read(MARKDOWN, MOST_BYTES);
    let Artifact::Valid(claim) = claim else {
        let Contents::Whole { bytes, identity } = markdown else {
            return Ok(Recovery::Blocked);
        };
        let digest = Digest::of(&bytes);
        let is_right = if journal.phase == Phase::Prepared {
            digest == journal.base
        } else {
            digest == journal.new && (temporary == Artifact::Missing || temporary == Artifact::Valid(identity))
        };
        return Ok(Recovery::ready_if(is_right && clean(directory, &journal, expected)?));
    };
    let is_taken_back = match markdown {
        Contents::Missing => {
            if directory.identity_of(CLAIM)? != claim
                || !is_unchanged(directory, &journal, identity)
                || !directory.link(CLAIM, MARKDOWN)?
            {
                return Ok(Recovery::Blocked);
            }
            true
        }
        Contents::Whole { bytes, identity: file } => {
            let digest = Digest::of(&bytes);
            // There is no temporary file as long as the journal says `prepared`.
            let is_published = digest == journal.new && temporary == Artifact::Valid(file);
            let is_taken_back = digest == journal.base && file == claim;
            if !(is_published || is_taken_back) || !is_unchanged(directory, &journal, identity) {
                return Ok(Recovery::Blocked);
            }
            is_taken_back
        }
        Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => return Ok(Recovery::Blocked),
    };
    directory.sync()?;
    if is_taken_back {
        let is_clean = clean(directory, &journal, expected)? && directory.remove(CLAIM, claim)?;
        return Ok(Recovery::ready_if(is_clean));
    }
    let is_clean = directory.remove(CLAIM, claim)? && clean(directory, &journal, expected)?;
    Ok(Recovery::ready_if(is_clean))
}

/// A claim is one name too many when the file has its own again.
fn without_journal(directory: &Directory, hold: &dyn Fn() -> io::Result<()>) -> io::Result<Recovery> {
    let claim = directory.read(CLAIM, MOST_BYTES);
    if matches!(claim, Contents::Missing) {
        return Ok(Recovery::Ready);
    }
    hold()?;
    let markdown = directory.read(MARKDOWN, MOST_BYTES);
    let (Contents::Whole { identity: claim, .. }, Contents::Whole { identity: file, .. }) = (claim, markdown) else {
        return Ok(Recovery::Blocked);
    };
    if claim != file || directory.identity_of(MARKDOWN)? != file {
        return Ok(Recovery::Blocked);
    }
    // It could have been restored without being synced, and the claim is the last other name.
    directory.sync()?;
    Ok(Recovery::ready_if(directory.remove(CLAIM, claim)?))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;
    use std::os::unix::fs::{MetadataExt as _, symlink};
    use std::path::Path;

    use serde::Deserialize;
    use serde_json::json;

    use super::*;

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

    /// All that can be there, whether an edit leaves it or not: `tests/golden/make.js` wrote it. What an edit leaves is also
    /// in the table of `disturbed`.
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
            let recovery = recover(&opened(place.path()), &|| Ok(())).unwrap();
            let after = contents(place.path());
            assert_eq!(recovery == Recovery::Ready, planted.is_ready, "{planted:?}");
            assert_eq!(texts(place.path()), planted.left, "{planted:?}");
            if recovery == Recovery::Blocked {
                assert_eq!(after, before, "{planted:?}");
            }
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
            assert_eq!(recover(&opened(place.path()), &|| Ok(())).unwrap(), expected, "{size}");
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
            assert_eq!(recover(&opened(place.path()), &|| Ok(())).unwrap(), expected, "{size}");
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
