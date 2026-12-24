//! The Sessions of this machine, which an engine reads again before they are exported or merged.
#![allow(clippy::unwrap_used, reason = "a fixture that cannot be made fails its test")]

mod support;

use std::collections::BTreeMap;
use std::fs::{
    Permissions, create_dir, create_dir_all, metadata, read_dir, read_to_string, remove_file, set_permissions,
    symlink_metadata, write,
};
use std::io::pipe;
use std::ops::RangeInclusive;
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use ai_usage_platform::clock::Clock;
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use support::content::{Content, make};
use support::{Answer, GENERATED_AT, INSTANCE, Machine, answering, status};
use uuid::Uuid;

/// See `golden/make-local.js`.
#[derive(Deserialize)]
struct Golden {
    answers: Vec<Expected>,
    files: BTreeMap<String, String>,
    now: Timestamp,
    stores: BTreeMap<String, Content>,
}

#[derive(Deserialize)]
struct Expected {
    arguments: Vec<String>,
    code: i32,
    /// What the engine was asked for, if it was asked.
    command: Option<Value>,
    outcome: Option<Value>,
    stderr: String,
    stdout: String,
    store: String,
    /// The permissions and the text of the file that was written, if one was.
    written: Option<String>,
}

/// Answers with `outcome`, and keeps what it was asked for.
const ENGINE: &str = r#"printf '%s' "$1" > request
id=${1#*'"commandId":"'}
read -r outcome < outcome
printf '%s\n' "${outcome%%<command>*}${id%%'"'*}${outcome#*<command>}"
"#;

#[test]
fn the_sessions_of_this_machine_are_exported_and_merged_as_the_reference_does_it() {
    let golden: Golden = serde_json::from_str(include_str!("golden/local.json")).unwrap();
    let of_machine = |text: &str, machine: &Machine| text.replace("<home>", machine.at("work").to_str().unwrap());
    let machine_with = |(name, content): (&String, &Content)| {
        let machine = Machine::new();
        make(&machine.paths().database, content, &Clock::frozen(golden.now));
        move_sessions(&machine, "<home>", &machine.at("work"));
        machine.engine(ENGINE);
        create_dir(machine.at("work/directory")).unwrap();
        create_dir(machine.at("work/locked")).unwrap();
        set_permissions(machine.at("work/locked"), Permissions::from_mode(0o500)).unwrap();
        symlink("nowhere", machine.at("work/dangling")).unwrap();
        symlink("laptop.json", machine.at("work/link.json")).unwrap();
        link_worktree(&machine);
        for (name, text) in &golden.files {
            write(machine.at("work").join(name), of_machine(text, &machine)).unwrap();
        }
        (name.clone(), machine)
    };
    let machines: BTreeMap<String, Machine> = golden.stores.iter().map(machine_with).collect();
    let clock = Clock::from_environment().unwrap();
    for expected in &golden.answers {
        let machine = &machines[&expected.store];
        let what = format!("{:?} on `{}`", expected.arguments, expected.store);
        if let Some(outcome) = &expected.outcome {
            write(machine.at("work/outcome"), format!("{outcome}\n")).unwrap();
        }
        let begun = clock.now();
        let output = machine.command("").args(&expected.arguments).output().unwrap();
        let answer = Answer::of(output);
        let database = machine.paths().database;
        let told =
            unnamed(&answer.stderr).replace(database.to_str().unwrap(), "<home>/.config/ai-usage/usage-store.sqlite");
        assert_eq!(
            (answer.code, told),
            (Some(expected.code), expected.stderr.clone()),
            "{what}"
        );
        let made = made_at(golden.now, begun..=clock.now(), answer.stdout);
        assert_eq!(made, expected.stdout, "{what}");
        assert_eq!(asked(machine), expected.command, "{what}");
        assert_eq!(written(machine, &expected.arguments), expected.written, "{what}");
        assert_eq!(temporary_files(&machine.at("work")), [""; 0], "{what}");
        for (name, text) in &golden.files {
            let kept = read_to_string(machine.at("work").join(name)).unwrap();
            assert!(kept == of_machine(text, machine), "{what} changed {name}");
        }
    }
}

/// Says that no Session was read, and nothing of why. The engine has every source, or none.
fn failing(is_ported: bool) -> String {
    let mut status = status();
    if !is_ported {
        for source in status["sourceControl"]["sources"].as_array_mut().unwrap() {
            source["availability"] = json!("unsupported");
        }
    }
    answering(&json!({
        "completion": {
            "command": "collect-fresh-report",
            "commandId": "<command>",
            "completedAt": GENERATED_AT,
            "error": { "code": "command-failed", "message": "The collection failed." },
            "state": "failed",
        },
        "instanceId": INSTANCE,
        "kind": "command-completed",
        "protocolVersion": 5,
        "status": status,
    }))
}

/// What is stored is no answer: nobody could tell that it is an old one.
#[test]
fn nothing_is_exported_or_merged_that_the_engine_did_not_read() {
    let machine = Machine::new();
    machine.fill();
    write(machine.at("work/out.json"), "before").unwrap();
    machine.engine("exit 9");
    let before = machine.files();
    for (line, family) in [
        ("snapshot --out out.json", "snapshot"),
        ("merge --local", "merge --local"),
        ("merge --payload-json --local", "merge --local"),
        ("projects list --local --paths", "projects list --local"),
    ] {
        machine.engine(&failing(true));
        assert_eq!(machine.run(line), Answer::failed("The collection failed."), "{line}");
        machine.engine(&failing(false));
        let not_ported = Answer {
            code: Some(64),
            stdout: String::new(),
            stderr: format!(
                "The Rust command line does not have the command `{family}` yet. Use the TypeScript application.\n"
            ),
        };
        assert_eq!(machine.run(line), not_ported, "{line}");
    }
    assert_eq!(read_to_string(machine.at("work/out.json")).unwrap(), "before");
    machine.engine("exit 9");
    assert_eq!(machine.files(), before);
    // An engine that is asked would fail in other words.
    for line in ["merge --local none.json", "projects list --paths --local none.json"] {
        assert_eq!(
            machine.run(line),
            Answer::failed("Cannot read usage snapshot file: none.json"),
            "{line}"
        );
    }
}

/// The report from before is there and complete, and nobody could tell that Sessions are missing.
#[test]
fn an_old_report_is_not_given_for_one_that_could_not_be_published() {
    let machine = Machine::new();
    machine.install_engine();
    let history = r#"{"display":"Begin","project":"/work","sessionId":"one","timestamp":1777629600000}"#;
    create_dir_all(machine.at("home/.claude")).unwrap();
    write(machine.at("home/.claude/history.jsonl"), history).unwrap();
    let out = machine.at("work/out.json");
    assert_eq!(machine.run("snapshot --out out.json").code, Some(0));
    write(&out, "before").unwrap();
    let store = Connection::open(machine.paths().database).unwrap();
    let growing = "WITH RECURSIVE numbers (number) AS (
                     SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < 50001
                   )
                   INSERT INTO usage_rows (
                     origin_machine_id, harness_key, source_session_id, source_fingerprint, source_authority, row_key,
                     content_hash, row_json, machine_label, status, active_date, project, model, token_total,
                     first_seen_at, last_seen_at, updated_at
                   )
                   SELECT origin_machine_id, 'codex', source_session_id, source_fingerprint, source_authority,
                          'copy-' || number, content_hash, row_json, machine_label, status, active_date, project, model,
                          token_total, first_seen_at, last_seen_at, updated_at
                   FROM numbers, usage_rows";
    assert_eq!(store.execute(growing, []).unwrap(), 50_001);
    // As the engine leaves them, or it would write their names first.
    let named = "UPDATE usage_rows SET fleet_metadata_valid = 1,
                   machine_label = (SELECT machine_label FROM usage_rows WHERE harness_key = 'claude')";
    assert_eq!(store.execute(named, []).unwrap(), 50_002);
    let changed = "UPDATE usage_store_metadata SET value = value + 1 WHERE key = 'generation'";
    assert_eq!(store.execute(changed, []).unwrap(), 1);
    drop(store);
    let too_large = "The stored Sessions are more than a usage report can have, which is 50,000 Sessions and 128 MiB. \
                     No new report is published until there are fewer.";
    // An engine that is started for this command.
    assert_eq!(machine.run("snapshot --out out.json"), Answer::failed(too_large));
    // The clients of an engine that goes on have one text for every command that failed.
    let engine = machine.at("installation/bin/ai-usage-engine");
    let _serving = machine.serve(engine, &["serve", "--port", "0"]);

    for line in [
        "snapshot --out out.json",
        "snapshot --out out.json --harness claude",
        "merge --local",
        "merge --payload-json --local",
        "projects list --local --paths",
        "report --json",
    ] {
        assert_eq!(
            machine.run(line),
            Answer::failed("Usage engine command failed."),
            "{line}"
        );
    }
    assert_eq!(read_to_string(out).unwrap(), "before");
    // What is asked for as it is stored says no more than that.
    assert_eq!(machine.run("report --stored --json").code, Some(0));
}

/// Makes `linked` a worktree of `repository`. Returns where it is, and what the repository has of it.
fn link_worktree(machine: &Machine) -> [PathBuf; 2] {
    let own = machine.at("work/repository/.git/worktrees/linked");
    create_dir_all(&own).unwrap();
    write(own.join("commondir"), "../..\n").unwrap();
    let linked = machine.at("work/linked");
    create_dir(&linked).unwrap();
    write(linked.join(".git"), format!("gitdir: {}\n", own.display())).unwrap();
    [linked, own]
}

/// The Sessions that ran in one directory ran in another one.
fn move_sessions(machine: &Machine, from: &str, to: &Path) {
    let store = Connection::open(machine.paths().database).unwrap();
    let moved = store.execute(
        "UPDATE served_report_rows SET source_row_json = replace(source_row_json, ?1, ?2)
         WHERE instr(source_row_json, ?1) > 0",
        [from, to.to_str().unwrap()],
    );
    assert!(moved.is_ok());
}

#[test]
fn the_work_in_a_linked_worktree_counts_for_its_repository() {
    let machine = with_sessions();
    let [linked, own] = link_worktree(&machine);
    move_sessions(&machine, "/synthetic/tool", &linked);

    let repository = machine.at("work/repository");
    let answer = machine.run("merge --local --payload-json");
    assert_eq!(answer.code, Some(0), "{}", answer.stderr);
    // The Session itself still says where it ran.
    let found = |path: &Path| {
        answer
            .stdout
            .contains(&format!("\"id\":\"machine-1|{}\"", path.display()))
    };
    assert!(found(&repository) && !found(&linked), "{}", answer.stdout);
    let answer = machine.run("projects list --local --paths");
    assert!(answer.stdout.contains("\nrepository "), "{}", answer.stdout);

    // The root has no name, so the project keeps the one it has.
    write(own.join("commondir"), "/.git\n").unwrap();
    let answer = machine.run("projects list --local --paths");
    let of_the_root = |line: &str| line.starts_with("raw ") && line.trim_end().ends_with(" /");
    assert!(answer.stdout.lines().any(of_the_root), "{}", answer.stdout);

    // An export is read where these directories are not.
    assert_eq!(machine.run("snapshot --out out.json").code, Some(0));
    let export = read_to_string(machine.at("work/out.json")).unwrap();
    assert!(export.contains(&format!("\"sourcePath\": \"{}\"", linked.display())));
}

/// The name of a project of this machine was cut in the middle of a character, and a file holds all 32 characters that could
/// tell it apart from others.
#[test]
fn files_that_leave_no_mark_for_this_machine_are_not_named() {
    let machine = with_sessions();
    let golden: Golden = serde_json::from_str(include_str!("golden/local.json")).unwrap();
    let marks: String = ('\u{fdd0}'..='\u{fdef}').collect();
    let file = &golden.files["laptop.json"];
    let marked = file.replace(r#""project":"atlas""#, &format!(r#""project":"{marks}""#));
    assert_ne!(&marked, file);
    write(machine.at("work/marked.json"), marked).unwrap();
    assert_eq!(machine.run("merge marked.json --json").code, Some(0));
    let refusal = Answer::failed("The Sessions of this machine cannot be read beside the ones of these files.");
    assert_eq!(machine.run("merge --local marked.json"), refusal);
    assert_eq!(machine.run("projects list --local --paths marked.json"), refusal);
}

/// The current revision does not take the place of the one that the engine just published.
#[test]
fn another_revision_is_not_exported_or_merged() {
    let machine = with_sessions();
    let outcome = read_to_string(machine.at("work/outcome")).unwrap();
    assert!(outcome.contains("\"revision-1\""), "{outcome}");
    let other = outcome.replace("\"revision-1\"", "\"revision-2\"");
    write(machine.at("work/outcome"), other).unwrap();
    for line in [
        "snapshot --out out.json",
        "merge --local",
        "projects list --local --paths",
    ] {
        let answer = machine.run(line);
        assert_eq!((answer.code, answer.stdout.as_str()), (Some(1), ""), "{line}");
        assert!(
            answer.stderr.ends_with("Revision revision-2 is unavailable\n"),
            "{line}: {}",
            answer.stderr
        );
    }
    assert!(!machine.at("work/out.json").exists());
}

/// Nobody may read what is said of it. As the reference, the program only fails for its warnings.
#[test]
fn an_export_is_there_when_nobody_listens() {
    let machine = with_sessions();
    for (is_output, code) in [(true, 0), (false, 1)] {
        let (reader, writer) = pipe().unwrap();
        drop(reader);
        let mut command = machine.command("snapshot --out out.json");
        if is_output {
            command.stdout(writer);
        } else {
            command.stderr(writer);
        }
        assert_eq!(command.output().unwrap().status.code(), Some(code));
        assert!(written(&machine, &["--out", "out.json"].map(str::to_owned)).is_some());
    }
}

/// A machine with Sessions, and an engine that finds nothing new.
fn with_sessions() -> Machine {
    let golden: Golden = serde_json::from_str(include_str!("golden/local.json")).unwrap();
    let machine = Machine::new();
    let content = &golden.stores["published"];
    make(&machine.paths().database, content, &Clock::frozen(golden.now));
    machine.engine(ENGINE);
    let outcome = golden.answers.iter().find_map(|answer| answer.outcome.as_ref());
    write(machine.at("work/outcome"), format!("{}\n", outcome.unwrap())).unwrap();
    machine
}

/// Of an exported file, what the goldens cannot hold.
#[derive(Deserialize)]
struct Exported {
    #[serde(rename = "snapshotId")]
    id: Uuid,
    source: ExportedFrom,
}

#[derive(Deserialize)]
struct ExportedFrom {
    hostname: String,
    platform: String,
}

#[test]
fn an_export_names_its_machine_and_has_an_id_of_its_own() {
    let machine = with_sessions();
    let exports: [Exported; 2] = std::array::from_fn(|_| {
        assert_eq!(machine.run("snapshot --out out.json").code, Some(0));
        serde_json::from_str(&read_to_string(machine.at("work/out.json")).unwrap()).unwrap()
    });
    let host = rustix::system::uname().nodename().to_string_lossy().into_owned();
    for export in &exports {
        assert_eq!(export.source.hostname, host);
        assert_eq!(export.source.platform, std::env::consts::OS);
        assert_eq!(export.id.get_version_num(), 4);
    }
    assert_ne!(exports[0].id, exports[1].id);
}

/// The system would end the program there and then, without a word and with a piece of the file beside its place.
#[test]
fn an_export_beyond_the_largest_file_of_the_person_fails_like_any_other() {
    let machine = with_sessions();
    write(machine.at("work/out.json"), "before").unwrap();
    // Whoever reads the store next makes no file for it that is larger than that.
    let store = Connection::open(machine.paths().database).unwrap();
    let revisions: u32 = store
        .query_row("SELECT count(*) FROM served_report_revisions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(revisions, 1);
    let line = format!(
        "ulimit -f 8; exec '{}' snapshot --out out.json",
        machine.program().display()
    );
    let output = Command::new("/bin/sh")
        .args(["-c", &line])
        .env_clear()
        .envs(machine.environment())
        .current_dir(machine.at("work"))
        .output()
        .unwrap();
    let refused = Answer::failed("writeFile out.json: EFBIG: file too large, write");
    assert_eq!(Answer::of(output), refused);
    assert_eq!(read_to_string(machine.at("work/out.json")).unwrap(), "before");
    assert_eq!(temporary_files(&machine.at("work")), [""; 0]);
}

/// It holds the names of projects and Sessions, whatever the person allows for other files.
#[test]
fn an_export_is_for_one_person_only() {
    let machine = with_sessions();
    let out = machine.at("work/out.json");
    for mask in ["0", "0777"] {
        write(&out, "before").unwrap();
        set_permissions(&out, Permissions::from_mode(0o644)).unwrap();
        let line = format!(
            "umask {mask}; exec '{}' snapshot --out out.json",
            machine.program().display()
        );
        let status = Command::new("/bin/sh")
            .args(["-c", &line])
            .env_clear()
            .envs(machine.environment())
            .current_dir(machine.at("work"))
            .stderr(Stdio::null())
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert_eq!((status.code(), permissions_of(&out)), (Some(0), 0o600), "{mask}");
        assert!(
            read_to_string(&out)
                .unwrap()
                .starts_with("{\n  \"schemaVersion\": 3,\n"),
            "{mask}"
        );
    }
}

/// The files that take the place of another one when they are whole.
fn temporary_files(directory: &Path) -> Vec<String> {
    let mut found = Vec::new();
    for entry in read_dir(directory).unwrap().map(Result::unwrap) {
        let name = entry.file_name().into_string().unwrap();
        if entry.file_type().unwrap().is_dir() {
            found.extend(temporary_files(&entry.path()));
        } else if name.ends_with(".tmp") {
            found.push(name);
        }
    }
    found
}

/// Takes the process and the id out of the names of temporary files.
fn unnamed(text: &str) -> String {
    let mut pieces: Vec<String> = text.split(".tmp'").map(str::to_owned).collect();
    let last = pieces.pop().unwrap();
    for piece in &mut pieces {
        let mut parts = piece.rsplitn(3, '.');
        let (id, process, rest) = (parts.next().unwrap(), parts.next().unwrap(), parts.next().unwrap());
        assert!(Uuid::parse_str(id).is_ok() && process.parse::<u32>().is_ok(), "{text}");
        *piece = format!("{rest}.<process>.<id>.tmp'");
    }
    pieces.push(last);
    pieces.concat()
}

/// A payload says when it was made. This gives it the moment of the goldens, if it was made in this time.
fn made_at(now: Timestamp, time: RangeInclusive<Timestamp>, stdout: String) -> String {
    const MEMBER: &str = "{\"generatedAt\":\"";
    let Some((made, rest)) = stdout.strip_prefix(MEMBER).and_then(|rest| rest.split_once('"')) else {
        return stdout;
    };
    let made_ms = made.parse::<Timestamp>().unwrap().as_millisecond();
    let time = time.start().as_millisecond()..=time.end().as_millisecond();
    assert!(time.contains(&made_ms), "{made}");
    format!("{MEMBER}{now:.3}\"{rest}")
}

/// What the engine was asked for since the last time.
fn asked(machine: &Machine) -> Option<Value> {
    let path = machine.at("work/request");
    let request = read_to_string(&path).ok()?;
    remove_file(path).unwrap();
    let request: Value = serde_json::from_str(&request).unwrap();
    Some(request["command"].clone())
}

/// The file that was written. It is taken away, and has names in place of what is new each time.
fn written(machine: &Machine, arguments: &[String]) -> Option<String> {
    let out = arguments.iter().position(|word| word == "--out")? + 1;
    let path = machine.at("work").join(arguments.get(out)?);
    let text = read_to_string(&path).ok()?;
    assert!(symlink_metadata(&path).unwrap().is_file(), "{path:?} is still a link");
    let mode = permissions_of(&path);
    remove_file(path).unwrap();
    let mut lines: Vec<&str> = text.split('\n').collect();
    for line in &mut lines {
        // The answers were made on Linux.
        if cfg!(target_os = "macos") && *line == "    \"platform\": \"macos\"," {
            *line = "    \"platform\": \"linux\",";
        } else if line.starts_with("  \"snapshotId\": ") {
            *line = "  \"snapshotId\": \"<id>\",";
        } else if line.starts_with("    \"hostname\": ") {
            *line = "    \"hostname\": \"<host>\"";
        }
    }
    Some(format!("{mode:o} {}", lines.join("\n")))
}

fn permissions_of(path: &Path) -> u32 {
    metadata(path).unwrap().permissions().mode() & 0o777
}
