//! The Skills of a library: one directory each below its `skills`, with a `SKILL.md` and the files that go with it.

use std::io;

use ai_usage_domain::text_order::TextOrder;
use ai_usage_platform::clock::Clock;
use serde::Serialize;

use crate::diagnostic::{Diagnostic, TokenMeasurement};
use crate::directory::Directory;
use crate::files::{self, Contents};
use crate::lock::{self, LockError};
use crate::markdown::{self, Manifest, Validation};
use crate::name::SkillName;
use crate::path;
use crate::recovery::{self, LOCK, MARKDOWN, Recovery};
use crate::settings::{Threshold, Thresholds};
use crate::state::SourceState;

/// The directory of a library that has the Skills.
pub(crate) const SKILLS: &str = "skills";
/// Whatever is in the directory counts, a Skill or not.
const MOST_SKILLS: usize = 500;
/// Directories count too.
pub(crate) const MOST_FILES: usize = 200;
const MOST_TEXT_BYTES: usize = 200_000;
const DEEPEST: usize = 64;
/// What tools leave there, and nobody reads with the Skill.
const IGNORED: [&str; 6] = [".git", "node_modules", "dist", "build", ".turbo", "styled-system"];

/// About how many tokens a model reads.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenCount {
    pub approximate: bool,
    pub references: u64,
    pub skill_md: u64,
    pub total: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSkill {
    pub description: String,
    pub diagnostics: Vec<Diagnostic>,
    pub enabled: bool,
    pub manifest: Manifest,
    pub name: SkillName,
    pub path: String,
    pub skill_md_path: String,
    pub token_count: TokenCount,
    pub validation_status: Validation,
}

/// Reads all Skills of a library, by name, and says what is wrong with them.
///
/// An edit of a `SKILL.md` that was cut off is finished or taken back first, so this may write to the library.
pub(crate) fn scan(
    library: &str,
    state: &SourceState,
    scanner: &Scanner<'_>,
    clock: &Clock,
) -> (Vec<SourceSkill>, Vec<Diagnostic>) {
    let directory = path::join(library, &[SKILLS]);
    let mut diagnostics = Vec::new();
    let read = (|| -> io::Result<_> {
        // The directory of each Skill is opened from this one, so that what takes the name of one is not written to.
        // It is there, so one that cannot be opened is not a missing one.
        let opened = Directory::at(&path::canonical(&directory)?).map_err(io::Error::other)?;
        let mut skills = Vec::new();
        for (index, entry) in files::entries(&directory)?.enumerate() {
            let entry = entry?;
            if index == MOST_SKILLS {
                let message = "Source skills directory has more entries than the configured scan limit";
                diagnostics.push(Diagnostic::warning("SourceSkillLimitExceeded", message).at(&directory));
                break;
            }
            if !entry.kind.is_dir() {
                continue;
            }
            let skill = path::join(&directory, &[&entry.name]);
            let read = named(&skill).and_then(|name| {
                finish_edit(&opened, &skill, &name, clock)?;
                let is_enabled = state.is_enabled(&name);
                scanner.read(&skill, name, is_enabled)
            });
            match read {
                Ok(skill) => {
                    diagnostics.extend(skill.diagnostics.iter().cloned());
                    skills.push(skill);
                }
                Err(diagnostic) => diagnostics.push(*diagnostic),
            }
        }
        Ok(skills)
    })();
    let mut skills = read.unwrap_or_else(|error| {
        if error.kind() != io::ErrorKind::NotFound {
            let message = "Source skills directory could not be read";
            diagnostics.push(Diagnostic::error("UnreadableSkillsDirectory", message).at(&directory));
        }
        Vec::new()
    });
    skills.sort_by(|left, right| scanner.order.compare(left.name.as_str(), right.name.as_str()));
    (skills, diagnostics)
}

/// The name of the Skill in a directory, which is the one of the directory.
pub(crate) fn named(directory: &str) -> Result<SkillName, Box<Diagnostic>> {
    SkillName::parse(path::last(directory)).map_err(|_| {
        let message = "Skill directory name must be lowercase kebab-case";
        Box::new(Diagnostic::error("InvalidSkillDirectoryName", message).at(directory))
    })
}

fn finish_edit(skills: &Directory, skill: &str, name: &SkillName, clock: &Clock) -> Result<(), Box<Diagnostic>> {
    let markdown = path::join(skill, &[MARKDOWN]);
    let error = |code, message| Box::new(Diagnostic::error(code, message).at(&markdown).of_skill(name));
    match recovered(skills, name, clock) {
        Ok(Recovery::Ready) => Ok(()),
        Ok(Recovery::Blocked) => Err(error(
            "SkillMarkdownRecoveryConflict",
            "SKILL.md has an unresolved crash-recovery conflict",
        )),
        Err(_) => Err(error(
            "UnreadableSkillMarkdown",
            "SKILL.md crash recovery could not be checked",
        )),
    }
}

fn recovered(skills: &Directory, name: &SkillName, clock: &Clock) -> Result<Recovery, LockError> {
    let directory = skills.below(name.as_str())?;
    lock::alone_to_look(&directory, LOCK, clock, |lock| {
        if !recovery::is_needed(&directory)? {
            return Ok(Recovery::Ready);
        }
        lock.sync()?;
        Ok(recovery::recover(&directory, &Directory::sync)?)
    })
}

/// Reads one Skill after the other.
#[derive(Clone, Copy)]
pub(crate) struct Scanner<'a> {
    pub(crate) order: &'a TextOrder,
    pub(crate) thresholds: &'a Thresholds,
}

impl Scanner<'_> {
    /// Reads the Skill in a directory, or says why there is none.
    pub(crate) fn read(&self, directory: &str, name: SkillName, enabled: bool) -> Result<SourceSkill, Box<Diagnostic>> {
        let skill_md_path = path::join(directory, &[MARKDOWN]);
        let refused = |code, message| {
            Err(Box::new(
                Diagnostic::error(code, message).at(&skill_md_path).of_skill(&name),
            ))
        };
        let bytes = match files::read(&skill_md_path, markdown::MOST_BYTES) {
            Contents::Whole { bytes, .. } => bytes,
            Contents::Missing => return refused("MissingSkillMarkdown", "Skill directory is missing SKILL.md"),
            Contents::Longer(_) => return refused("SkillMarkdownTooLarge", "SKILL.md is too large to scan safely"),
            Contents::NoFile | Contents::Unreadable => {
                return refused("UnreadableSkillMarkdown", "SKILL.md must be a readable regular file");
            }
        };
        let text = String::from_utf8_lossy(&bytes);
        let (manifest, mut diagnostics) = markdown::parse(&name, &text);
        let found = Found::below(directory, self.order, &mut |diagnostic| {
            diagnostics.push(diagnostic.of_skill(&name));
        });
        let mut references = 0;
        let mut too_many = Vec::new();
        for file in found.iter().filter(|file| path::last(file) != MARKDOWN) {
            let tokens = match tokens_in(file) {
                Ok(tokens) => tokens,
                Err(diagnostic) => {
                    diagnostics.push(diagnostic.of_skill(&name));
                    continue;
                }
            };
            references += tokens;
            too_many.extend(REFERENCE.checked(tokens, &self.thresholds.reference_file, file, &name));
        }
        let skill_md = markdown::approximate_tokens(&text);
        let total = skill_md + references;
        diagnostics.extend(SKILL_MD.checked(skill_md, &self.thresholds.skill_md, &skill_md_path, &name));
        diagnostics.append(&mut too_many);
        diagnostics.extend(TOTAL.checked(total, &self.thresholds.total_skill, directory, &name));
        Ok(SourceSkill {
            description: manifest.description.clone().unwrap_or_default(),
            validation_status: Validation::of(&diagnostics),
            diagnostics,
            enabled,
            manifest,
            name,
            path: directory.to_owned(),
            skill_md_path,
            token_count: TokenCount {
                approximate: true,
                references,
                skill_md,
                total,
            },
        })
    }
}

/// What the tokens were counted of.
struct Counted {
    high: &'static str,
    high_message: &'static str,
    warning: &'static str,
    warning_message: &'static str,
}

const SKILL_MD: Counted = Counted {
    high: "SkillMarkdownTokenHigh",
    high_message: "SKILL.md token count reached the configured high threshold",
    warning: "SkillMarkdownTokenWarning",
    warning_message: "SKILL.md token count reached the configured warning threshold",
};
const REFERENCE: Counted = Counted {
    high: "SkillReferenceTokenHigh",
    high_message: "Skill reference file token count reached the configured high threshold",
    warning: "SkillReferenceTokenWarning",
    warning_message: "Skill reference file token count reached the configured warning threshold",
};
const TOTAL: Counted = Counted {
    high: "SkillTotalTokenHigh",
    high_message: "Total skill token count reached the configured high threshold",
    warning: "SkillTotalTokenWarning",
    warning_message: "Total skill token count reached the configured warning threshold",
};

impl Counted {
    fn checked(&self, tokens: u64, threshold: &Threshold, path: &str, name: &SkillName) -> Option<Diagnostic> {
        #[expect(clippy::cast_precision_loss, reason = "no Skill has as many tokens")]
        let reaches = |limit: &serde_json::Number| limit.as_f64().is_some_and(|limit| tokens as f64 >= limit);
        let (diagnostic, threshold) = if reaches(&threshold.high) {
            (Diagnostic::error(self.high, self.high_message), &threshold.high)
        } else if reaches(&threshold.warn) {
            (Diagnostic::warning(self.warning, self.warning_message), &threshold.warn)
        } else {
            return None;
        };
        let measurement = TokenMeasurement {
            observed: tokens,
            threshold: threshold.clone(),
            unit: "tokens",
        };
        Some(diagnostic.at(path).of_skill(name).measured(measurement))
    }
}

/// The tokens of a file that goes with a Skill, or why they were not counted.
fn tokens_in(file: &str) -> Result<u64, Box<Diagnostic>> {
    let (code, message) = match files::read(file, MOST_TEXT_BYTES) {
        Contents::Whole { bytes, .. } if bytes.contains(&0) => {
            let message = "Binary skill file was skipped for token counting";
            return Err(Box::new(Diagnostic::info("BinarySkillFileSkipped", message).at(file)));
        }
        Contents::Whole { bytes, .. } => return Ok(markdown::approximate_tokens(&String::from_utf8_lossy(&bytes))),
        Contents::Longer(_) => ("SkillFileTooLarge", "Skill file is too large for token counting"),
        Contents::Missing | Contents::NoFile | Contents::Unreadable => {
            ("UnreadableSkillReferenceFile", "Skill reference file could not be read")
        }
    };
    Err(Box::new(Diagnostic::warning(code, message).at(file)))
}

/// The files of a Skill, itself and below.
#[derive(Default)]
struct Found {
    files: Vec<String>,
    /// Links, pipes and the like.
    others: Vec<String>,
    entries: usize,
    is_too_deep: bool,
}

impl Found {
    /// The files below `directory` by their path. No link is followed.
    fn below(directory: &str, order: &TextOrder, say: &mut dyn FnMut(Diagnostic)) -> Vec<String> {
        let mut found = Self::default();
        let Ok(is_all) = found.visit(directory, 0) else {
            let message = "Skill directory could not be fully scanned";
            say(Diagnostic::warning("UnreadableSkillDirectory", message).at(directory));
            return Vec::new();
        };
        if !is_all {
            let message = "Skill has more files than the configured scan limit";
            say(Diagnostic::warning("SkillFileLimitExceeded", message).at(directory));
        }
        if found.is_too_deep {
            let message = "Skill directory nesting exceeds the scan limit";
            say(Diagnostic::warning("SkillDirectoryDepthExceeded", message).at(directory));
        }
        found.others.sort_by(|left, right| order.compare(left, right));
        for other in &found.others {
            let message = "Skill scanner skipped a non-regular file";
            say(Diagnostic::warning("UnsupportedSkillFile", message).at(other));
        }
        found.files.sort_by(|left, right| order.compare(left, right));
        found.files
    }

    /// Whether everything below was visited, or enough of it.
    fn visit(&mut self, directory: &str, depth: usize) -> io::Result<bool> {
        if depth > DEEPEST {
            self.is_too_deep = true;
            return Ok(true);
        }
        for entry in files::entries(directory)? {
            let entry = entry?;
            if self.entries == MOST_FILES {
                return Ok(false);
            }
            self.entries += 1;
            let path = path::join(directory, &[&entry.name]);
            if entry.kind.is_file() {
                self.files.push(path);
            } else if !entry.kind.is_dir() {
                self.others.push(path);
            } else if !IGNORED.contains(&entry.name.as_str()) && !self.visit(&path, depth + 1)? {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::ffi::OsStr;
    use std::fs;
    use std::os::unix::ffi::OsStrExt as _;
    use std::os::unix::fs::{PermissionsExt as _, symlink};
    use std::path::{Path, PathBuf};
    use std::rc::Rc;

    use tempfile::TempDir;

    use super::*;
    use crate::directory::moment;
    use crate::settings::Settings;

    const CLAIM: &str = ".SKILL.md.ai-usage.claim";

    /// Skills in a library, and others of the same names outside of it. In all of them an edit was cut off.
    struct Place {
        root: PathBuf,
        _directory: TempDir,
    }

    impl Place {
        fn new() -> Self {
            let directory = TempDir::new().unwrap();
            let place = Self {
                root: directory.path().canonicalize().unwrap(),
                _directory: directory,
            };
            for skill in ["library/skills/one", "library/skills/two", "outside/one", "outside/two"] {
                let skill = place.root.join(skill);
                fs::create_dir_all(&skill).unwrap();
                fs::write(skill.join(MARKDOWN), "text").unwrap();
                fs::hard_link(skill.join(MARKDOWN), skill.join(CLAIM)).unwrap();
            }
            place
        }

        fn names(&self, directory: &str) -> Vec<String> {
            let entries = fs::read_dir(self.root.join(directory)).unwrap();
            let names = entries.map(|entry| entry.unwrap().file_name().into_string().unwrap());
            let mut names: Vec<_> = names.collect();
            names.sort();
            names
        }
    }

    fn clock() -> Clock {
        Clock::from_environment().unwrap()
    }

    /// Links to the Skills outside take the names of those in the library, which are somewhere else then.
    fn lead_outside(root: &Path) {
        for name in ["one", "two"] {
            let skill = root.join("library/skills").join(name);
            fs::rename(&skill, root.join(format!("moved-{name}"))).unwrap();
            symlink(root.join("outside").join(name), skill).unwrap();
        }
    }

    #[test]
    fn a_link_that_took_the_name_of_a_skill_is_not_followed() {
        let place = Place::new();
        let skills = Directory::at(place.root.join("library/skills").to_str().unwrap()).unwrap();
        lead_outside(&place.root);
        let name = SkillName::parse("one").unwrap();
        assert!(recovered(&skills, &name, &clock()).is_err());
        assert_eq!(place.names("outside/one"), [CLAIM, MARKDOWN]);
    }

    /// It was there when it was looked for, so nobody is told that there are no Skills.
    #[test]
    fn a_library_that_cannot_be_opened_is_not_taken_for_an_empty_one() {
        let place = Place::new();
        let (order, settings) = (TextOrder::new().unwrap(), Settings::default());
        let scanner = Scanner {
            order: &order,
            thresholds: settings.thresholds(),
        };
        let odd = place.root.join(OsStr::from_bytes(b"biblioth\xe8que"));
        // APFS refuses non-UTF-8 names. Exercise the same failure to open an existing directory there.
        let odd = if cfg!(target_os = "macos") {
            place.root.join("closed")
        } else {
            odd
        };
        fs::create_dir(&odd).unwrap();
        fs::rename(place.root.join("library"), odd.join("library")).unwrap();
        if cfg!(target_os = "macos") {
            fs::set_permissions(odd.join("library/skills"), fs::Permissions::from_mode(0o000)).unwrap();
        }
        let link = place.root.join("link");
        symlink(odd.join("library"), &link).unwrap();
        let (skills, diagnostics) = scan(link.to_str().unwrap(), &SourceState::default(), &scanner, &clock());
        if cfg!(target_os = "macos") {
            fs::set_permissions(odd.join("library/skills"), fs::Permissions::from_mode(0o700)).unwrap();
        }
        let codes: Vec<_> = diagnostics.iter().map(|found| found.code).collect();
        assert_eq!((skills.len(), &codes[..]), (0, &["UnreadableSkillsDirectory"][..]));
    }

    /// The first changes are the lock and its line. The lock has to last before anything of an edit goes.
    #[test]
    fn a_lock_lasts_before_an_edit_is_finished() {
        let place = Place::new();
        let skills = || Directory::at(place.root.join("library/skills").to_str().unwrap()).unwrap();
        let one = SkillName::parse("one").unwrap();
        // What an edit left may appear after the Skill was found, and right before the lock is there.
        fs::remove_file(place.root.join("library/skills/one").join(CLAIM)).unwrap();
        let made_in_all = Rc::new(Cell::new(0));
        for is_refused in [true, false] {
            let skill = place.root.join("library/skills/one");
            let changes = Rc::clone(&made_in_all);
            let act = move |made| {
                changes.set(made + 1);
                if made == 0 {
                    fs::hard_link(skill.join(MARKDOWN), skill.join(CLAIM))?;
                }
                if made == 2 && is_refused {
                    return Err(io::Error::other("the disk is full"));
                }
                Ok(())
            };
            let recovered = moment::before_each(act, || recovered(&skills(), &one, &clock()));
            if is_refused {
                assert!(matches!(recovered, Err(LockError::Io(_))));
                assert_eq!(place.names("library/skills/one"), [CLAIM, MARKDOWN]);
                fs::remove_file(place.root.join("library/skills/one").join(CLAIM)).unwrap();
            } else {
                assert!(matches!(recovered, Ok(Recovery::Ready)));
                assert_eq!(place.names("library/skills/one"), [MARKDOWN]);
                // The lock is made, signed and synced, the directory is synced, and the claim and the lock go.
                assert_eq!(made_in_all.get(), 6);
            }
        }
        // With nothing left, the lock is made, signed and taken away, and nobody waits for the disk.
        let changes = Rc::clone(&made_in_all);
        let act = move |before| {
            changes.set(before + 1);
            Ok(())
        };
        let recovered = moment::before_each(act, || recovered(&skills(), &one, &clock()));
        assert!(matches!(recovered, Ok(Recovery::Ready)));
        assert_eq!(made_in_all.get(), 3);
    }

    #[test]
    fn a_link_that_takes_the_place_of_all_skills_is_not_followed() {
        let place = Place::new();
        let (order, settings) = (TextOrder::new().unwrap(), Settings::default());
        let scanner = Scanner {
            order: &order,
            thresholds: settings.thresholds(),
        };
        let library = place.root.join("library");
        let root = place.root.clone();
        let replace = move || {
            fs::rename(root.join("library/skills"), root.join("moved")).unwrap();
            symlink(root.join("outside"), root.join("library/skills")).unwrap();
        };
        let read = || {
            let state = SourceState::default();
            scan(library.to_str().unwrap(), &state, &scanner, &clock())
        };
        let (_, has_acted) = moment::meanwhile(0, replace, read);
        assert!(has_acted);
        for name in ["one", "two"] {
            assert_eq!(place.names(&format!("outside/{name}")), [CLAIM, MARKDOWN]);
            assert_eq!(place.names(&format!("moved/{name}")), [MARKDOWN]);
        }
    }

    #[test]
    fn nothing_outside_of_the_library_is_written_while_it_is_read() {
        let place = Place::new();
        let (order, settings) = (TextOrder::new().unwrap(), Settings::default());
        let scanner = Scanner {
            order: &order,
            thresholds: settings.thresholds(),
        };
        let library = place.root.join("library");
        let root = place.root.clone();
        let read = || {
            let state = SourceState::default();
            scan(library.to_str().unwrap(), &state, &scanner, &clock())
        };
        // One of them is open at its first change, and the other one is still to come.
        let (_, has_acted) = moment::meanwhile(0, move || lead_outside(&root), read);
        assert!(has_acted);
        for outside in ["outside/one", "outside/two"] {
            assert_eq!(place.names(outside), [CLAIM, MARKDOWN]);
        }
        let mut finished = ["moved-one", "moved-two"].map(|moved| place.names(moved));
        finished.sort();
        assert_eq!(finished, [vec![CLAIM, MARKDOWN], vec![MARKDOWN]]);
    }
}
