//! Two independent processes use the same library and home.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::env;
use std::fs;
use std::io::{Read as _, Write as _};
use std::path::Path;
use std::process::{Command, Stdio};

use ai_usage_platform::clock::Clock;
use ai_usage_skills::digest::Digest;
use ai_usage_skills::library::{Library, MarkdownWrite, Refusal};
use ai_usage_skills::name::SkillName;
use ai_usage_skills::settings::Settings;
use serde_json::json;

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
