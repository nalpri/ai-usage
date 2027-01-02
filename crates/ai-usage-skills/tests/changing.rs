//! Somebody else changes the library, the home or the settings at the same time.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::env;
use std::fs;
use std::io::{ErrorKind, Read as _, Write as _};
use std::path::Path;
use std::process::{Command, Stdio};

use ai_usage_platform::clock::Clock;
use ai_usage_skills::digest::Digest;
use ai_usage_skills::library::{Library, MarkdownWrite, Refusal, SkillsError};
use ai_usage_skills::name::SkillName;
use ai_usage_skills::settings::Settings;
use serde_json::{Map, Value, json};

fn library(home: &Path) -> Library {
    let settings = json!({
        "sourceRepoPath": home.join("library"),
        "targets": {"tool": {"enabled": true, "kind": "custom", "path": home.join("tool/deep"), "scope": "system"}},
    });
    let settings = Settings::new(serde_json::from_value(settings).unwrap()).unwrap();
    Library::new(settings, home.to_str().unwrap(), Clock::from_environment().unwrap()).unwrap()
}

fn name(text: &str) -> SkillName {
    SkillName::parse(text).unwrap()
}

/// The library with one Skill, `one`, and with these targets.
fn small(home: &Path, targets: &[&str]) -> Settings {
    let target = |id: &&str| {
        let path = home.join(id);
        let target = json!({ "enabled": true, "kind": "custom", "path": path, "scope": "system" });
        ((*id).to_owned(), target)
    };
    let targets: Map<String, Value> = targets.iter().map(target).collect();
    let settings = json!({ "sourceRepoPath": home.join("library"), "targets": targets });
    Settings::new(serde_json::from_value(settings).unwrap()).unwrap()
}

/// Somebody saves other settings while a change waits for its turn.
#[test]
fn a_change_ends_by_the_settings_that_are_there_by_then() {
    let place = tempfile::tempdir().unwrap();
    let home = place.path().canonicalize().unwrap();
    let skill = home.join("library/skills/one");
    let links = ["first", "second"].map(|target| home.join(target).join("one"));
    let are_there = || links.each_ref().map(|link| link.symlink_metadata().is_ok());
    for directory in [&skill, &home.join("first"), &home.join("second")] {
        fs::create_dir_all(directory).unwrap();
    }
    fs::write(skill.join("SKILL.md"), "old").unwrap();
    let clock = Clock::from_environment().unwrap();
    let library = || Library::new(small(&home, &["first", "second"]), home.to_str().unwrap(), clock).unwrap();
    library().reconcile_all().unwrap();
    assert_eq!(are_there(), [true, true]);

    let by_then = small(&home, &["second"]);
    let document = by_then.document().clone();
    let changing = library().reading_again(move || Ok(by_then.clone()));
    let one = name("one");
    assert_eq!(changing.create_target("first").unwrap().config, document);
    let written = changing.write_markdown(&one, &Digest::of(b"old"), "new").unwrap();
    assert!(matches!(written, MarkdownWrite::Saved { snapshot, .. } if snapshot.config == document));
    assert_eq!(changing.toggle_skill(&one, true).unwrap().snapshot.config, document);
    // The first directory is none of the library any more, so nothing in it goes.
    assert_eq!(changing.toggle_skill(&one, false).unwrap().snapshot.config, document);
    assert_eq!(are_there(), [true, false]);

    // Without settings that anybody can read nothing is told, and yet the change was made.
    let unread = library().reading_again(|| Err(ErrorKind::InvalidData.into()));
    assert!(matches!(unread.toggle_skill(&one, true), Err(SkillsError::Io(_))));
    assert!(library().snapshot().unwrap().source_state.is_enabled(&one));
}

#[test]
fn two_processes_share_the_skill_the_switches_and_the_target() {
    const CHILD: &str = "AI_USAGE_SKILLS_TEST_CHILD";
    let Some(who) = env::var_os(CHILD) else {
        let place = tempfile::tempdir().unwrap();
        let home = place.path().canonicalize().unwrap();
        for skill in ["first", "second", "shared"] {
            let at = home.join("library/skills").join(skill);
            fs::create_dir_all(&at).unwrap();
            fs::write(at.join("SKILL.md"), "old").unwrap();
        }
        let mut children = ["first", "second"].map(|who| {
            Command::new(env::current_exe().unwrap())
                .args(["--exact", "two_processes_share_the_skill_the_switches_and_the_target"])
                .env(CHILD, who)
                .env("HOME", &home)
                .current_dir(&home)
                .stdin(Stdio::piped())
                .spawn()
                .unwrap()
        });
        for child in &mut children {
            child.stdin.take().unwrap().write_all(b"x").unwrap();
        }
        for child in &mut children {
            assert!(child.wait().unwrap().success());
        }
        let snapshot = library(&home).snapshot().unwrap();
        let saved = fs::read_to_string(home.join("library/skills/shared/SKILL.md")).unwrap();
        assert!(matches!(saved.as_str(), "first" | "second"));
        for who in ["first", "second"] {
            assert_eq!(home.join(format!("saved-{who}")).exists(), saved == who);
            assert!(!snapshot.source_state.is_enabled(&name(&format!("{who}-off"))));
            let link = home.join("tool/deep").join(who);
            assert_eq!(fs::read_link(link).unwrap(), home.join("library/skills").join(who));
        }
        let locks = home.join(".config/ai-usage/skills-projection-locks");
        assert_eq!(fs::read_dir(locks).unwrap().count(), 0);
        return;
    };
    let who = who.to_str().unwrap();
    let home = env::current_dir().unwrap();
    let library = library(&home);
    std::io::stdin().read_exact(&mut [0]).unwrap();
    match library
        .write_markdown(&name("shared"), &Digest::of(b"old"), who)
        .unwrap()
    {
        MarkdownWrite::Saved { .. } => fs::write(home.join(format!("saved-{who}")), "").unwrap(),
        MarkdownWrite::Refused { reason } => assert_eq!(reason, Refusal::Conflict),
    }
    library.create_target("tool").unwrap();
    library.toggle_skill(&name(&format!("{who}-off")), false).unwrap();
    library.reconcile_skill(&name(who)).unwrap();
}
