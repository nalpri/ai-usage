//! How Git is asked about directories, with a program in its place that says how it was asked.
#![allow(clippy::unwrap_used, reason = "the helpers of these tests fail with the test")]

use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ai_usage_domain::checkout::{Checkout, CheckoutLook, Untold};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::checkouts::look_at;
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const HEAD: &str = "0123456789012345678901234567890123456789";
/// It answers with the files of the directory that it is asked about, whose name starts with the word of the question.
const GIT: &str = r#"#!/bin/sh
root=${0%/*}
{ for argument in "$@"; do echo "$argument"; done; } >> "$root/asked"
env | sort > "$root/variables"
pwd > "$root/place"
while [ "$1" != -C ]; do shift; done
cd "$2" || exit 9
[ -e "$3.stays" ] && { echo $$ > "$root/stays"; exec sleep 60; }
[ -e "$3" ] && cat "$3"
[ -e "$3.code" ] && exit "$(cat "$3.code")"
exit 0
"#;

struct Machine(TempDir);

impl Machine {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let program = directory.path().join("git");
        fs::write(&program, GIT).unwrap();
        fs::set_permissions(program, Permissions::from_mode(0o755)).unwrap();
        Self(directory)
    }

    fn path(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }

    /// A directory with these files.
    fn checkout(&self, name: &str, files: &[(&str, &str)]) -> String {
        let directory = self.path(name);
        fs::create_dir_all(&directory).unwrap();
        for (name, text) in files {
            fs::write(directory.join(name), text).unwrap();
        }
        directory.to_str().unwrap().to_owned()
    }

    fn environment(&self) -> Environment {
        let programs = std::env::var("PATH").unwrap();
        [
            ("PATH", format!("{}:{programs}", self.0.path().display())),
            ("HOME", "/nowhere".to_owned()),
            ("LC_ALL", "fr_FR.UTF-8".to_owned()),
            ("XDG_CONFIG_HOME", "/nowhere/config".to_owned()),
            ("GIT_DIR", "/somewhere/else".to_owned()),
            ("SSH_AUTH_SOCK", "/secret".to_owned()),
        ]
        .into_iter()
        .collect()
    }

    async fn look_at(&self, paths: &[String]) -> Vec<CheckoutLook> {
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let stop = CancellationToken::new();
        let looks = look_at(paths, &self.environment(), "machine-one", &clock, &stop).await;
        looks.unwrap()
    }

    async fn find(&self, path: String) -> Result<Checkout, Untold> {
        let [look] = self.look_at(&[path]).await.try_into().unwrap();
        look.found
    }

    fn text(&self, name: &str) -> String {
        fs::read_to_string(self.path(name)).unwrap()
    }
}

fn status(lines: &str) -> String {
    format!("# branch.oid {HEAD}\n# branch.head main\n{lines}")
}

#[tokio::test]
async fn git_is_asked_two_questions_and_told_nothing_more() {
    let machine = Machine::new();
    let answer = status("1 .M N... file\n");
    let path = machine.checkout("work", &[("status", &answer), ("log", "2026-07-14T18:00:00+02:00\n")]);
    let found = machine.find(path.clone()).await.unwrap();
    let expected = Checkout {
        branch: Some("main".to_owned()),
        head: Some(HEAD.to_owned()),
        last_commit_at: ai_usage_domain::instant::Instant::parse("2026-07-14T16:00:00.000Z"),
        modified: 1,
        ..Checkout::default()
    };
    assert_eq!(found, expected);
    let before = "--no-optional-locks -c core.fsmonitor=false -c maintenance.auto=false -c gc.auto=0 -C";
    let asked = format!(
        "{before} {path} status --porcelain=v2 --branch --untracked-files=normal {before} {path} log -1 --format=%cI"
    );
    assert_eq!(
        machine.text("asked").split_whitespace().collect::<Vec<_>>().join(" "),
        asked
    );
    let variables = machine.text("variables");
    let own = |line: &&str| {
        !["PATH=", "PWD=", "OLDPWD=", "SHLVL=", "_="]
            .iter()
            .any(|own| line.starts_with(own))
    };
    assert_eq!(
        variables.lines().filter(own).collect::<Vec<_>>(),
        [
            "GIT_NO_LAZY_FETCH=1",
            "GIT_OPTIONAL_LOCKS=0",
            "GIT_TERMINAL_PROMPT=0",
            "HOME=/nowhere",
            "LC_ALL=C",
            "XDG_CONFIG_HOME=/nowhere/config",
        ]
    );
    // Where this process is, not in the checkout.
    let here = std::env::current_dir().unwrap();
    assert_eq!(machine.text("place").trim_end(), here.to_str().unwrap());
}

#[tokio::test]
async fn what_git_does_not_tell_is_told_as_that() {
    let machine = Machine::new();
    let clean = status("");
    // More than a MiB.
    let endless = status(&"? file\n".repeat(150_000));
    for (name, files, expected) in [
        ("none", vec![("status.code", "128")], Untold::NotARepository),
        (
            "refused",
            vec![("status.code", "1"), ("status", &*clean)],
            Untold::Invalid,
        ),
        ("odd", vec![("status", "On branch main\n")], Untold::Invalid),
        ("silent", vec![], Untold::Invalid),
        ("endless", vec![("status", &*endless)], Untold::Invalid),
    ] {
        let path = machine.checkout(name, &files);
        assert_eq!(machine.find(path).await, Err(expected), "{name}");
    }
    // The date of the last commit is not worth all the rest.
    for (name, files) in [
        ("failing", vec![("log.code", "1"), ("log", "2026-07-14T18:00:00Z\n")]),
        ("undated", vec![("log", "yesterday\n")]),
        ("empty", vec![]),
    ] {
        let path = machine.checkout(name, &[files, vec![("status", &*clean)]].concat());
        let found = machine.find(path).await.unwrap();
        assert_eq!(
            (found.last_commit_at, found.head.as_deref()),
            (None, Some(HEAD)),
            "{name}"
        );
    }
}

/// Git is asked for its last commit only when there is one.
#[tokio::test]
async fn a_repository_without_a_commit_has_no_last_one() {
    let machine = Machine::new();
    let answer = "# branch.oid (initial)\n# branch.head main\n? file\n";
    let path = machine.checkout("new", &[("status", answer), ("log", "2026-07-14T18:00:00Z")]);
    let found = machine.find(path).await.unwrap();
    assert_eq!((found.head, found.last_commit_at, found.untracked), (None, None, 1));
    assert!(!machine.text("asked").contains("log"));
}

#[tokio::test]
async fn git_is_not_asked_about_what_is_no_directory() {
    let machine = Machine::new();
    let there = machine.checkout("there", &[("status", &status(""))]);
    symlink(&there, machine.path("link")).unwrap();
    symlink("nowhere", machine.path("broken")).unwrap();
    let hidden = machine.checkout("closed/hidden", &[]);
    let closed = machine.path("closed");
    fs::set_permissions(&closed, Permissions::from_mode(0o000)).unwrap();
    let path = |name: &str| machine.path(name).to_str().unwrap().to_owned();
    let paths = [
        path("git"),
        path("gone"),
        path("git/below"),
        path("broken"),
        hidden,
        path("link"),
    ];
    let looks = machine.look_at(&paths).await;
    fs::set_permissions(&closed, Permissions::from_mode(0o700)).unwrap();
    let missing = "missing";
    let outcomes: Vec<_> = looks.iter().map(CheckoutLook::outcome).collect();
    assert_eq!(outcomes, [missing, missing, missing, missing, "denied", "observed"]);
    assert!(looks.iter().map(|look| &look.path).eq(&paths));
    assert!(!machine.text("asked").contains("closed"));
}

/// The store takes no path of more than 4,096 UTF-16 units.
#[tokio::test]
async fn a_directory_whose_name_is_too_long_is_passed_over() {
    let machine = Machine::new();
    let of_units = |units: usize| format!("/{}", "é".repeat(units - 1));
    let there = machine.checkout("there", &[("status", &status(""))]);
    let looks = machine.look_at(&[of_units(4097), of_units(4096), there.clone()]).await;
    let paths: Vec<_> = looks.into_iter().map(|look| look.path).collect();
    assert_eq!(paths, [of_units(4096), there]);
}

#[tokio::test]
async fn a_look_is_given_up_when_one_of_the_two_answers_never_comes() {
    let machine = Machine::new();
    let silent = machine.checkout("silent", &[("status.stays", "")]);
    let undated = machine.checkout("undated", &[("status", &status("")), ("log.stays", "")]);
    let began = Instant::now();
    let found = tokio::join!(machine.find(silent), machine.find(undated));
    assert_eq!(found, (Err(Untold::Timeout), Err(Untold::Timeout)));
    let took = began.elapsed();
    assert!(
        (Duration::from_secs(5)..Duration::from_secs(30)).contains(&took),
        "{took:?}"
    );
}

#[tokio::test]
async fn a_look_that_is_stopped_leaves_no_git_behind() {
    let machine = Machine::new();
    let first = machine.checkout("first", &[("status.stays", "")]);
    let second = machine.checkout("second", &[("status", &status(""))]);
    let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
    let (stop, environment, paths) = (CancellationToken::new(), machine.environment(), [first, second]);
    let looking = look_at(&paths, &environment, "machine-one", &clock, &stop);
    let stopping = async {
        while fs::read_to_string(machine.path("stays")).unwrap_or_default().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        stop.cancel();
    };
    let (looks, ()) = tokio::join!(looking, stopping);
    assert_eq!(looks, None);
    let id = machine.text("stays");
    assert!(!PathBuf::from(format!("/proc/{}", id.trim_end())).exists());
    assert!(!machine.text("asked").contains("second"));
}
