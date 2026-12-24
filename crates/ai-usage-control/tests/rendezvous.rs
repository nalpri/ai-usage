//! Which files lead a client to an engine, and which are refused before anything of them is believed.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::Duration;

use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::error::Refusal;
use ai_usage_control::identity::TargetId;
use ai_usage_control::rendezvous::{Rendezvous, RendezvousError, stale_owner};
use serde_json::{Value, json};
use support::{INSTANCE, private_directory, target, write_private};
use tempfile::TempDir;

const TOKEN: &str = "fixture-token-with-at-least-thirty-two-bytes";

fn document() -> Value {
    json!({
        "instanceId": INSTANCE,
        "port": 41321,
        "protocolVersion": 5,
        "targetId": "a".repeat(64),
        "token": TOKEN,
    })
}

fn with(member: &str, value: Value) -> Value {
    let mut document = document();
    document[member] = value;
    document
}

fn published(text: &str) -> (TempDir, PathBuf) {
    let directory = private_directory();
    let path = directory.path().join("rendezvous.json");
    write_private(&path, text);
    (directory, path)
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

/// How both readers refuse the file. They check it the same way.
fn refusal(path: &Path) -> RendezvousError {
    let error = Rendezvous::load(path, &target()).unwrap_err();
    assert_eq!(stale_owner(path).unwrap_err().to_string(), error.to_string());
    error
}

#[test]
fn a_private_file_leads_to_its_engine() {
    let (_directory, path) = published(&format!("{}\n", document()));
    let rendezvous = Rendezvous::load(&path, &target()).unwrap();
    assert_eq!(rendezvous.instance_id.as_str(), INSTANCE);
    assert_eq!(rendezvous.port, 41321);
    assert!(rendezvous.token.is(TOKEN));
}

#[test]
fn a_byte_order_mark_is_no_part_of_the_file() {
    let (_directory, path) = published(&format!("\u{feff}{}", document()));
    Rendezvous::load(&path, &target()).unwrap();
    write_private(&path, &format!("\u{feff}{}", with("protocolVersion", json!(4))));
    let another_version = Rendezvous::load(&path, &target()).unwrap_err();
    assert!(
        !matches!(another_version, RendezvousError::NotJson),
        "{another_version}"
    );
    assert_eq!(stale_owner(&path).unwrap().as_str(), INSTANCE);
}

#[test]
fn a_file_that_is_just_being_published_is_waited_for() {
    let (directory, path) = published(&document().to_string());
    let temporary = directory.path().join(".rendezvous.tmp");
    std::fs::hard_link(&path, &temporary).unwrap();
    let published = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        std::fs::remove_file(temporary).unwrap();
    });
    Rendezvous::load(&path, &target()).unwrap();
    published.join().unwrap();
}

#[test]
fn only_a_private_file_of_the_owner_is_read() {
    let (directory, path) = published(&document().to_string());
    let link = directory.path().join("link.json");
    symlink(&path, &link).unwrap();
    assert!(matches!(refusal(&link), RendezvousError::UnsafeFile));

    let second_name = directory.path().join("second.json");
    std::fs::hard_link(&path, &second_name).unwrap();
    assert!(matches!(refusal(&path), RendezvousError::UnsafeFile));
    std::fs::remove_file(second_name).unwrap();

    set_mode(&path, 0o644);
    assert!(matches!(refusal(&path), RendezvousError::UnsafeFile));
    assert!(matches!(
        refusal(&directory.path().join("absent")),
        RendezvousError::Absent
    ));
    let nowhere = directory.path().join("absent").join("rendezvous.json");
    assert!(matches!(refusal(&nowhere), RendezvousError::Absent));

    let folder = directory.path().join("folder.json");
    std::fs::create_dir(&folder).unwrap();
    set_mode(&folder, 0o700);
    assert!(matches!(refusal(&folder), RendezvousError::UnsafeFile));

    set_mode(&path, 0o600);
    set_mode(directory.path(), 0o755);
    assert!(matches!(refusal(&path), RendezvousError::UnsafeDirectory));
    set_mode(directory.path(), 0o700);
    let elsewhere = private_directory();
    let linked = elsewhere.path().join("state");
    symlink(directory.path(), &linked).unwrap();
    let through_link = linked.join("rendezvous.json");
    assert!(matches!(refusal(&through_link), RendezvousError::UnsafeDirectory));

    // The directory is a private one, and a link stands above it.
    let state = directory.path().join("state");
    std::fs::create_dir(&state).unwrap();
    set_mode(&state, 0o700);
    write_private(&state.join("rendezvous.json"), &document().to_string());
    assert!(Rendezvous::load(&state.join("rendezvous.json"), &target()).is_ok());
    let below_link = linked.join("state").join("rendezvous.json");
    assert!(matches!(refusal(&below_link), RendezvousError::UnsafeDirectory));
}

#[test]
fn a_file_that_holds_something_else_is_refused_without_quoting_it() {
    let secret = "a-secret-that-is-longer-than-thirty-two-bytes";
    let (_directory, path) = published("");
    assert!(matches!(refusal(&path), RendezvousError::WrongSize));
    write_private(&path, &" ".repeat(4097));
    assert!(matches!(refusal(&path), RendezvousError::WrongSize));
    std::fs::write(&path, [0xc3, 0x28]).unwrap();
    assert!(matches!(refusal(&path), RendezvousError::NotText));
    for text in [
        format!("{{\"token\":\"{secret}\""),
        format!("{{\"token\":\"{secret}\",}}"),
    ] {
        write_private(&path, &text);
        let error = refusal(&path);
        assert!(matches!(error, RendezvousError::NotJson));
        assert!(!format!("{error:?} {error}").contains(secret));
    }
    for (member, value) in [
        ("host", json!("127.0.0.1")),
        ("port", json!(0)),
        ("targetId", json!("A".repeat(64))),
        ("token", json!(format!("{secret}+"))),
        ("instanceId", json!("")),
    ] {
        write_private(&path, &with(member, value).to_string());
        let error = refusal(&path);
        let shown = format!("{error:?} {error}");
        assert!(
            shown.contains(&format!("Usage engine rendezvous is invalid: {member}")),
            "{shown}"
        );
        assert!(!shown.contains(secret), "{shown}");
    }
}

#[test]
fn an_engine_of_another_version_is_told_apart_but_its_owner_is_known() {
    for version in [4, 6] {
        let mut skewed = with("protocolVersion", json!(version));
        let (_directory, path) = published(&skewed.to_string());
        assert_eq!(stale_owner(&path).unwrap().as_str(), INSTANCE);
        // The version comes before whatever else is wrong with the document.
        skewed["port"] = json!(0);
        write_private(&path, &skewed.to_string());
        let error = Rendezvous::load(&path, &target()).unwrap_err();
        let RendezvousError::Refused(refused) = error else {
            panic!("{error:?}");
        };
        assert_eq!(refused.reason(), Refusal::ProtocolMismatch);
    }
    // Neither of these texts is one for `serde_json`, and JavaScript reads both.
    let valid = document().to_string();
    for text in [
        valid.replace("\"protocolVersion\":5", "\"protocolVersion\":1e400"),
        valid.replace("\"protocolVersion\":5", "\"protocolVersion\":4,\"host\":\"\\ud800\""),
    ] {
        assert_ne!(text, valid);
        let (_directory, path) = published(&text);
        let error = Rendezvous::load(&path, &target()).unwrap_err();
        assert!(
            matches!(&error, RendezvousError::Refused(refused) if refused.reason() == Refusal::ProtocolMismatch),
            "{error:?}"
        );
    }
    let (_directory, path) = published(&valid.replace("\"port\":41321", "\"port\":1e400,\"port\":41321"));
    assert_eq!(Rendezvous::load(&path, &target()).unwrap().port, 41321);
    for version in [
        json!(0),
        json!(-1),
        json!(3.5),
        json!("3"),
        json!(null),
        json!(9_007_199_254_740_992_u64),
    ] {
        let (_directory, path) = published(&with("protocolVersion", version).to_string());
        let error = stale_owner(&path).unwrap_err().to_string();
        assert!(
            error.starts_with("Usage engine rendezvous is invalid: protocolVersion"),
            "{error}"
        );
    }
}

#[test]
fn a_target_is_one_store_with_one_installation() {
    let at = |database: &str, installation: &str| {
        let directory = PathBuf::from("/isolated");
        TargetId::of(&RuntimePaths {
            database: PathBuf::from(database),
            home: directory.clone(),
            inbox: directory.clone(),
            installation: PathBuf::from(installation),
            rendezvous: directory.clone(),
            state: directory.clone(),
            temporary_root: directory.clone(),
            working_directory: directory,
        })
    };
    let target = at("/isolated/store/usage.sqlite", "/isolated/config \"é😀");
    // What `usageEngineTargetIdFor` of the TypeScript client answers for the same paths.
    assert_eq!(
        target.as_str(),
        "1ff4725f794c1a4eeeca76654da788ad46b1d17dbe6ce7b08a37ef05c7f0c7da"
    );
    assert_ne!(target, at("/isolated/store/other.sqlite", "/isolated/config \"é😀"));
    assert_ne!(target, at("/isolated/store/usage.sqlite", "/isolated/other"));

    let (_directory, path) = published(&document().to_string());
    let error = Rendezvous::load(&path, &target).unwrap_err();
    assert!(matches!(error, RendezvousError::AnotherTarget));
    assert_eq!(stale_owner(&path).unwrap().as_str(), INSTANCE);
}
