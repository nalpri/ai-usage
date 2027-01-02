//! Which Skills of the library are in use, as a file of the library itself says it.

use std::io;

use ai_usage_domain::json_input;
use ai_usage_platform::clock::Clock;
use indexmap::IndexMap;
use rustix::fs::{FileType, Mode};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::diagnostic::Diagnostic;
use crate::directory::Directory;
use crate::files::{Contents, is_first_version, kind_of};
use crate::library::SkillsError;
use crate::name::SkillName;
use crate::path;
use crate::{lock, write};

const LOCK: &str = "state.json.ai-usage.lock";
const DIRECTORY: &str = ".skill-tracker";
const FILE: &str = "state.json";
const MOST_BYTES: usize = 1_048_576;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceState {
    version: u8,
    skill_enabled_by_name: IndexMap<SkillName, bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skill_origin_by_name: Option<IndexMap<SkillName, String>>,
}

impl Default for SourceState {
    fn default() -> Self {
        Self {
            version: 1,
            skill_enabled_by_name: IndexMap::new(),
            skill_origin_by_name: None,
        }
    }
}

impl SourceState {
    /// A Skill is in use until somebody says otherwise.
    pub fn is_enabled(&self, name: &SkillName) -> bool {
        self.skill_enabled_by_name.get(name).copied().unwrap_or(true)
    }

    /// Reads the document, and says what of it was left out. One wrong entry says that nothing of it can be relied on.
    fn parse(document: &Value, file: &str) -> Option<(Self, Vec<Diagnostic>)> {
        if !is_first_version(document) {
            return None;
        }
        let enabled = document.get("skillEnabledByName")?.as_object()?;
        let enabled = json_input::in_order(enabled)
            .into_iter()
            .map(|(name, enabled)| Some((SkillName::parse(name).ok()?, enabled.as_bool()?)))
            .collect::<Option<_>>()?;
        let mut diagnostics = Vec::new();
        let origins = match document.get("skillOriginByName") {
            None => None,
            Some(Value::Object(origins)) => Some(origins_in(origins, file, &mut diagnostics)),
            Some(_) => {
                let message = "Source skill origins must be string values";
                diagnostics.push(Diagnostic::warning("InvalidSkillOriginMetadata", message).at(file));
                None
            }
        };
        let state = Self {
            version: 1,
            skill_enabled_by_name: enabled,
            skill_origin_by_name: origins,
        };
        Some((state, diagnostics))
    }
}

/// Where a Skill came from changes nothing here, so one that is wrong is left out by itself.
fn origins_in(
    origins: &Map<String, Value>,
    file: &str,
    diagnostics: &mut Vec<Diagnostic>,
) -> IndexMap<SkillName, String> {
    let mut read = IndexMap::new();
    for (name, origin) in json_input::in_order(origins) {
        let name = SkillName::parse(name).ok();
        if let (Some(name), Some(origin)) = (&name, origin.as_str()) {
            read.insert(name.clone(), origin.to_owned());
            continue;
        }
        let message = "Dropped invalid source skill origin metadata";
        diagnostics.push(Diagnostic {
            skill_name: name,
            ..Diagnostic::warning("InvalidSkillOriginMetadata", message).at(file)
        });
    }
    read
}

/// Why the file says nothing.
enum Refusal {
    /// It is not there, so nobody said anything yet.
    Missing,
    Unreadable,
    OfAnotherVersion,
}

impl From<io::Error> for Refusal {
    fn from(error: io::Error) -> Self {
        if error.kind() == io::ErrorKind::NotFound {
            Self::Missing
        } else {
            Self::Unreadable
        }
    }
}

/// The state of a library, and what is wrong with it. An error there means that the state is not known.
pub(crate) fn load(library: &str) -> (SourceState, Vec<Diagnostic>) {
    let message = match read(library) {
        Ok(read) => return read,
        Err(Refusal::Missing) => return (SourceState::default(), Vec::new()),
        Err(Refusal::Unreadable) => "Source skill state must be readable JSON",
        Err(Refusal::OfAnotherVersion) => "Source skill state must be JSON version 1",
    };
    let file = path::join(library, &[DIRECTORY, FILE]);
    let diagnostic = Diagnostic::error("InvalidSourceState", message).at(&file);
    (SourceState::default(), vec![diagnostic])
}

fn read(library: &str) -> Result<(SourceState, Vec<Diagnostic>), Refusal> {
    let library = path::canonical(library)?;
    let bytes = match Directory::at(&library)?.below(DIRECTORY)?.read(FILE, MOST_BYTES) {
        Contents::Whole { bytes, .. } => bytes,
        Contents::Missing => return Err(Refusal::Missing),
        Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => return Err(Refusal::Unreadable),
    };
    let document = json_input::from_str(&String::from_utf8_lossy(&bytes)).map_err(|_| Refusal::Unreadable)?;
    let file = path::join(&library, &[DIRECTORY, FILE]);
    SourceState::parse(&document, &file).ok_or(Refusal::OfAnotherVersion)
}

/// The lock belongs to the tracker, even for the first switch. Reopen it after waiting to catch a move.
fn locked<T>(
    library: &str,
    clock: &Clock,
    work: impl FnOnce(&Directory) -> Result<T, SkillsError>,
) -> Result<T, SkillsError> {
    let root = Directory::at(&path::canonical(library)?)?;
    if let Some(stat) = root.entry(DIRECTORY)? {
        if kind_of(&stat) == FileType::Symlink {
            return Err(SkillsError::TrackerLink);
        }
        if kind_of(&stat) != FileType::Directory {
            return Err(SkillsError::NoTracker);
        }
    }
    let tracker = root.ensure(DIRECTORY, Mode::RWXU)?;
    let check = || {
        if let Some(stat) = tracker.entry(FILE)? {
            if kind_of(&stat) == FileType::Symlink {
                return Err(SkillsError::StateLink);
            }
            if kind_of(&stat) != FileType::RegularFile {
                return Err(SkillsError::NoStateFile);
            }
        }
        Ok(())
    };
    check()?;
    lock::alone(&tracker, LOCK, clock, || {
        let current = Directory::at(&path::canonical(library)?)?.below(DIRECTORY)?;
        // A new tracker at the same path has a different lock.
        if current.identity()? != tracker.identity()? {
            return Err(SkillsError::TrackerChanged);
        }
        check()?;
        work(&tracker)
    })
}

/// The document that may be changed. As on a read, only known fields and well-formed origins survive.
fn current(contents: &Contents) -> Option<SourceState> {
    match contents {
        Contents::Missing => Some(SourceState::default()),
        Contents::Whole { bytes, .. } => {
            let document = json_input::from_str(&String::from_utf8_lossy(bytes)).ok()?;
            SourceState::parse(&document, FILE).map(|(state, _)| state)
        }
        Contents::Longer(_) | Contents::NoFile | Contents::Unreadable => None,
    }
}

pub(crate) fn set_enabled(library: &str, clock: &Clock, name: &SkillName, enabled: bool) -> Result<(), SkillsError> {
    locked(library, clock, |tracker| {
        let contents = tracker.read(FILE, MOST_BYTES);
        if matches!(contents, Contents::Longer(_)) {
            return Err(SkillsError::StateTooLarge);
        }
        let mut state = current(&contents).ok_or(SkillsError::CannotUpdate)?;
        state.skill_enabled_by_name.insert(name.clone(), enabled);
        let mut text = serde_json::to_vec_pretty(&state).map_err(io::Error::other)?;
        text.push(b'\n');
        if text.len() > MOST_BYTES {
            return Err(SkillsError::StateTooLarge);
        }
        let (mode, previous) = if let Contents::Whole { bytes, identity } = &contents {
            (
                write::mode(tracker, FILE, *identity)?,
                Some((*identity, bytes.as_slice())),
            )
        } else {
            (Mode::RUSR | Mode::WUSR, None)
        };
        let temporary = format!(".{FILE}.{}.tmp", uuid::Uuid::new_v4());
        write::publish(tracker, FILE, &temporary, &text, mode, previous)?.ok_or(SkillsError::StateChanged)?;
        tracker.sync()?;
        Ok(())
    })
}

/// No switch can change while its projections are being changed.
pub(crate) fn while_locked(
    library: &str,
    clock: &Clock,
    work: impl FnOnce(&SourceState) -> Result<(), SkillsError>,
) -> Result<(), SkillsError> {
    locked(library, clock, |tracker| {
        let state = current(&tracker.read(FILE, MOST_BYTES)).ok_or(SkillsError::CannotReconcile)?;
        work(&state)
    })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::Path;

    use serde_json::json;

    use super::*;

    struct Library(tempfile::TempDir);

    impl Library {
        fn with(state: &str) -> Self {
            let library = Self(tempfile::tempdir().unwrap());
            fs::create_dir(library.path().join(DIRECTORY)).unwrap();
            fs::write(library.file(), state).unwrap();
            library
        }

        fn path(&self) -> &Path {
            self.0.path()
        }

        fn file(&self) -> std::path::PathBuf {
            self.path().join(DIRECTORY).join(FILE)
        }

        fn load(&self) -> (SourceState, Vec<(&'static str, String)>) {
            let (state, diagnostics) = load(self.path().to_str().unwrap());
            let said = |found: Diagnostic| (found.code, found.message.into_owned());
            (state, diagnostics.into_iter().map(said).collect())
        }
    }

    fn name(text: &str) -> SkillName {
        SkillName::parse(text).unwrap()
    }

    #[test]
    fn a_skill_is_in_use_until_somebody_says_otherwise() {
        let library = Library::with(r#"{"version":1,"skillEnabledByName":{"off":false,"on":true}}"#);
        let (state, diagnostics) = library.load();
        assert_eq!(diagnostics, []);
        let shown = ["off", "on", "new"].map(|skill| state.is_enabled(&name(skill)));
        assert_eq!(shown, [false, true, true]);
    }

    #[test]
    fn a_library_without_a_state_has_an_empty_one() {
        let library = tempfile::tempdir().unwrap();
        let path = library.path().to_str().unwrap();
        assert_eq!(load(path), (SourceState::default(), Vec::new()));
        assert_eq!(load(&format!("{path}/none")), (SourceState::default(), Vec::new()));
        fs::create_dir(library.path().join(DIRECTORY)).unwrap();
        assert_eq!(load(path), (SourceState::default(), Vec::new()));
    }

    #[test]
    fn a_state_that_cannot_be_relied_on_is_said_and_not_used() {
        for (state, message) in [
            ("not json", "Source skill state must be readable JSON"),
            ("\u{feff}{}", "Source skill state must be readable JSON"),
            ("[]", "Source skill state must be JSON version 1"),
            (
                r#"{"version":2,"skillEnabledByName":{}}"#,
                "Source skill state must be JSON version 1",
            ),
            (r#"{"version":1}"#, "Source skill state must be JSON version 1"),
            (
                r#"{"version":1,"skillEnabledByName":{"off":false,"a b":true}}"#,
                "Source skill state must be JSON version 1",
            ),
            (
                r#"{"version":1,"skillEnabledByName":{"off":false,"on":"yes"}}"#,
                "Source skill state must be JSON version 1",
            ),
        ] {
            let expected = vec![("InvalidSourceState", message.to_owned())];
            assert_eq!(
                Library::with(state).load(),
                (SourceState::default(), expected),
                "{state}"
            );
        }
        let long = format!(r#"{{"version":1,"skillEnabledByName":{{}}}}{}"#, " ".repeat(MOST_BYTES));
        assert_eq!(Library::with(&long).load().1.len(), 1);
    }

    #[test]
    fn an_origin_that_is_no_text_is_left_out_by_itself() {
        let library = Library::with(
            r#"{"version":1,"skillEnabledByName":{"off":false},"skillOriginByName":{"off":"here","on":3,"A":"there"}}"#,
        );
        let (state, diagnostics) = library.load();
        let shown = serde_json::to_value(&state).unwrap();
        assert_eq!(
            shown,
            json!({"version": 1, "skillEnabledByName": {"off": false}, "skillOriginByName": {"off": "here"}})
        );
        assert_eq!(diagnostics.len(), 2);

        let library = Library::with(r#"{"version":1,"skillEnabledByName":{"off":false},"skillOriginByName":[]}"#);
        let (state, diagnostics) = library.load();
        assert!(!state.is_enabled(&name("off")));
        assert_eq!(diagnostics.len(), 1);
    }

    #[test]
    fn an_origin_is_told_where_the_library_is_and_in_the_order_of_javascript() {
        let library = Library::with(r#"{"version":1,"skillEnabledByName":{},"skillOriginByName":{"on":3,"1":"here"}}"#);
        let elsewhere = tempfile::tempdir().unwrap();
        let link = elsewhere.path().join("link");
        symlink(library.path(), &link).unwrap();
        let (_, diagnostics) = load(link.to_str().unwrap());
        // A name that is a number comes first, wherever it stands.
        let names: Vec<_> = diagnostics.iter().map(|found| found.skill_name.clone()).collect();
        assert_eq!(names, [None, Some(name("on"))]);
        let file = library.file().canonicalize().unwrap();
        for found in diagnostics {
            assert_eq!(found.path.as_deref(), file.to_str());
        }

        fs::write(library.file(), "[]").unwrap();
        let (_, diagnostics) = load(link.to_str().unwrap());
        let file = link.join(DIRECTORY).join(FILE);
        assert_eq!(diagnostics[0].path.as_deref(), file.to_str());
    }

    #[test]
    fn origins_that_are_null_are_wrong_and_a_version_is_a_number() {
        let state = r#"{"version":1.0,"skillEnabledByName":{"off":false},"skillOriginByName":null}"#;
        let (state, diagnostics) = Library::with(state).load();
        assert!(!state.is_enabled(&name("off")));
        assert_eq!(diagnostics.len(), 1, "{diagnostics:?}");
        assert_eq!(diagnostics[0].0, "InvalidSkillOriginMetadata");
    }

    #[test]
    fn a_state_is_read_up_to_its_limit() {
        let state = r#"{"version":1,"skillEnabledByName":{"off":false}}"#;
        let (state, diagnostics) = Library::with(&(state.to_owned() + &" ".repeat(1_048_576 - state.len()))).load();
        assert_eq!((state.is_enabled(&name("off")), diagnostics.len()), (false, 0));
    }

    #[test]
    fn no_link_leads_to_a_state() {
        let elsewhere = Library::with(r#"{"version":1,"skillEnabledByName":{"off":false}}"#);
        let expected = vec![(
            "InvalidSourceState",
            "Source skill state must be readable JSON".to_owned(),
        )];

        let library = Library(tempfile::tempdir().unwrap());
        symlink(elsewhere.path().join(DIRECTORY), library.path().join(DIRECTORY)).unwrap();
        assert_eq!(library.load(), (SourceState::default(), expected.clone()));

        let library = Library(tempfile::tempdir().unwrap());
        fs::rename(elsewhere.path().join(DIRECTORY), library.path().join("within")).unwrap();
        symlink("within", library.path().join(DIRECTORY)).unwrap();
        assert_eq!(library.load(), (SourceState::default(), expected.clone()));

        let elsewhere = Library::with(r#"{"version":1,"skillEnabledByName":{"off":false}}"#);
        let library = Library(tempfile::tempdir().unwrap());
        fs::create_dir(library.path().join(DIRECTORY)).unwrap();
        symlink(elsewhere.file(), library.file()).unwrap();
        assert_eq!(library.load(), (SourceState::default(), expected));
    }

    #[test]
    fn a_new_state_file_appearing_at_any_step_survives() {
        use crate::directory::moment;

        const OLD: &str = r#"{"version":1,"skillEnabledByName":{}}"#;
        for change in 0.. {
            let library = Library::with(OLD);
            let path = library.file();
            let published = std::rc::Rc::new(std::cell::Cell::new(false));
            let changed = published.clone();
            let replace = move || {
                changed.set(fs::read_to_string(&path).unwrap() != OLD);
                let other = path.with_extension("other");
                fs::write(&other, "theirs").unwrap();
                fs::rename(other, path).unwrap();
            };
            let clock = Clock::from_environment().unwrap();
            let save = || set_enabled(library.path().to_str().unwrap(), &clock, &name("one"), false);
            let (result, acted) = moment::meanwhile(change, replace, save);
            if !acted {
                result.unwrap();
                assert!(!library.load().0.is_enabled(&name("one")));
                break;
            }
            if published.get() {
                result.unwrap();
            } else if change < 3 {
                // Creating, signing and syncing the lock precede the first read.
                assert!(
                    matches!(result, Err(SkillsError::CannotUpdate)),
                    "at {change}: {result:?}"
                );
            } else {
                assert!(
                    matches!(result, Err(SkillsError::StateChanged)),
                    "at {change}: {result:?}"
                );
            }
            assert_eq!(fs::read_to_string(library.file()).unwrap(), "theirs", "change {change}");
        }
    }

    #[test]
    fn a_killed_switch_leaves_either_complete_version() {
        use crate::directory::moment;

        const OLD: &str = r#"{"version":1,"skillEnabledByName":{"off":false}}"#;
        for change in 0.. {
            let library = Library::with(OLD);
            let clock = Clock::from_environment().unwrap();
            let save = || set_enabled(library.path().to_str().unwrap(), &clock, &name("one"), false);
            let result = moment::killed_after(change, save);
            let (state, diagnostics) = library.load();
            assert!(diagnostics.is_empty() && !state.is_enabled(&name("off")));
            if result.is_ok() {
                assert!(!state.is_enabled(&name("one")));
                break;
            }
            if state.is_enabled(&name("one")) {
                assert_eq!(fs::read_to_string(library.file()).unwrap(), OLD);
            }
        }
    }

    #[test]
    fn a_switch_cannot_make_the_state_too_large_for_the_next_reader() {
        let origin = "a".repeat(MOST_BYTES - 84);
        let text = format!(r#"{{"version":1,"skillEnabledByName":{{}},"skillOriginByName":{{"one":"{origin}"}}}}"#);
        let library = Library::with(&text);
        assert!(library.load().1.is_empty());
        let clock = Clock::from_environment().unwrap();
        let result = set_enabled(library.path().to_str().unwrap(), &clock, &name("one"), false);
        assert!(matches!(result, Err(SkillsError::StateTooLarge)));
        assert_eq!(fs::read_to_string(library.file()).unwrap(), text);
    }

    #[test]
    fn updating_requires_the_same_tracker_and_a_readable_version_one_file() {
        let clock = Clock::from_environment().unwrap();
        let change = |library: &Library| set_enabled(library.path().to_str().unwrap(), &clock, &name("one"), false);
        for text in ["", "{", r#"{"version":2,"skillEnabledByName":{}}"#] {
            let library = Library::with(text);
            assert!(matches!(change(&library), Err(SkillsError::CannotUpdate)));
            assert_eq!(fs::read_to_string(library.file()).unwrap(), text);
        }
        use std::os::unix::fs::PermissionsExt as _;
        let library = Library::with(r#"{"version":1,"skillEnabledByName":{}}"#);
        fs::set_permissions(library.file(), fs::Permissions::from_mode(0o000)).unwrap();
        assert!(matches!(change(&library), Err(SkillsError::CannotUpdate)));
        fs::set_permissions(library.file(), fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(
            fs::read_to_string(library.file()).unwrap(),
            r#"{"version":1,"skillEnabledByName":{}}"#
        );

        let library = Library::with(&"x".repeat(MOST_BYTES + 1));
        assert!(matches!(change(&library), Err(SkillsError::StateTooLarge)));
        fs::remove_file(library.file()).unwrap();
        fs::create_dir(library.file()).unwrap();
        assert!(matches!(change(&library), Err(SkillsError::NoStateFile)));
        let library = Library(tempfile::tempdir().unwrap());
        fs::write(library.path().join(DIRECTORY), "keep").unwrap();
        assert!(matches!(change(&library), Err(SkillsError::NoTracker)));

        let library = Library::with("original");
        let tracker = library.path().join(DIRECTORY);
        let moved = library.path().join("moved");
        let old = moved.clone();
        let swap = move |_| {
            if tracker.join(LOCK).exists() {
                fs::rename(&tracker, &old)?;
                fs::create_dir(&tracker)?;
                fs::write(tracker.join(FILE), "replacement")?;
            }
            Ok(())
        };
        let result = crate::directory::moment::before_each(swap, || change(&library));
        assert!(matches!(result, Err(SkillsError::TrackerChanged)));
        assert_eq!(fs::read_to_string(library.file()).unwrap(), "replacement");
        assert_eq!(fs::read_to_string(moved.join(FILE)).unwrap(), "original");
    }
}
