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
use rustix::process::{Pid, Signal, kill_process, test_kill_process};
use serde::Deserialize;
use serde_json::{Value, json};
use support::{Home, LONGEST, program};

/// What the tests put beside the configuration, and what the server keeps for itself.
const OWN: [&str; 4] = ["programs", "state", "temporary", "work"];
const OPEN_CODE: &str = ".config/opencode/opencode.json";
const PROJECT: &str = "project/.mcp.json";
/// The directories of the clients. Each has a lock, which the TypeScript application takes as well.
const LOCKED: [&str; 3] = [".codex", ".config/opencode", "project"];
const CREATED: &str = "{\"kind\":\"created\",\"serverName\":\"ai-usage-memory\"}\n";
const UNCHANGED: &str = "{\"kind\":\"unchanged\",\"serverName\":\"ai-usage-memory\"}\n";
const REFUSED: &str =
    "{\"kind\":\"refused-unmanaged\",\"reason\":\"existing-server-differs\",\"serverName\":\"ai-usage-memory\"}\n";
/// What a person wrote in the settings of a client, which is nobody else's business.
const PRIVATE: &str = "whisper";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recorded {
    /// The script that runs in place of Codex.
    codex: String,
    with_open_code: Vec<Case>,
    with_codex: Vec<Case>,
    with_json: Vec<Case>,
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
    if case.output == REFUSED {
        // The TypeScript application left it at that line.
        assert!(
            case.errors.is_empty() && errors.starts_with("ai-usage MCP registration changed nothing: "),
            "{about}: {errors}"
        );
    } else {
        assert_eq!(shortened(&home, &errors), case.errors, "{about}");
    }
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
            Entry::File { text, .. } => {
                let text = expanded(home, text);
                let parts: Vec<&[u8]> = text.split("<ff>").map(str::as_bytes).collect();
                fs::write(place, parts.join(&[0xff][..]))
            }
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
            let bytes = fs::read(entry.path()).unwrap();
            let parts: Vec<&[u8]> = bytes.split(|byte| *byte == 0xff).collect();
            let text = String::from_utf8(parts.join(&b"<ff>"[..])).unwrap();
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

/// Half of a configuration would leave the client without any.
#[test]
fn a_configuration_that_cannot_be_written_whole_stays_as_it_was() {
    let text = json!({ "theme": "x".repeat(20_000) }).to_string();
    let home = with_open_code(&text);
    let registration = register(&home);
    let mut limited = Command::new("/bin/sh");
    limited
        // Room for the lock, and not for the configuration.
        .args(["-c", "trap '' XFSZ; ulimit -f 8; exec \"$0\" register opencode"])
        .arg(program())
        .env_clear()
        .envs(registration.get_envs().filter_map(|(name, value)| Some((name, value?))))
        .current_dir(home.at("work"));
    let output = limited.output().unwrap();
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert_eq!(output.stderr, b"ai-usage MCP registration failed.\n");
    assert_eq!(fs::read_to_string(home.at(OPEN_CODE)).unwrap(), text);
    assert_eq!(home.at(".config/opencode").read_dir().unwrap().count(), 1);
    assert_eq!(
        register(&home).arg("opencode").output().unwrap().stdout,
        CREATED.as_bytes()
    );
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

/// What a registration in this file says that comes while somebody else has the lock. That one still does something once
/// the registration is there.
fn behind_another(home: &Home, file: &str, then: impl FnOnce()) -> String {
    let directory = Path::new(file).parent().unwrap().to_str().unwrap();
    let [state, target] = ["state", directory].map(|place| home.at(place).to_str().unwrap().to_owned());
    let registration = alone_at(&state, &target, &Clock::from_environment().unwrap(), || {
        let locks = home.at("state/skills-projection-locks");
        fs::set_permissions(&locks, Permissions::from_mode(0o750)).unwrap();
        let mut registration = register(home);
        if file == OPEN_CODE {
            registration.arg("opencode");
        } else {
            registration.arg("json").arg(home.at(file));
        }
        registration.stdout(Stdio::piped()).stderr(Stdio::piped());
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
    fs::create_dir(home.at("project")).unwrap();
    fs::write(home.at(PROJECT), "{}").unwrap();
    for (file, another) in [
        (
            OPEN_CODE,
            r#"{"mcp":{"servers":{"ai-usage-memory":{"type":"local","command":["another"]}}}}"#,
        ),
        (
            PROJECT,
            r#"{"mcpServers":{"ai-usage-memory":{"args":[],"command":"another"}}}"#,
        ),
    ] {
        let write = || fs::write(home.at(file), another).unwrap();
        let said = behind_another(&home, file, write);
        assert!(said.starts_with(REFUSED), "{file}: {said}");
        assert_eq!(fs::read_to_string(home.at(file)).unwrap(), another);
    }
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
    assert_eq!(
        behind_another(&home, OPEN_CODE, replace),
        "ai-usage MCP registration failed.\n"
    );
    let moved = home.at(".config/moved/opencode.json");
    assert_eq!(fs::read_to_string(moved).unwrap(), "{}");
}

/// A home whose Codex has these servers, and this program as well once it was told to add it.
fn with_codex(servers: &[Value]) -> Home {
    let home = Home::new();
    for name in OWN {
        fs::create_dir(home.at(name)).unwrap();
    }
    fs::create_dir(home.at(".codex")).unwrap();
    symlink("/bin/sh", home.at("programs/codex")).unwrap();
    let ours = codex_has("ai-usage-memory", program().to_str().unwrap(), &[]);
    let (before, after) = (json!(servers), json!([servers, &[ours]].concat()));
    let script = format!(
        "if [ $1 = add ]; then : > added; exit; fi
        if [ -e added ]; then printf '%s\\n' '{after}'; else printf '%s\\n' '{before}'; fi"
    );
    fs::write(home.at("work/mcp"), script).unwrap();
    home
}

/// A server as Codex lists it.
fn codex_has(name: &str, command: &str, arguments: &[&str]) -> Value {
    let transport = json!({ "type": "stdio", "command": command, "args": arguments, "env": { "TOKEN": PRIVATE } });
    json!({ "name": name, "enabled": true, "transport": transport })
}

fn with_project(servers: &Value) -> Home {
    let home = Home::new();
    for name in ["project", "state", "temporary", "work"] {
        fs::create_dir(home.at(name)).unwrap();
    }
    fs::write(home.at(PROJECT), json!({ "mcpServers": servers }).to_string()).unwrap();
    home
}

/// The code of a registration in this client, and what it says on both outputs.
fn said(home: &Home, client: &str) -> (Option<i32>, String, String) {
    let mut registration = register(home);
    registration.arg(client);
    if client == "json" {
        registration.arg(home.at(PROJECT));
    }
    let output = registration.output().unwrap();
    let [said, told] = [output.stdout, output.stderr].map(|text| String::from_utf8(text).unwrap());
    (output.status.code(), said, told)
}

/// Every person meets this whose client starts the tool server of the TypeScript application.
#[test]
fn whoever_has_another_entry_of_that_name_is_told_what_to_change() {
    let old = ["/x/whisper/bun", "/x/whisper/apps/mcp/src/main.ts"];
    let program = program();
    let program = program.to_str().unwrap();
    let mcp_servers =
        json!({ "ai-usage-memory": { "command": old[0], "args": [old[1]], "env": { "TOKEN": PRIVATE } } });
    let local = json!({ "type": "local", "command": old, "environment": { "TOKEN": PRIVATE } });
    let in_servers = json!({ "mcp": { "servers": { "ai-usage-memory": local } } }).to_string();
    let in_the_older_place = json!({ "mcp": { "ai-usage-memory": local } }).to_string();
    let in_both_files = with_open_code("{}");
    fs::write(
        in_both_files.at(".config/opencode/opencode.jsonc"),
        format!("// mine\n{in_servers}"),
    )
    .unwrap();
    for (home, client, entry, setting) in [
        (
            with_codex(&[codex_has("ai-usage-memory", old[0], &old[1..])]),
            "codex",
            "config.toml of Codex has an entry [mcp_servers.ai-usage-memory]",
            format!("command = \"{program}\" in it, take its args away and have it enabled"),
        ),
        (
            with_project(&mcp_servers),
            "json",
            ".mcp.json has an entry mcpServers.ai-usage-memory",
            format!("\"command\": \"{program}\" and \"args\": [] in it"),
        ),
        (
            with_open_code(&in_servers),
            "opencode",
            "opencode.json of OpenCode has an entry mcp.servers.ai-usage-memory",
            format!("\"command\": [\"{program}\"] in it and have it enabled"),
        ),
        (
            with_open_code(&in_the_older_place),
            "opencode",
            "opencode.json of OpenCode has an entry mcp.ai-usage-memory",
            format!("\"command\": [\"{program}\"] in it and have it enabled"),
        ),
        (
            in_both_files,
            "opencode",
            "opencode.jsonc of OpenCode has an entry mcp.servers.ai-usage-memory",
            format!("\"command\": [\"{program}\"] in it and have it enabled"),
        ),
    ] {
        let expected = format!(
            "ai-usage MCP registration changed nothing: {entry} that differs from the one of this program.\n\
             To have that entry start this program, set {setting}. If it has that already, nothing is left to do.\n\
             Edit it, do not delete it: whatever else is below it, such as the approval of a tool, would go with it.\n"
        );
        assert_eq!(said(&home, client), (Some(2), REFUSED.to_owned(), expected));
    }
}

/// The guide has people call it `ai-usage`, and then the client has both servers.
#[test]
fn whoever_has_the_old_server_under_another_name_is_told_that_there_are_two() {
    const OLD: [&str; 2] = ["bun", "/x/whisper/apps/mcp/src/main.ts"];
    let program = program();
    let program = program.to_str().unwrap();
    let project = json!({ "whisper": { "command": OLD[0], "args": ["--no-env-file", OLD[1]] } });
    let other = json!({ "type": "local", "command": ["bun", "/x/whisper/main.ts"] });
    let old = json!({ "type": "local", "command": OLD });
    for (home, client, file, setting) in [
        (
            with_codex(&[
                codex_has("other", "bun", &["run"]),
                codex_has(PRIVATE, OLD[0], &OLD[1..]),
            ]),
            "codex",
            "config.toml of Codex",
            format!("command = \"{program}\" in it, take its args away and have it enabled"),
        ),
        (
            with_project(&project),
            "json",
            ".mcp.json",
            format!("\"command\": \"{program}\" and \"args\": [] in it"),
        ),
        (
            with_open_code(&json!({ "mcp": { "servers": { "other": other, "whisper": old } } }).to_string()),
            "opencode",
            "opencode.json of OpenCode",
            format!("\"command\": [\"{program}\"] in it and have it enabled"),
        ),
        (
            with_open_code(&json!({ "mcp": { "whisper": old } }).to_string()),
            "opencode",
            "opencode.json of OpenCode",
            format!("\"command\": [\"{program}\"] in it and have it enabled"),
        ),
    ] {
        let expected = format!(
            "{file} also has an entry that starts an apps/mcp/src/main.ts. If that is the earlier tool server of \
             ai-usage, the client has the same tools twice: keep one of the two.\n\
             To keep that entry with whatever else is below it, set {setting}. Then delete ai-usage-memory.\n"
        );
        // It is registered as before, and told each time.
        assert_eq!(said(&home, client), (Some(0), CREATED.to_owned(), expected.clone()));
        assert_eq!(said(&home, client), (Some(0), UNCHANGED.to_owned(), expected));
    }

    // Nothing starts it there.
    let mut off = codex_has(PRIVATE, OLD[0], &OLD[1..]);
    off["enabled"] = json!(false);
    let disabled = json!({ "type": "local", "command": OLD, "disabled": true });
    for (home, client) in [
        (with_codex(&[off]), "codex"),
        (
            with_open_code(&json!({ "mcp": { "servers": { "whisper": disabled } } }).to_string()),
            "opencode",
        ),
    ] {
        assert_eq!(said(&home, client), (Some(0), CREATED.to_owned(), String::new()));
    }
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
        // It would stay for ever. Its number may already be the one of another program, so it gets no signal.
        let is_left = test_kill_process(codex).is_ok();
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
