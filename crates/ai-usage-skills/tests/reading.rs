//! What a person has to be able to rely on when their Skills are read, beside what the TypeScript code told.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::collections::BTreeMap;
use std::fs::{self, Permissions};
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;

use ai_usage_platform::clock::Clock;
use ai_usage_skills::diagnostic::Diagnostic;
use ai_usage_skills::library::Library;
use ai_usage_skills::name::SkillName;
use ai_usage_skills::project::RuntimeDirectory;
use ai_usage_skills::projection::ProjectionState;
use ai_usage_skills::settings::Settings;
use serde_json::{Value, json};
use tempfile::TempDir;

const WHOLE: &str = "---\ndescription: What it is for\n---\nText\n";

/// A home, a library, a target and a project in a directory of their own.
struct Person {
    root: PathBuf,
    directory: TempDir,
}

impl Person {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let person = Self {
            root: directory.path().canonicalize().unwrap(),
            directory,
        };
        for name in [
            "home",
            "library/skills",
            "target",
            "project/.claude/skills",
            "elsewhere",
        ] {
            fs::create_dir_all(person.at(name)).unwrap();
        }
        person
    }

    fn at(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn text(&self, name: &str) -> String {
        self.at(name).to_str().unwrap().to_owned()
    }

    fn write(&self, name: &str, text: &str) {
        fs::create_dir_all(self.at(name).parent().unwrap()).unwrap();
        fs::write(self.at(name), text).unwrap();
    }

    fn library(&self) -> Library {
        let settings = json!({
            "projectPaths": [self.text("project")],
            "sourceRepoPath": self.text("library"),
            "targets": {
                "mine": {"enabled": true, "kind": "custom", "path": self.text("target"), "scope": "system"},
            },
        });
        self.library_with(settings)
    }

    fn library_with(&self, settings: Value) -> Library {
        let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
        Library::new(settings, &self.text("home"), Clock::from_environment().unwrap()).unwrap()
    }
}

fn name(text: &str) -> SkillName {
    SkillName::parse(text).unwrap()
}

fn codes(diagnostics: &[Diagnostic]) -> Vec<&str> {
    diagnostics.iter().map(|found| found.code).collect()
}

fn pipe(path: &Path) {
    assert!(Command::new("mkfifo").arg(path).status().unwrap().success());
}

#[test]
fn without_a_library_there_is_nothing() {
    let person = Person::new();
    person.write("home/.claude/skills/mine/SKILL.md", WHOLE);
    let library = person.library_with(json!({"projectPaths": []}));
    let snapshot = library.snapshot().unwrap();
    assert!(!snapshot.configured);
    assert!(snapshot.targets.is_empty() && snapshot.unmanaged_entries.is_empty());
    assert_eq!(library.preview().unwrap().actions, []);
    assert!(library.project_inventories(&[]).unwrap().is_empty());
    assert_eq!(
        library.markdown(&name("mine")).unwrap_err().to_string(),
        "skills.sourceRepoPath is required"
    );
}

#[test]
fn a_library_is_read_up_to_five_hundred_entries() {
    let person = Person::new();
    for index in 0..500 {
        person.write(&format!("library/skills/skill-{index}/SKILL.md"), WHOLE);
    }
    let snapshot = person.library().snapshot().unwrap();
    assert_eq!((snapshot.skills.len(), codes(&snapshot.diagnostics)), (500, vec![]));

    person.write("library/skills/README.md", "no Skill");
    let snapshot = person.library().snapshot().unwrap();
    assert!((499..=500).contains(&snapshot.skills.len()));
    assert_eq!(codes(&snapshot.diagnostics), ["SourceSkillLimitExceeded"]);
}

#[test]
fn a_skill_is_read_up_to_two_hundred_entries() {
    let person = Person::new();
    person.write("library/skills/large/SKILL.md", WHOLE);
    for index in 0..198 {
        person.write(&format!("library/skills/large/more/{index}.md"), "word");
    }
    let snapshot = person.library().snapshot().unwrap();
    let [skill] = &snapshot.skills[..] else {
        panic!("one Skill");
    };
    // 1.35 tokens are two.
    assert_eq!((skill.token_count.references, codes(&skill.diagnostics)), (396, vec![]));

    person.write("library/skills/large/more/198.md", "word");
    let snapshot = person.library().snapshot().unwrap();
    assert_eq!(codes(&snapshot.diagnostics), ["SkillFileLimitExceeded"]);
    assert!((396..=398).contains(&snapshot.skills[0].token_count.references));
}

#[test]
fn a_threshold_is_reached_by_the_tokens_that_it_names() {
    let person = Person::new();
    person.write("library/skills/one/SKILL.md", WHOLE);
    let codes_with = |warn: u64, high: u64| {
        let none = json!({"warn": 1000, "high": 1000});
        let thresholds = json!({"skillMd": {"warn": warn, "high": high}, "referenceFile": none, "totalSkill": none});
        let library = person.library_with(json!({
            "sourceRepoPath": person.text("library"),
            "targets": {},
            "tokenThresholds": thresholds,
        }));
        let skill = library.snapshot().unwrap().skills.remove(0);
        let codes: Vec<_> = skill.diagnostics.iter().map(|found| found.code).collect();
        (skill.token_count.skill_md, codes)
    };
    let (tokens, codes) = codes_with(1000, 1000);
    assert!(codes.is_empty());
    assert!(codes_with(tokens + 1, tokens + 2).1.is_empty());
    assert_eq!(codes_with(tokens, tokens + 1).1, ["SkillMarkdownTokenWarning"]);
    assert_eq!(codes_with(1, tokens).1, ["SkillMarkdownTokenHigh"]);
}

#[test]
fn a_project_is_read_up_to_five_hundred_entries() {
    let person = Person::new();
    for index in 0..501 {
        person.write(&format!("project/.claude/skills/skill-{index}/SKILL.md"), WHOLE);
    }
    let inventories = person.library().project_inventories(&[]).unwrap();
    let [project] = &inventories[..] else {
        panic!("one project");
    };
    assert_eq!(project.observations.len(), 500);
    assert_eq!(codes(&project.diagnostics), ["ProjectSkillEntryLimitExceeded"]);
}

#[test]
fn nobody_waits_for_a_pipe() {
    let person = Person::new();
    person.write("library/skills/whole/SKILL.md", WHOLE);
    pipe(&person.at("library/skills/whole/pipe"));
    fs::create_dir(person.at("library/skills/broken")).unwrap();
    pipe(&person.at("library/skills/broken/SKILL.md"));
    pipe(&person.at("target/pipe"));
    fs::create_dir(person.at("library/.skill-tracker")).unwrap();
    pipe(&person.at("library/.skill-tracker/state.json"));
    let snapshot = person.library().snapshot().unwrap();
    let mut codes = codes(&snapshot.diagnostics);
    codes.sort_unstable();
    assert_eq!(
        codes,
        ["InvalidSourceState", "UnreadableSkillMarkdown", "UnsupportedSkillFile"]
    );
    assert!(snapshot.unmanaged_entries.is_empty());
}

#[test]
fn a_project_that_nobody_may_read_does_not_hide_the_others() {
    let person = Person::new();
    let closed = person.at("closed/.claude/skills");
    person.write("closed/.claude/skills/hidden/SKILL.md", WHOLE);
    fs::set_permissions(&closed, Permissions::from_mode(0o000)).unwrap();
    person.write("project/.claude/skills/shown/SKILL.md", WHOLE);
    let inventories = person.library().project_inventories(&[person.text("closed")]);
    fs::set_permissions(&closed, Permissions::from_mode(0o700)).unwrap();
    let inventories = inventories.unwrap();
    let [project, closed] = &inventories[..] else {
        panic!("two projects");
    };
    assert_eq!(project.observations.len(), 1);
    assert!(closed.observations.is_empty());
    assert_eq!(codes(&closed.diagnostics), ["UnreadableProjectSkillDirectory"]);
}

#[test]
fn the_text_of_a_project_is_read_from_its_beginning() {
    let person = Person::new();
    let file = "project/.claude/skills/long/SKILL.md";
    for (more, truncated) in [(0, false), (1, true)] {
        person.write(file, &"é".repeat(32_768 + more));
        let read = person.library().project_markdown(
            &[],
            &person.text("project"),
            RuntimeDirectory::ClaudeProject,
            &name("long"),
        );
        let read = read.unwrap();
        assert_eq!((read.content.len(), read.truncated), (65_536, truncated));
        assert_eq!(read.path, person.text(file));
    }
}

#[test]
fn no_link_leads_out_of_the_library() {
    let person = Person::new();
    for name in ["library/other/one", "elsewhere/one", "library/skills/real"] {
        person.write(&format!("{name}/SKILL.md"), WHOLE);
    }
    for (name, leads_to) in [
        ("within", "library/other/one"),
        ("outside", "elsewhere/one"),
        ("same", "library/skills/real"),
    ] {
        symlink(person.at(leads_to), person.at("library/skills").join(name)).unwrap();
    }
    let library = person.library();
    for skill in ["within", "outside", "none"] {
        let refused = library.markdown(&name(skill)).unwrap_err();
        assert_eq!(refused.to_string(), "skill markdown not found", "{skill}");
    }
    let read = library.markdown(&name("same")).unwrap();
    assert_eq!(
        (read.content.as_str(), read.path),
        (WHOLE, person.text("library/skills/same/SKILL.md"))
    );
    // A link is no Skill of its own.
    let skills = library.snapshot().unwrap().skills;
    assert_eq!(
        skills.iter().map(|skill| skill.name.as_str()).collect::<Vec<_>>(),
        ["real"]
    );
}

/// Behind a link, `..` leads elsewhere than the text of the path says.
#[test]
fn the_skills_and_their_state_come_from_one_directory() {
    let person = Person::new();
    let state = |is_enabled| json!({"version": 1, "skillEnabledByName": {"one": is_enabled}}).to_string();
    person.write("library/skills/one/SKILL.md", WHOLE);
    person.write("library/.skill-tracker/state.json", &state(false));
    person.write("elsewhere/skills/one/SKILL.md", "another text");
    person.write("elsewhere/.skill-tracker/state.json", &state(true));
    fs::create_dir(person.at("elsewhere/child")).unwrap();
    symlink(person.at("elsewhere/child"), person.at("library/hop")).unwrap();
    let library = person.library_with(json!({
        "sourceRepoPath": person.text("library") + "/hop/..",
        "targets": {},
    }));
    let snapshot = library.snapshot().unwrap();
    assert_eq!(codes(&snapshot.diagnostics), Vec::<&str>::new());
    let skill = &snapshot.skills[0];
    assert_eq!(
        (skill.enabled, &skill.path),
        (false, &person.text("library/skills/one"))
    );
    assert_eq!(library.markdown(&name("one")).unwrap().content, WHOLE);
}

#[test]
fn a_project_may_be_a_skill_itself() {
    let person = Person::new();
    person.write("project/SKILL.md", WHOLE);
    fs::create_dir(person.at("project/own")).unwrap();
    symlink("..", person.at("project/own/one")).unwrap();
    fs::remove_dir(person.at("project/.claude/skills")).unwrap();
    symlink("../own", person.at("project/.claude/skills")).unwrap();
    let project = person.text("project");
    let read = person
        .library()
        .project_markdown(&[], &project, RuntimeDirectory::ClaudeProject, &name("one"));
    assert_eq!(read.unwrap().content, WHOLE);
}

#[test]
fn what_stands_for_a_skill_that_is_not_in_use_is_told() {
    let person = Person::new();
    for skill in ["copied", "linked", "missing"] {
        person.write(&format!("library/skills/{skill}/SKILL.md"), WHOLE);
    }
    let state = r#"{"version":1,"skillEnabledByName":{"copied":false,"linked":false,"missing":false}}"#;
    person.write("library/.skill-tracker/state.json", state);
    person.write("target/copied/SKILL.md", WHOLE);
    symlink(person.at("library/skills/linked"), person.at("target/linked")).unwrap();
    let snapshot = person.library().snapshot().unwrap();
    let states: Vec<_> = snapshot
        .projections
        .iter()
        .map(|found| found.projection.state())
        .collect();
    assert_eq!(
        states,
        [
            ProjectionState::DisabledExposed,
            ProjectionState::DisabledExposed,
            ProjectionState::Missing
        ]
    );
    let shown = serde_json::to_value(&snapshot.projections).unwrap();
    assert_eq!(shown[0]["actualPath"], person.text("target/copied"));
    assert_eq!(shown[1]["actualPath"], person.text("library/skills/linked"));
}

/// What says that somebody changed an entry, whatever they changed and whatever they did to hide it.
fn changed_at(root: &Path) -> BTreeMap<PathBuf, (i64, i64)> {
    let mut times = BTreeMap::new();
    let mut directories = vec![root.to_path_buf()];
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(&directory).unwrap() {
            let path = entry.unwrap().path();
            let metadata = path.symlink_metadata().unwrap();
            if metadata.is_dir() {
                directories.push(path.clone());
            }
            times.insert(path, (metadata.ctime(), metadata.ctime_nsec()));
        }
    }
    times
}

fn close_all(root: &Path, mode: u32) {
    for path in changed_at(root).into_keys().rev() {
        let metadata = path.symlink_metadata().unwrap();
        if !metadata.is_symlink() {
            fs::set_permissions(path, Permissions::from_mode(metadata.mode() & 0o500 | mode)).unwrap();
        }
    }
}

#[test]
fn reading_writes_nowhere_but_into_the_skills_of_the_library() {
    let person = Person::new();
    person.write("library/skills/one/SKILL.md", WHOLE);
    person.write("library/skills/one/more/notes.md", "a word");
    person.write(
        "library/.skill-tracker/state.json",
        r#"{"version":1,"skillEnabledByName":{}}"#,
    );
    person.write("project/.claude/skills/own/SKILL.md", WHOLE);
    // What an edit left is finished in the library, and is nobody's business in a project.
    person.write("project/.claude/skills/torn/.SKILL.md.ai-usage.claim", WHOLE);
    person.write("elsewhere/SKILL.md", WHOLE);
    for link in ["target/one", "project/.claude/skills/one"] {
        symlink(person.at("library/skills/one"), person.at(link)).unwrap();
    }
    symlink(person.at("elsewhere"), person.at("project/.claude/skills/far")).unwrap();
    // Whatever is opened for writing fails now, but for the directory of the Skill, where the lock is.
    close_all(&person.root, 0);
    fs::set_permissions(person.at("library/skills/one"), Permissions::from_mode(0o700)).unwrap();
    let before = changed_at(&person.root);

    let library = person.library();
    let snapshot = library.snapshot().unwrap();
    let preview = library.preview().unwrap();
    let markdown = library.markdown(&name("one")).unwrap();
    let inventories = library.project_inventories(&[]).unwrap();
    let project = person.text("project");
    let texts = ["own", "one", "far"].map(|skill| {
        let read = library.project_markdown(&[], &project, RuntimeDirectory::ClaudeProject, &name(skill));
        read.map_or_else(|refused| refused.to_string(), |read| read.content)
    });

    let mut after = changed_at(&person.root);
    close_all(&person.root, 0o200);
    let skill = person.at("library/skills/one");
    after.insert(skill.clone(), before[&skill]);
    assert_eq!(after, before);

    assert_eq!(codes(&snapshot.diagnostics), Vec::<&str>::new());
    assert_eq!(snapshot.projections[0].projection.state(), ProjectionState::Linked);
    assert_eq!(preview.actions, []);
    assert_eq!(markdown.content, WHOLE);
    assert_eq!(texts, [WHOLE, WHOLE, "project skill markdown is not readable"]);
    let found: Vec<_> = inventories[0]
        .observations
        .iter()
        .map(|skill| skill.name.as_str())
        .collect();
    assert_eq!(found, ["far", "one", "own"]);
    drop(person.directory);
}
