//! An edit under the Markdown lock. At each step the journal and the names already suffice for either reader.

use std::io;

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
    fn pending(&self) -> String {
        pending(&self.operation)
    }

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
        write::publish(
            directory,
            JOURNAL,
            &self.pending(),
            self.line().as_bytes(),
            Mode::RUSR | Mode::WUSR,
            previous,
        )?
        .ok_or_else(|| io::Error::other("skill markdown journal changed"))
    }
}

impl Seen {
    fn advance(&mut self, directory: &Directory, phase: Phase) -> io::Result<()> {
        let before = self.journal.line();
        self.journal.phase = phase;
        self.identity = self
            .journal
            .record(directory, Some((self.identity, before.as_bytes())))?;
        Ok(())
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
    let unchanged = || rest(directory, MARKDOWN, base) == Rest::Known(old) && is_unchanged(directory, &seen);
    match directory.publish_if(MARKDOWN, CLAIM, false, unchanged) {
        Ok(true) => {}
        Ok(false) => {
            clean(directory, &seen)?;
            return Ok(Some(Refusal::Conflict));
        }
        Err(error) => {
            clean(directory, &seen)?;
            if error.kind() == io::ErrorKind::NotFound {
                return Ok(Some(Refusal::NotFound));
            }
            if error.kind() == io::ErrorKind::AlreadyExists {
                return Ok(Some(Refusal::Conflict));
            }
            return Err(error);
        }
    }
    directory.sync()?;
    seen.advance(directory, Phase::Claimed)?;
    if rest(directory, CLAIM, base) != Rest::Known(old) {
        return Ok(Some(Refusal::Conflict));
    }
    let temporary = seen.journal.temporary();
    let publish = || {
        let mode = write::mode(directory, CLAIM, old)?;
        let Some(new) = write::publish(directory, &temporary, &seen.journal.pending(), text, mode, None)? else {
            return Ok(None);
        };
        let unchanged = || {
            is_unchanged(directory, &seen)
                && rest(directory, CLAIM, base) == Rest::Known(old)
                && rest(directory, &temporary, &seen.journal.new) == Rest::Known(new)
        };
        if !directory.link_if(&temporary, MARKDOWN, unchanged)? {
            // Somebody put a file back. Leave it and the original claim for them, as the other writer does.
            if directory.entry(MARKDOWN)?.is_some() && unchanged() {
                let published = Seen {
                    temporary: Rest::Known(new),
                    journal: seen.journal.clone(),
                    identity: seen.identity,
                };
                clean(directory, &published)?;
            }
            return Ok(None);
        }
        Ok(Some(new))
    };
    let new = match publish() {
        Ok(Some(new)) => new,
        Ok(None) => return Ok(Some(Refusal::Conflict)),
        Err(error) => {
            if is_unchanged(directory, &seen) {
                recover(directory, &Directory::sync)?;
            }
            return Err(error);
        }
    };
    directory.sync()?;
    seen.temporary = Rest::Known(new);
    seen.advance(directory, Phase::Published)?;
    if with_both(directory, &seen, old, (text, new), &Directory::sync)? == Recovery::Blocked {
        return Ok(Some(Refusal::Conflict));
    }
    Ok(None)
}

fn pending(operation: &str) -> String {
    format!(".SKILL.md.ai-usage.{operation}.pending")
}

/// Only the abandoned lock names this scratch file. Never sweep a directory for files with similar names.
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
    fn a_single_failed_change_leaves_a_complete_text() {
        for changes in 0..changes_in_a_save() {
            let place = Place::new();
            let result = moment::refused_after(changes, || place.save());
            let text = place.read_again();
            assert!(text == OLD || text == NEW);
            if matches!(result, Ok(None)) {
                assert_eq!(text, NEW);
            }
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
                let save = move || {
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
                let (_, acted) = moment::meanwhile(changes, save, || place.save());
                if !acted {
                    break;
                }
                if replace {
                    assert_eq!(fs::read(place.path.join(MARKDOWN)).unwrap(), THEIRS, "at {changes}");
                } else if had_name.get() {
                    assert!(contains(&place.path, THEIRS), "at {changes}");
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
}
