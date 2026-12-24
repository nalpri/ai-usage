//! What the engine writes: the identity of the machine, which has to be the same one for ever and for everybody.
//!
//! One test starts the TypeScript application beside this one. It needs `bun` and the installed packages, so it only runs
//! when it is asked for:
//!
//! ```text
//! cargo test -p ai-usage-config --test writing -- --ignored
//! ```
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

use std::collections::BTreeSet;
use std::fs;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Barrier;
use std::time::Duration;

use ai_usage_config::error::ConfigFault;
use ai_usage_config::files::ConfigFiles;
use ai_usage_platform::clock::Clock;
use serde_json::{Value, json};
use tempfile::TempDir;

fn files(home: &Path) -> ConfigFiles {
    ConfigFiles::new(home, &home.join("installation"))
}

fn clock() -> Clock {
    Clock::from_environment().unwrap()
}

fn mode(path: &Path) -> u32 {
    fs::metadata(path).unwrap().mode() & 0o777
}

/// A home whose private directory is there, open to others as people sometimes leave it.
fn home_with(machine: &str) -> TempDir {
    let home = TempDir::new().unwrap();
    let file = files(home.path()).machine_file();
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, machine).unwrap();
    home
}

#[test]
fn a_first_start_gives_the_machine_an_identity_that_stays() {
    let home = TempDir::new().unwrap();
    let files = files(home.path());
    assert_eq!(files.read_machine().unwrap(), None);
    let machine = files.ensure_machine(&clock()).unwrap();
    assert_eq!(machine.id.len(), 36);
    assert!(!machine.label.is_empty());
    let expected = format!(
        "{{\n  \"id\": {},\n  \"label\": {}\n}}\n",
        json!(machine.id),
        json!(machine.label)
    );
    let path = files.machine_file();
    assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    assert_eq!((mode(&path), mode(path.parent().unwrap())), (0o600, 0o700));

    let written = fs::metadata(&path).unwrap();
    assert_eq!(files.ensure_machine(&clock()).unwrap(), machine);
    assert_eq!(files.read_machine().unwrap(), Some(machine));
    let now = fs::metadata(&path).unwrap();
    assert_eq!(
        (now.ino(), now.modified().unwrap()),
        (written.ino(), written.modified().unwrap())
    );
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn an_identity_that_is_there_is_kept_as_it_is() {
    let text = r#"{"label":"","id":"machine-1","later":[1]}"#;
    let home = home_with(text);
    let files = files(home.path());
    let machine = files.ensure_machine(&clock()).unwrap();
    assert_eq!((machine.id.as_str(), machine.label.as_str()), ("machine-1", ""));
    assert_eq!(machine.document()["later"], json!([1]));
    assert_eq!(fs::read_to_string(files.machine_file()).unwrap(), text);
    assert_eq!(mode(files.machine_file().parent().unwrap()), 0o700);
}

#[test]
fn a_file_that_holds_no_identity_is_refused_and_not_replaced() {
    for (text, expected) in [
        ("{ private", "machine config is not valid JSON"),
        ("", "machine config is not valid JSON"),
        (r#"{"id":"","label":"private"}"#, "Invalid machine config: "),
        (r#"{"id":"private"}"#, "Invalid machine config: "),
        ("[]", "Invalid machine config: "),
    ] {
        let home = home_with(text);
        let files = files(home.path());
        let path = files.machine_file();
        let error = files.ensure_machine(&clock()).unwrap_err().to_string();
        assert!(
            error.starts_with(&format!("writeMachineConfig {}: {expected}", path.display())),
            "{error}"
        );
        assert!(!error.contains("private"), "{error}");
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }
}

#[test]
fn nothing_is_written_through_a_link() {
    let home = home_with(r#"{"id":"machine-1","label":"Desk"}"#);
    let files_there = files(home.path());
    let path = files_there.machine_file();
    let second_name = home.path().join("second.json");
    fs::hard_link(&path, &second_name).unwrap();
    let refused = files_there.ensure_machine(&clock()).unwrap_err();
    assert!(matches!(refused.fault(), ConfigFault::UnsafeFile(_)), "{refused}");

    fs::remove_file(&path).unwrap();
    symlink(home.path().join("nowhere.json"), &path).unwrap();
    let refused = files_there.ensure_machine(&clock()).unwrap_err();
    assert!(matches!(refused.fault(), ConfigFault::UnsafeFile(_)), "{refused}");
    assert!(!home.path().join("nowhere.json").exists());

    let linked = TempDir::new().unwrap();
    fs::create_dir(linked.path().join(".config")).unwrap();
    let elsewhere = home.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    symlink(&elsewhere, linked.path().join(".config/ai-usage")).unwrap();
    let refused = files(linked.path()).ensure_machine(&clock()).unwrap_err();
    assert!(matches!(refused.fault(), ConfigFault::UnsafeDirectory(_)), "{refused}");
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
}

#[test]
fn a_directory_that_cannot_be_written_leaves_nothing_behind() {
    let home = TempDir::new().unwrap();
    fs::set_permissions(home.path(), fs::Permissions::from_mode(0o500)).unwrap();
    let refused = files(home.path()).ensure_machine(&clock());
    fs::set_permissions(home.path(), fs::Permissions::from_mode(0o700)).unwrap();
    // The administrator may write everywhere.
    if !rustix::process::geteuid().is_root() {
        assert!(matches!(refused.unwrap_err().fault(), ConfigFault::Io(_)));
        assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
    }
}

const HOME_OF_A_START: &str = "AI_USAGE_TEST_HOME_OF_A_START";

/// Starts processes that all wait for the file `go`, and gives the identity each one got.
fn identities(home: &Path, starts: &mut [Child], count: usize) -> Vec<Value> {
    let has = |prefix: &str| {
        let entries = fs::read_dir(home).unwrap();
        let names = entries.map(|entry| entry.unwrap().file_name().into_string().unwrap());
        names.filter(|name| name.starts_with(prefix)).count()
    };
    while has("ready-") < count {
        assert!(starts.iter_mut().all(|start| start.try_wait().unwrap().is_none()));
        std::thread::sleep(Duration::from_millis(5));
    }
    fs::write(home.join("go"), "").unwrap();
    for start in starts {
        assert!(start.wait().unwrap().success());
    }
    let result = |index| fs::read_to_string(home.join(format!("result-{index}.json"))).unwrap();
    (0..count)
        .map(|index| serde_json::from_str(&result(index)).unwrap())
        .collect()
}

fn start(home: &Path, index: usize) -> Child {
    start_by(&mut Command::new(std::env::current_exe().unwrap()), home, index)
}

fn start_by(program: &mut Command, home: &Path, index: usize) -> Child {
    program
        .args(["--exact", "processes_that_start_together_get_one_identity"])
        .env(HOME_OF_A_START, home)
        .env("AI_USAGE_TEST_START", index.to_string())
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap()
}

fn is_one(identities: &[Value], home: &Path) {
    let distinct: BTreeSet<String> = identities.iter().map(ToString::to_string).collect();
    assert_eq!(distinct.len(), 1, "{distinct:?}");
    let stored = files(home).read_machine().unwrap().unwrap();
    assert_eq!(Value::from(stored.document().clone()), identities[0]);
    assert_eq!(mode(&files(home).machine_file()), 0o600);
    assert_eq!(fs::read_dir(home.join(".config/ai-usage")).unwrap().count(), 1);
}

#[test]
fn processes_that_start_together_get_one_identity() {
    // The processes run this test too.
    if let Some(home) = std::env::var_os(HOME_OF_A_START).map(PathBuf::from) {
        let index = std::env::var("AI_USAGE_TEST_START").unwrap();
        fs::write(home.join(format!("ready-{index}")), "").unwrap();
        while !home.join("go").exists() {
            std::thread::sleep(Duration::from_millis(1));
        }
        let machine = files(&home).ensure_machine(&clock()).unwrap();
        let document = Value::from(machine.document().clone());
        fs::write(home.join(format!("result-{index}.json")), document.to_string()).unwrap();
        return;
    }
    let home = TempDir::new().unwrap();
    let mut starts: Vec<Child> = (0..8).map(|index| start(home.path(), index)).collect();
    is_one(&identities(home.path(), &mut starts, 8), home.path());
}

/// Each start may take the new lock of another one for the stale one that was there before it.
#[test]
fn starts_that_meet_on_a_stale_lock_get_one_identity() {
    let mut exited = Command::new("true").spawn().unwrap();
    exited.wait().unwrap();
    let host = rustix::system::uname().nodename().to_str().unwrap().to_owned();
    let stale =
        json!({ "createdAt": "", "hostname": host, "ownerId": "o", "pid": exited.id(), "version": 1 }).to_string();
    for _ in 0..10 {
        let home = TempDir::new().unwrap();
        let files = files(home.path());
        let path = files.machine_file();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path.with_extension("json.lock"), &stale).unwrap();
        let barrier = Barrier::new(8);
        let identities: BTreeSet<String> = std::thread::scope(|scope| {
            let start = || {
                barrier.wait();
                files.ensure_machine(&clock()).map(|machine| machine.id)
            };
            let starts: Vec<_> = (0..8).map(|_| scope.spawn(start)).collect();
            starts.into_iter().map(|start| start.join().unwrap().unwrap()).collect()
        });
        assert_eq!(identities.len(), 1);
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }
}

#[test]
fn a_umask_that_closes_files_to_their_owner_does_no_harm() {
    let home = TempDir::new().unwrap();
    let mut shell = Command::new("sh");
    shell
        .args(["-c", r#"umask 0477; exec "$@""#, "sh"])
        .arg(std::env::current_exe().unwrap());
    let mut start = start_by(&mut shell, home.path(), 0);
    fs::write(home.path().join("go"), "").unwrap();
    assert!(start.wait().unwrap().success());
    // The process could not read its own answer either.
    let result = home.path().join("result-0.json");
    fs::set_permissions(&result, fs::Permissions::from_mode(0o600)).unwrap();
    let identity: Value = serde_json::from_str(&fs::read_to_string(result).unwrap()).unwrap();
    is_one(&[identity], home.path());
}

/// The two applications share a home while one replaces the other.
#[test]
#[ignore = "runs the TypeScript application, which needs bun and the installed packages"]
fn both_applications_get_one_identity() {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/local-machine/src/testing/machine-identity-subprocess.ts");
    let start_typescript = |home: &Path, index: usize| {
        Command::new("bun")
            .args(["--no-env-file".as_ref(), script.as_os_str()])
            .args([home.to_path_buf(), home.join(format!("ready-{index}"))])
            .args([home.join("go"), home.join(format!("result-{index}.json"))])
            .env("HOME", home)
            .spawn()
            .unwrap()
    };
    for _ in 0..5 {
        let home = TempDir::new().unwrap();
        let mut starts: Vec<Child> = (0..4)
            .map(|index| start(home.path(), index))
            .chain((4..8).map(|index| start_typescript(home.path(), index)))
            .collect();
        is_one(&identities(home.path(), &mut starts, 8), home.path());
    }
}
