//! The registration in a client, in homes that are made for it. `golden/make-registration.js` had the same ones with the
//! TypeScript application. The Codex of these tests is a script of theirs.
#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a fixture that cannot be made fails its test"
)]

mod support;

use std::collections::BTreeMap;
use std::fs::{self, Permissions};
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::clock::Clock;
use ai_usage_skills::alone_at;
use rustix::process::{Pid, Signal, kill_process};
use serde::Deserialize;
use serde_json::{Value, json};
use support::{Home, LONGEST, program};

/// What the tests put beside the configuration, and what the server keeps for itself.
const OWN: [&str; 4] = ["programs", "state", "temporary", "work"];
const OPEN_CODE: &str = ".config/opencode/opencode.json";
/// The directories of the clients. Each has a lock, which the TypeScript application takes as well.
const LOCKED: [&str; 3] = [".codex", ".config/opencode", "project"];
const CREATED: &str = "{\"kind\":\"created\",\"serverName\":\"ai-usage-memory\"}\n";
const UNCHANGED: &str = "{\"kind\":\"unchanged\",\"serverName\":\"ai-usage-memory\"}\n";
const REFUSED: &str =
    "{\"kind\":\"refused-unmanaged\",\"reason\":\"existing-server-differs\",\"serverName\":\"ai-usage-memory\"}\n";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recorded {
    /// The script that runs in place of Codex.
    codex: String,
    with_open_code: Vec<Case>,
    with_codex: Vec<Case>,
    with_json: Vec<Case>,
    not_rewritable: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    about: String,
    line: Vec<String>,
    environment: BTreeMap<String, String>,
    before: BTreeMap<String, Entry>,
    /// What Codex does each time. Without them, there is no Codex.
    answers: Option<Vec<String>>,
    /// What is not as before, and nothing for what is gone.
    after: BTreeMap<String, Option<Entry>>,
    asked: Option<Vec<String>>,
    code: i32,
    output: String,
    errors: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Entry {
    Directory { mode: String },
    File { mode: String, text: String },
    Link { target: String },
}

fn recorded() -> Recorded {
    serde_json::from_str(include_str!("golden/registration.json")).unwrap()
}

#[test]
fn a_configuration_of_open_code_becomes_what_it_became_in_typescript() {
    for case in recorded().with_open_code {
        replay(case, "");
    }
}

#[test]
fn codex_is_asked_what_it_was_asked_in_typescript() {
    let Recorded { codex, with_codex, .. } = recorded();
    for case in with_codex {
        replay(case, &codex);
    }
}

#[test]
fn a_json_configuration_becomes_what_it_became_in_typescript() {
    for case in recorded().with_json {
        replay(case, "");
    }
}

#[test]
fn a_document_that_cannot_be_written_again_stays_byte_for_byte() {
    let cases = recorded();
    // The same fixed failure as for any other invalid JSON.
    let failure = cases.with_json.iter().find(|case| case.code == 1).unwrap();
    for case in cases.not_rewritable {
        let home = Home::new();
        let about = &case.about;
        let name = case.before.keys().next().unwrap();
        assert!(case.after.contains_key(name), "TypeScript did not rewrite {about}");
        build(&home, &case, "");
        let path = home.at(name);
        let bytes = fs::read(&path).unwrap();
        let output = register(&home).arg("json").arg(&path).output().unwrap();
        assert_eq!(output.status.code(), Some(failure.code), "{about}");
        assert_eq!(output.stdout, failure.output.as_bytes(), "{about}");
        assert_eq!(output.stderr, failure.errors.as_bytes(), "{about}");
        assert_eq!(fs::read(path).unwrap(), bytes, "{about}");
    }
}

fn replay(case: Case, codex: &str) {
    let home = Home::new();
    let owner = home.path().metadata().unwrap().uid();
    if owner == 0 && case.before.values().any(Entry::is_closed) {
        // Nothing is closed to root.
        return;
    }
    build(&home, &case, codex);
    let untouched = case.before.iter().filter(|(name, entry)| {
        case.line.first().is_some_and(|client| client == "json")
            && matches!(entry, Entry::File { .. })
            && !case.after.contains_key(*name)
    });
    let originals: Vec<_> = untouched
        .map(|(name, _)| (name, home.at(name).metadata().unwrap().ino()))
        .collect();
    let environment = case.environment.iter();
    let output = register(&home)
        .args(case.line.iter().map(|word| expanded(&home, word)))
        .envs(environment.map(|(name, value)| (name, expanded(&home, value))))
        .output()
        .unwrap();

    let about = &case.about;
    let errors = String::from_utf8(output.stderr).unwrap();
    assert_eq!(shortened(&home, &errors), case.errors, "{about}");
    assert_eq!(String::from_utf8(output.stdout).unwrap(), case.output, "{about}");
    assert_eq!(output.status.code(), Some(case.code), "{about}");
    let asked = |call: usize| fs::read_to_string(home.at(&format!("work/asked-{call}"))).ok();
    let asked = (0..).map_while(asked).map(|call| shortened(&home, call.trim_end()));
    assert_eq!(asked.collect::<Vec<_>>(), case.asked.unwrap_or_default(), "{about}");

    for (name, inode) in originals {
        assert_eq!(home.at(name).metadata().unwrap().ino(), inode, "{about}");
    }
    let mut found = BTreeMap::new();
    look(&home, "", &mut found);
    let is_parent = |name: &String| {
        let below = format!("{name}/");
        OWN.contains(&name.as_str()) || case.before.keys().any(|named| named.starts_with(&below))
    };
    found.retain(|name, _| case.before.contains_key(name) || !is_parent(name));
    let mut expected = case.before.clone();
    for (name, entry) in case.after {
        match entry {
            Some(entry) => expected.insert(name, entry),
            None => expected.remove(&name),
        };
    }
    for entry in expected.values_mut() {
        if let Entry::File { text, .. } = entry {
            *text = expanded(&home, text);
        }
    }
    assert_eq!(found, expected, "{about}");
}

/// The program, about to register itself.
fn register(home: &Home) -> Command {
    let mut command = home.program();
    command
        .arg("register")
        .env("AI_USAGE_ENGINE_STATE_DIR", home.at("state"))
        .env("TMPDIR", home.at("temporary"))
        .current_dir(home.at("work"));
    command
}

fn build(home: &Home, case: &Case, codex: &str) {
    for name in OWN {
        fs::create_dir(home.at(name)).unwrap();
        fs::set_permissions(home.at(name), Permissions::from_mode(0o700)).unwrap();
    }
    for (name, entry) in &case.before {
        let place = home.at(&expanded(home, name));
        fs::create_dir_all(place.parent().unwrap()).unwrap();
        match entry {
            Entry::Directory { .. } => fs::create_dir(place),
            Entry::File { text, .. } => match text.split_once("<ff>") {
                Some((start, end)) => fs::write(place, [start.as_bytes(), &[0xff], end.as_bytes()].concat()),
                None => fs::write(place, expanded(home, text)),
            },
            Entry::Link { target } => symlink(expanded(home, target), place),
        }
        .unwrap();
    }
    if let Some(answers) = &case.answers {
        // It runs `mcp`, its first argument, from the directory that it is started in.
        symlink("/bin/sh", home.at("programs/codex")).unwrap();
        fs::write(home.at("work/mcp"), codex).unwrap();
        for (call, answer) in answers.iter().enumerate() {
            fs::write(home.at(&format!("work/answer-{call}")), expanded(home, answer)).unwrap();
        }
    }
    // At last, since some of them close a directory.
    for (name, entry) in case.before.iter().rev() {
        if let Entry::Directory { mode } | Entry::File { mode, .. } = entry {
            let mode = u32::from_str_radix(mode, 8).unwrap();
            fs::set_permissions(home.at(&expanded(home, name)), Permissions::from_mode(mode)).unwrap();
        }
    }
}

/// Finds everything below a place of the home, and opens it to be read.
fn look(home: &Home, place: &str, found: &mut BTreeMap<String, Entry>) {
    for entry in home.at(place).read_dir().unwrap() {
        let entry = entry.unwrap();
        let name = format!("{place}{}", shortened(home, entry.file_name().to_str().unwrap()));
        let metadata = entry.metadata().unwrap();
        let mode = format!("{:o}", metadata.mode() & 0o777);
        let entry = if metadata.is_symlink() {
            let target = fs::read_link(entry.path()).unwrap();
            Entry::Link {
                target: shortened(home, target.to_str().unwrap()),
            }
        } else if metadata.is_dir() {
            fs::set_permissions(entry.path(), Permissions::from_mode(0o700)).unwrap();
            if !OWN.contains(&name.as_str()) {
                look(home, &format!("{name}/"), found);
            }
            Entry::Directory { mode }
        } else {
            fs::set_permissions(entry.path(), Permissions::from_mode(0o600)).unwrap();
            let text = fs::read_to_string(entry.path()).unwrap();
            Entry::File { mode, text }
        };
        found.insert(name, entry);
    }
}

impl Entry {
    /// Whether its owner may not do everything with it.
    fn is_closed(&self) -> bool {
        match self {
            Self::Directory { mode } => !mode.starts_with('7'),
            Self::File { mode, .. } => !mode.starts_with('6'),
            Self::Link { .. } => false,
        }
    }
}

/// What the lock of a directory of the home is called.
fn lock_of(home: &Home, directory: &str) -> String {
    sha256_hex(home.at(directory).to_str().unwrap())
}

/// A text of the recording with what it stands for here. This program needs no arguments to serve.
fn expanded(home: &Home, text: &str) -> String {
    let text = LOCKED.iter().fold(text.to_owned(), |text, directory| {
        text.replace(&format!("<lock of {directory}>"), &lock_of(home, directory))
    });
    let text = text
        .replace("<program>", program().to_str().unwrap())
        .replace("<command>", program().to_str().unwrap())
        .replace("\"<arguments>\"", "")
        .replace("<home>", home.path().to_str().unwrap());
    let Some((before, rest)) = text.split_once("<x*") else {
        return text;
    };
    let (count, after) = rest.split_once('>').unwrap();
    format!("{before}{}{after}", "x".repeat(count.parse().unwrap()))
}

/// The other way round.
fn shortened(home: &Home, text: &str) -> String {
    let text = LOCKED.iter().fold(text.to_owned(), |text, directory| {
        text.replace(&lock_of(home, directory), &format!("<lock of {directory}>"))
    });
    let text = text
        .replace(program().to_str().unwrap(), "<program>")
        .replace(home.path().to_str().unwrap(), "<home>");
    let Some((before, _)) = text.split_once(&"x".repeat(1000)) else {
        return text;
    };
    let rest = text.strip_prefix(before).unwrap();
    let after = rest.trim_start_matches('x');
    format!("{before}<x*{}>{after}", rest.len() - after.len())
}

/// A home with one configuration of OpenCode.
fn with_open_code(text: &str) -> Home {
    let home = Home::new();
    for name in OWN {
        fs::create_dir(home.at(name)).unwrap();
    }
    fs::create_dir_all(home.at(".config/opencode")).unwrap();
    fs::write(home.at(OPEN_CODE), text).unwrap();
    home
}

#[test]
fn it_is_registered_once() {
    let home = with_open_code(r#"{"theme":"x"}"#);
    let run = || register(&home).arg("opencode").output().unwrap();
    assert_eq!(run().stdout, CREATED.as_bytes());
    let written = fs::read(home.at(OPEN_CODE)).unwrap();
    assert_eq!(run().stdout, UNCHANGED.as_bytes());
    assert_eq!(fs::read(home.at(OPEN_CODE)).unwrap(), written);
    // Nothing else is left beside it.
    assert_eq!(home.at(".config/opencode").read_dir().unwrap().count(), 1);
}

/// Codex and OpenCode start it from the directory of a project.
#[test]
fn the_registered_command_does_not_depend_on_how_it_was_typed() {
    let home = with_open_code("{}");
    let program = program();
    let directory = program.parent().unwrap();
    let typed = Path::new("..")
        .join(directory.file_name().unwrap())
        .join(program.file_name().unwrap());
    let output = Command::new(typed)
        .args(["register", "opencode"])
        .env_clear()
        .env("HOME", home.path())
        .current_dir(directory)
        .output()
        .unwrap();
    assert_eq!(output.stdout, CREATED.as_bytes());
    let configuration: Value = serde_json::from_slice(&fs::read(home.at(OPEN_CODE)).unwrap()).unwrap();
    let command = &configuration["mcp"]["servers"]["ai-usage-memory"]["command"];
    assert_eq!(*command, json!([program]));
}

/// What a registration in OpenCode says that comes while somebody else has the lock. That one still does something once the
/// registration is there.
fn behind_another(home: &Home, then: impl FnOnce()) -> String {
    let [state, target] = ["state", ".config/opencode"].map(|place| home.at(place).to_str().unwrap().to_owned());
    let registration = alone_at(&state, &target, &Clock::from_environment().unwrap(), || {
        let locks = home.at("state/skills-projection-locks");
        fs::set_permissions(&locks, Permissions::from_mode(0o750)).unwrap();
        let mut registration = register(home);
        registration
            .arg("opencode")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut registration = registration.spawn().unwrap();
        // Whoever comes for a lock closes the directory of all of them first.
        let begun = Instant::now();
        while locks.metadata().unwrap().mode() & 0o777 != 0o700 {
            assert!(begun.elapsed() < LONGEST, "it does not come for the lock");
            sleep(Duration::from_millis(2));
        }
        // One that does not wait for this lock is through by then.
        sleep(Duration::from_secs(1));
        assert!(
            registration.try_wait().unwrap().is_none(),
            "it does not wait for the lock"
        );
        then();
        registration
    });
    let output = registration.unwrap().wait_with_output().unwrap();
    String::from_utf8([output.stdout, output.stderr].concat()).unwrap()
}

#[test]
fn a_registration_sees_what_the_one_before_it_wrote() {
    let home = with_open_code("{}");
    let another = r#"{"mcp":{"servers":{"ai-usage-memory":{"type":"local","command":["another"]}}}}"#;
    let write = || fs::write(home.at(OPEN_CODE), another).unwrap();
    assert_eq!(behind_another(&home, write), REFUSED);
    assert_eq!(fs::read_to_string(home.at(OPEN_CODE)).unwrap(), another);
}

#[test]
fn a_directory_that_took_the_place_of_another_is_left_alone() {
    let home = with_open_code("{}");
    let entry = json!({ "type": "local", "command": [program()] });
    let registered = json!({ "mcp": { "servers": { "ai-usage-memory": entry } } }).to_string();
    let replace = || {
        fs::rename(home.at(".config/opencode"), home.at(".config/moved")).unwrap();
        fs::create_dir(home.at(".config/opencode")).unwrap();
        fs::write(home.at(OPEN_CODE), registered).unwrap();
    };
    // Not even what it finds there is told.
    assert_eq!(behind_another(&home, replace), "ai-usage MCP registration failed.\n");
    let moved = home.at(".config/moved/opencode.json");
    assert_eq!(fs::read_to_string(moved).unwrap(), "{}");
}

/// The terminal tells this program alone to stop, for Codex is no part of its group.
#[test]
fn codex_ends_with_the_registration_that_is_stopped() {
    // While it is asked what it has, and while it is told what to add.
    let lists = "if [ $1 = list ]; then echo '[]'; exit; fi\n";
    for (does, signal, exit_code) in [("", Signal::INT, 130), (lists, Signal::TERM, 143)] {
        let home = Home::new();
        for name in OWN {
            fs::create_dir(home.at(name)).unwrap();
            fs::set_permissions(home.at(name), Permissions::from_mode(0o700)).unwrap();
        }
        fs::create_dir(home.at(".codex")).unwrap();
        symlink("/bin/sh", home.at("programs/codex")).unwrap();
        // It says who it is, and nothing more until somebody ends it.
        fs::write(home.at("work/mcp"), format!("{does}echo $$ > asked\nkill -STOP $$\n")).unwrap();
        let mut registration = register(&home);
        registration.arg("codex").stdout(Stdio::piped()).stderr(Stdio::piped());
        let registration = registration.spawn().unwrap();
        let begun = Instant::now();
        let codex: i32 = loop {
            let asked = fs::read_to_string(home.at("work/asked")).unwrap_or_default();
            if let Some(process) = asked.strip_suffix('\n') {
                break process.parse().unwrap();
            }
            assert!(begun.elapsed() < LONGEST, "Codex is not asked");
            sleep(Duration::from_millis(2));
        };
        let [registering, codex] =
            [i32::try_from(registration.id()).unwrap(), codex].map(|id| Pid::from_raw(id).unwrap());
        kill_process(registering, signal).unwrap();
        let output = registration.wait_with_output().unwrap();
        // It would stay for ever.
        let is_left = kill_process(codex, Signal::KILL).is_ok();
        assert_eq!(output.status.code(), Some(exit_code));
        assert_eq!([output.stdout, output.stderr].concat(), b"");
        assert!(!is_left, "Codex is still there");
        let locks = home.at("state/skills-projection-locks").read_dir().unwrap();
        assert_eq!(locks.count(), 0, "nobody else can register before the lock is given up");
    }
}

/// The configuration has more bytes than the program may write, so the disk is full to it.
#[test]
fn a_write_that_fails_leaves_everything_as_it_was() {
    let text = format!("{{\"x\":\"{}\"}}", "x".repeat(1_000_000));
    let home = with_open_code(&text);
    let output = Command::new("/bin/sh")
        .args(["-c", "trap '' XFSZ; ulimit -f 100; exec \"$0\" register opencode"])
        .arg(program())
        .env_clear()
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert_eq!(output.stderr, b"ai-usage MCP registration failed.\n");
    assert_eq!(output.status.code(), Some(1));
    assert!(
        fs::read_to_string(home.at(OPEN_CODE)).unwrap() == text,
        "it was written to"
    );
    assert_eq!(home.at(".config/opencode").read_dir().unwrap().count(), 1);
}
