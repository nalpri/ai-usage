//! The program from the outside: its exit codes, what it writes where, and what it leaves on the machine. An engine that
//! it starts is a shell script of the test.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "a fixture that cannot be made and a program that does not end fail the test"
)]

mod support;

use std::fs::{OpenOptions, read_to_string, write};
use std::io::{PipeReader, PipeWriter, Read as _, Write as _};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use rusqlite::Connection;
use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
use rustix::process::{Pid, Signal, kill_process, test_kill_process};
use serde_json::{Value, json};
use support::{Answer, INSTANCE, Machine, answering, installed, source, status, told};

/// Longer than anything here should ever need.
const LONGEST: Duration = Duration::from_secs(30);

const UNAVAILABLE: &str = "Usage engine is unavailable.";
const TABLE: &str = "═══ Codex subscription quota ═══
  plan: pro   observed 2026-07-29 14:00  stale
  5h                 ████░░░░░░░░░░░░░░░░ 20%

  Percentages are consumed usage, from the newest durable observation of each provider.
";

/// What an engine writes after it asked every provider.
fn collected() -> Value {
    let sources = [
        SourceId::CodexUsageLimits,
        SourceId::ClaudeUsageLimits,
        SourceId::OpencodeUsageLimits,
    ];
    let publication = json!({ "publishedAt": support::GENERATED_AT, "revision": "revision-1" });
    json!({
        "completion": {
            "command": "collect-fresh-quota",
            "commandId": "<command>",
            "completedAt": support::GENERATED_AT,
            "output": { "kind": "collection", "publication": publication, "sources": sources.map(source) },
            "state": "succeeded",
        },
        "instanceId": INSTANCE,
        "kind": "command-completed",
        "protocolVersion": 5,
        "status": status(),
    })
}

fn collected_with(pointer: &str, value: Value) -> Value {
    let mut outcome = collected();
    *outcome.pointer_mut(pointer).unwrap() = value;
    outcome
}

/// Leaves a sign that an engine was started, which most tests do not want.
const STARTED: &str = ": > \"$AI_USAGE_TEMP_ROOT/started\"\nexit 9\n";

fn finish(mut child: Child) -> Answer {
    // What it writes here fits in a pipe, so it can end before it is read.
    wait_for("the end of the program", || child.try_wait().unwrap().is_some());
    Answer::of(child.wait_with_output().unwrap())
}

fn wait_for(what: &str, mut is_there: impl FnMut() -> bool) {
    let begun = Instant::now();
    while !is_there() {
        assert!(begun.elapsed() < LONGEST, "{what} did not happen");
        sleep(Duration::from_millis(5));
    }
}

fn pid_of(child: &Child) -> Pid {
    Pid::from_raw(i32::try_from(child.id()).unwrap()).unwrap()
}

#[test]
fn an_empty_machine_stays_empty() {
    let machine = Machine::new();
    let nothing = "No stored provider usage-limit observation is available.\n";
    for (line, code, stdout, stderr) in [
        ("--help", 0, None, ""),
        ("quota --live -h", 0, None, ""),
        ("quota --stored", 0, Some(nothing), ""),
        (
            "quota --history",
            0,
            Some("No stored provider quota history in the last 7d.\n"),
            "",
        ),
        ("quota --live", 1, Some(""), "Error: Unknown option for quota: --live\n"),
        (
            "delegation list",
            64,
            Some(""),
            "The Rust command line does not have the command `delegation` yet. Use the TypeScript application.\n",
        ),
        ("--since 24", 1, Some(""), "Error: --since expects e.g. 24h, 30d, 12w\n"),
    ] {
        let answer = machine.run(line);
        assert_eq!((answer.code, answer.stderr.as_str()), (Some(code), stderr), "{line}");
        match stdout {
            Some(stdout) => assert_eq!(answer.stdout, stdout, "{line}"),
            None => assert!(answer.stdout.starts_with("ai-usage "), "{line}: {}", answer.stdout),
        }
    }
    assert!(machine.files().is_empty());
}

#[test]
fn an_argument_that_is_no_text_is_refused() {
    use std::os::unix::ffi::OsStrExt as _;
    let machine = Machine::new();
    let mut command = machine.command("quota");
    command.arg(std::ffi::OsStr::from_bytes(b"--\xffjson"));
    let answer = Answer::of(command.output().unwrap());
    assert_eq!(answer, Answer::failed("Unknown option for quota: --\u{fffd}json"));
    let answer = Answer::of(machine.command("quota").arg("").output().unwrap());
    assert_eq!(answer, Answer::failed("Unknown option for quota: "));
}

#[test]
fn an_environment_that_cannot_be_used_is_refused_before_anything_else() {
    let machine = Machine::new();
    let log_directory = "AI_USAGE_LOG_DIR must be unset or an absolute path.";
    for (name, value, message) in [
        ("AI_USAGE_LOG_DIR", "logs", log_directory),
        ("AI_USAGE_LOG_DIR", "", log_directory),
        (
            "AI_USAGE_DATABASE_PATH",
            "usage.sqlite",
            "Usage database path must be an absolute path.",
        ),
    ] {
        for line in ["--help", "quota --stored", "quota --live"] {
            let answer = Answer::of(machine.command(line).env(name, value).output().unwrap());
            assert_eq!(answer, Answer::failed(message), "{name}={value} {line}");
        }
    }
    assert!(machine.files().is_empty());
}

/// Another program must know that it did not get the whole document. A person who left has seen enough.
#[test]
fn only_a_document_needs_a_reader() {
    let machine = Machine::new();
    machine.fill();
    let no_space = "The output could not be written: No space left on device (os error 28)";
    for (line, left, full) in [
        ("--help", None, None),
        ("quota --stored", None, None),
        ("quota --history", None, None),
        (
            "quota --stored --json",
            Some("EPIPE: broken pipe, write"),
            Some(no_space),
        ),
    ] {
        let expected = |failure: Option<&str>| {
            failure.map_or_else(
                || Answer {
                    code: Some(0),
                    stdout: String::new(),
                    stderr: String::new(),
                },
                Answer::failed,
            )
        };
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        let child = machine
            .command(line)
            .stdout(writer)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        assert_eq!(finish(child), expected(left), "{line}, closed pipe");
        let device = OpenOptions::new().write(true).open("/dev/full").unwrap();
        let child = machine
            .command(line)
            .stdout(device)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        assert_eq!(finish(child), expected(full), "{line}, full disk");
    }
    // The log is about what the commands found. The exit code says that nobody read it.
    let outcomes: Vec<Value> = machine.events().iter().map(|event| event["outcome"].clone()).collect();
    assert_eq!(outcomes, vec![json!("success"); 6]);
}

/// Nothing is wrong with the sources, so there is no warning to write, and that must not hide what was not written.
#[test]
fn a_document_of_a_refresh_needs_a_reader_too() {
    let machine = Machine::new();
    machine.fill();
    machine.engine(&answering(&collected()));
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let child = machine
        .command("quota --json")
        .stdout(writer)
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    assert_eq!(finish(child), Answer::failed("EPIPE: broken pipe, write"));
    assert_eq!(machine.events()[0]["outcome"], "success");
}

/// A pipe that takes nothing more until somebody reads the bytes that are in it.
fn full_pipe() -> (PipeReader, PipeWriter, usize) {
    let (reader, mut writer) = std::io::pipe().unwrap();
    waits(&writer, false);
    let mut length = 0;
    for size in [4096, 1] {
        while let Ok(written) = writer.write(&vec![b'.'; size]) {
            length += written;
        }
    }
    waits(&writer, true);
    (reader, writer, length)
}

/// Whether a write to a full pipe waits, or fails at once. All who share the pipe share this.
fn waits(pipe: &PipeWriter, does_wait: bool) {
    let mut flags = fcntl_getfl(pipe).unwrap();
    flags.set(OFlags::NONBLOCK, !does_wait);
    fcntl_setfl(pipe, flags).unwrap();
}

/// What was written after the first bytes.
fn read_after(mut pipe: PipeReader, length: usize) -> String {
    let mut text = String::new();
    pipe.read_to_string(&mut text).unwrap();
    text.split_off(length)
}

/// Waits until the program takes this signal. Before that, it would die of it.
fn wait_for_ears(child: &Child, signal: Signal) {
    let status = format!("/proc/{}/status", child.id());
    wait_for("the program to listen", || {
        let status = read_to_string(&status).unwrap();
        let caught = status.lines().find_map(|line| line.strip_prefix("SigCgt:")).unwrap();
        u64::from_str_radix(caught.trim(), 16).unwrap() >> (signal.as_raw() - 1) & 1 == 1
    });
}

#[test]
fn nothing_is_lost_in_a_pipe_that_is_full_for_a_while() {
    let machine = Machine::new();
    machine.fill();
    for line in ["--help", "quota --stored", "quota --stored --json"] {
        let expected = machine.run(line).stdout;
        for does_wait in [true, false] {
            let (reader, writer, length) = full_pipe();
            waits(&writer, does_wait);
            let mut child = machine
                .command(line)
                .stdout(writer)
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            sleep(Duration::from_millis(300));
            assert!(child.try_wait().unwrap().is_none(), "{line} did not wait");
            let written = read_after(reader, length);
            assert_eq!(
                finish(child),
                Answer {
                    code: Some(0),
                    stdout: String::new(),
                    stderr: String::new()
                }
            );
            // The feed says when it was made.
            let without_time = |text: &str| text.split("\"providers\"").last().unwrap().to_owned();
            assert_eq!(without_time(&written), without_time(&expected), "{line}");
        }
    }
}

#[test]
fn a_program_that_waits_for_its_reader_still_listens() {
    let machine = Machine::new();
    let (hang_up, interrupt, terminate) = ((Signal::HUP, 129), (Signal::INT, 130), (Signal::TERM, 143));
    // It waits for its reader until one of them comes again, whatever came in between. Nobody may ever read when the
    // terminal was closed.
    for (told, does_end) in [
        (vec![interrupt], false),
        (vec![terminate], false),
        (vec![interrupt, terminate], false),
        (vec![hang_up], true),
        (vec![interrupt, hang_up], true),
        (vec![interrupt, interrupt], true),
        (vec![terminate, terminate], true),
        (vec![interrupt, terminate, interrupt], true),
    ] {
        let (reader, writer, length) = full_pipe();
        let mut child = machine
            .command("--help")
            .stdout(writer)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut code = None;
        for (signal, its_code) in &told {
            assert!(child.try_wait().unwrap().is_none(), "it ended before {signal:?}");
            wait_for_ears(&child, *signal);
            kill_process(pid_of(&child), *signal).unwrap();
            sleep(Duration::from_millis(100));
            code = Some(*its_code);
        }
        if does_end {
            assert_eq!(finish(child).code, code, "{told:?}");
            assert_eq!(read_after(reader, length), "");
        } else {
            assert!(child.try_wait().unwrap().is_none(), "it did not wait for its reader");
            assert_eq!(read_after(reader, length), machine.run("--help").stdout);
            assert_eq!(finish(child).code, code, "{told:?}");
        }
    }
}

#[test]
fn stored_quotas_ask_nobody_and_change_nothing() {
    let machine = Machine::new();
    machine.fill();
    machine.engine(STARTED);
    // An engine at this file would be refused, and one without it started.
    write(machine.at("state/rendezvous.json"), "an engine that cannot be used").unwrap();
    let before = machine.files();
    let table = machine.run("quota --stored --no-color");
    assert_eq!(
        (table.code, table.stdout.as_str(), table.stderr.as_str()),
        (Some(0), TABLE, "")
    );
    let feed = machine.run("quota --json --stored");
    assert_eq!((feed.code, feed.stderr.as_str()), (Some(0), ""));
    let document: Value = serde_json::from_str(&feed.stdout).unwrap();
    assert_eq!(document["providers"][0]["state"], "stale");
    assert_eq!(machine.run("quota --history").code, Some(0));
    assert_eq!(machine.files(), before);
}

#[test]
fn a_refresh_starts_an_engine_for_one_command_and_shows_what_is_stored() {
    let machine = Machine::new();
    machine.fill();
    let mut outcome = collected();
    let sources = outcome.pointer_mut("/completion/output/sources").unwrap();
    sources[0]["lastOutcome"] = json!("failed");
    sources[1]["warnings"] = json!([{ "code": "x", "message": "Read a part." }, { "code": "y" }]);
    sources[1]["lastOutcome"] = json!("timed-out");
    sources[2]["policy"] = json!("disabled");
    let record = "printf '%s\\n' \"$0\" \"$#\" \"$1\" \"$PWD\" \"$HOME\" \"$AI_USAGE_ROOT_DIR\" \"$TZ\" \
                  > \"$AI_USAGE_TEMP_ROOT/seen\"\n";
    machine.engine(&format!("{record}{}", answering(&outcome)));

    let answer = machine.run("quota");
    let warnings = "\nWarnings:\n  ! codex: The source run failed; stored history was preserved.\n  \
                    ! claude: Read a part.\n  ! claude: The source reported a warning.\n  \
                    ! opencode: The source is paused by user policy.\n";
    assert_eq!(
        answer,
        Answer {
            code: Some(0),
            stdout: TABLE.to_owned(),
            stderr: warnings.to_owned()
        }
    );
    let seen = read_to_string(machine.at("temporary/seen")).unwrap();
    let seen: Vec<&str> = seen.lines().collect();
    let places = [machine.at("work"), machine.at("home"), machine.at("installation")];
    let [work, home, installation] = places.each_ref().map(|place| place.to_str().unwrap());
    let request: Value = serde_json::from_str(seen[2]).unwrap();
    assert_eq!(request["command"], json!({ "command": "collect-fresh-quota" }));
    assert_eq!(
        [&seen[..2], &seen[3..]].concat(),
        ["once", "1", work, home, installation, "Europe/Paris"]
    );

    machine.engine(&answering(&collected()));
    let feed = machine.run("quota --json --color");
    assert_eq!((feed.code, feed.stderr.as_str()), (Some(0), ""));
    let document: Value = serde_json::from_str(&feed.stdout).unwrap();
    assert_eq!(document["providers"][0]["key"], "codex");
}

/// A timer that keeps no errors must not take old readings for new ones.
/// Generated from the reference by `tests/golden/make-events.js`.
#[test]
fn the_log_says_how_a_refresh_ended_as_the_typescript_program_does() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("golden/quota-events.json")).unwrap();
    let [empty, filled] = [Machine::new(), Machine::new()];
    filled.fill();
    empty.found();
    let mut seen = [0, 0];
    for case in &cases {
        let is_stored = case["isStored"] == true;
        let machine = if is_stored { &filled } else { &empty };
        let mut outcome = collected();
        for (source, changes) in case["changes"].as_array().unwrap().iter().enumerate() {
            for (member, value) in changes.as_object().unwrap() {
                outcome["completion"]["output"]["sources"][source][member] = value.clone();
            }
        }
        machine.engine(&answering(&outcome));
        machine.run("quota");
        let seen = &mut seen[usize::from(is_stored)];
        *seen += 1;
        let events = machine.events();
        assert_eq!(events.len(), *seen);
        let event = &events[*seen - 1];
        assert_eq!(told(event), case["event"], "{}", case["changes"]);
        assert_eq!(event["resource"]["surface"], "cli");
    }
}

/// Neither answers a person, so only the log says which question it was.
#[test]
fn the_log_says_what_was_asked_of_the_store_and_what_came_of_it() {
    let machine = Machine::new();
    machine.fill();
    let database = machine.at("store/usage.sqlite");
    let store = Connection::open(&database).unwrap();
    store
        .execute_batch(
            "UPDATE provider_quota_observations SET plan = X'00',
               first_observed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour'),
               last_observed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour')",
        )
        .unwrap();
    drop(store);
    for line in ["quota --history 30d", "quota --history 24h"] {
        assert_eq!(machine.run(line).code, Some(0));
    }
    // Somebody else holds the store, and the person does not wait for that.
    let holder = Connection::open(&database).unwrap();
    let hold = "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE held (one)";
    holder.execute_batch(hold).unwrap();
    let child = machine
        .command("quota --stored")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    wait_for_ears(&child, Signal::INT);
    sleep(Duration::from_millis(200));
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
    drop(holder);
    write(&database, "no store").unwrap();
    assert_eq!(machine.run("quota --stored").code, Some(1));

    let events = machine.events().into_iter();
    let told: Vec<_> = events
        .map(|event| (event["outcome"].clone(), event["annotations"].clone()))
        .collect();
    let failed = json!({ "failureKind": "quota-command-failed", "quotaRead": "stored" });
    assert_eq!(
        told,
        [
            (
                json!("success"),
                json!({ "domainOutcome": "partial", "outputCount": 0, "quotaHistoryRange": "30d" })
            ),
            (
                json!("success"),
                json!({ "domainOutcome": "partial", "outputCount": 0, "quotaHistoryRange": "24h" })
            ),
            (json!("failure"), failed.clone()),
            (json!("failure"), failed),
        ]
    );
}

#[test]
fn a_warning_that_cannot_be_written_is_a_failure() {
    let machine = Machine::new();
    machine.fill();
    let stale = collected_with("/completion/output/sources/0/lastOutcome", json!("failed"));
    for (outcome, code) in [(stale, 1), (collected(), 0)] {
        machine.engine(&answering(&outcome));
        let device = OpenOptions::new().write(true).open("/dev/full").unwrap();
        let output = machine
            .command("quota")
            .stderr(device)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let answer = finish(output);
        assert_eq!((answer.code, answer.stdout.as_str()), (Some(code), TABLE));
    }
}

#[test]
fn a_byte_order_mark_is_no_part_of_what_an_engine_writes() {
    let machine = Machine::new();
    machine.fill();
    let mark = "printf '\\357\\273\\277'";
    machine.engine(&format!("{mark}\n{}", answering(&collected())));
    let answer = machine.run("quota");
    assert_eq!(
        (answer.code, answer.stdout.as_str()),
        (Some(0), TABLE),
        "{}",
        answer.stderr
    );
    machine.engine(&format!(
        "{mark} >&2\necho 'usage-engine startupFailureKind=startup-failure' >&2\nexit 1\n"
    ));
    assert_eq!(
        machine.run("quota"),
        Answer::failed("Usage engine foreground process failed (startupFailureKind=startup-failure).")
    );
}

#[test]
fn a_refresh_that_fails_says_why_and_shows_nothing() {
    let machine = Machine::new();
    machine.fill();
    let mut paused = collected();
    for source in paused
        .pointer_mut("/completion/output/sources")
        .unwrap()
        .as_array_mut()
        .unwrap()
    {
        source["policy"] = json!("disabled");
    }
    let rejected = json!({
        "kind": "admission-rejected",
        "result": {
            "commandId": "<command>",
            "error": { "code": "engine-busy", "message": "The engine is busy." },
            "instanceId": INSTANCE,
            "ok": false,
            "protocolVersion": 5,
        },
    });
    let failed = collected_with(
        "/completion",
        json!({
            "command": "collect-fresh-quota",
            "commandId": "<command>",
            "completedAt": support::GENERATED_AT,
            "error": { "code": "command-failed", "message": "The collection failed." },
            "state": "failed",
        }),
    );
    let diagnostic = "echo 'usage-engine startupFailureKind=writer-lock-contended startupPhase=store' >&2\n";
    let long = "a line of an answer that never ends, and that is not worth keeping";
    for (what, script, message) in [
        (
            "every source paused",
            answering(&paused),
            "Provider usage-limit collection is paused; re-enable codex.usage-limits or claude.usage-limits or \
             opencode.usage-limits first.",
        ),
        (
            "fewer sources",
            answering(&collected_with(
                "/completion/output/sources",
                json!([source(SourceId::CodexUsageLimits)]),
            )),
            "Usage engine collection result has invalid source scope.",
        ),
        ("a refused command", answering(&rejected), "The engine is busy."),
        ("a failed command", answering(&failed), "The collection failed."),
        (
            "an answer to another command",
            answering(&collected_with("/completion/commandId", json!("command-<command>"))),
            "Usage engine foreground completion identity is invalid.",
        ),
        (
            "another store",
            answering(&collected_with("/status/storeSchemaVersion", json!(6))),
            "Usage engine store schema is incompatible.",
        ),
        (
            "an engine that stops",
            answering(&collected_with("/status/readiness", json!("stopping"))),
            "Usage engine is not ready.",
        ),
        ("another document", "echo '{}'\n".to_owned(), UNAVAILABLE),
        (
            "no answer",
            "exit 0\n".to_owned(),
            "Usage engine foreground response is invalid.",
        ),
        (
            "a crash",
            "exit 1\n".to_owned(),
            "Usage engine foreground process failed.",
        ),
        (
            "a crash that says why",
            format!("{diagnostic}echo '/home/somebody/secret' >&2\nexit 1\n"),
            "Usage engine foreground process failed (startupFailureKind=writer-lock-contended startupPhase=store).",
        ),
        (
            "an answer before a crash",
            format!("{}{diagnostic}exit 3\n", answering(&collected())),
            "Usage engine foreground process failed (startupFailureKind=writer-lock-contended startupPhase=store).",
        ),
        (
            "an answer without an end",
            format!("while [ -d \"$HOME\" ]; do echo '{long}'; done\n"),
            "Usage engine foreground response is too large.",
        ),
    ] {
        machine.engine(&script);
        assert_eq!(machine.run("quota"), Answer::failed(message), "{what}");
    }
    // An engine that answers has a store. Without one, nothing says that there is no reading.
    std::fs::remove_file(machine.at("store/usage.sqlite")).unwrap();
    machine.engine(&answering(&collected()));
    let answer = machine.run("quota");
    assert_eq!((answer.code, answer.stdout.as_str()), (Some(1), ""), "no store");
    assert!(answer.stderr.contains("store/usage.sqlite"), "{}", answer.stderr);

    std::fs::remove_file(machine.at("installation/bin/ai-usage-engine")).unwrap();
    assert_eq!(machine.run("quota --json"), Answer::failed(UNAVAILABLE), "no engine");
}

/// Its file may belong to an engine that writes the store at this moment, so none is started beside it.
#[test]
fn an_engine_that_cannot_be_used_is_never_replaced() {
    let machine = Machine::new();
    machine.engine(STARTED);
    let valid = Rendezvous {
        instance_id: InstanceId::parse(INSTANCE).unwrap(),
        port: 1,
        target: TargetId::of(&machine.paths()),
        token: Token::random(),
    };
    let with = |member: &str, value: Value| {
        let mut document: Value = serde_json::from_str(&valid.document()).unwrap();
        document[member] = value;
        document.to_string()
    };
    for (text, message) in [
        (
            with("protocolVersion", json!(4)),
            "Usage engine protocol version mismatch.",
        ),
        (with("targetId", json!("a".repeat(64))), "Usage engine target mismatch."),
        (with("port", json!("here")), "Usage engine rendezvous is invalid."),
        (String::new(), "Usage engine rendezvous is invalid."),
    ] {
        leave(&machine, &text);
        assert_eq!(machine.run("quota"), Answer::failed(message), "{text}");
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    leave(&machine, &with("port", json!(listener.local_addr().unwrap().port())));
    let serving = std::thread::spawn(move || {
        let mut degraded = status();
        degraded["readiness"] = json!("degraded");
        degraded["degradedReason"] = json!({ "code": "x" });
        let mut other_store = status();
        other_store["storeSchemaVersion"] = json!(4);
        let refusal = json!({
            "error": { "code": "authentication-failed", "message": "Not you." },
            "ok": false,
            "protocolVersion": 5,
        });
        for (code, document) in [(200, degraded), (200, other_store), (401, refusal)] {
            serve_once(&listener, code, &document);
        }
    });
    for message in [
        "Usage engine is not ready.",
        "Usage engine store schema is incompatible.",
        "Usage engine authentication failed.",
    ] {
        assert_eq!(machine.run("quota"), Answer::failed(message));
    }
    serving.join().unwrap();
    assert!(!machine.at("temporary/started").exists());

    // Nobody listens any more: this engine is gone, and its file leads nowhere.
    assert_eq!(
        machine.run("quota"),
        Answer::failed("Usage engine foreground process failed.")
    );
    assert!(machine.at("temporary/started").exists());
}

/// It lacks a source of the report, but it never got the command.
#[test]
fn a_request_that_failed_is_no_source_that_is_missing() {
    let machine = Machine::new();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    leave(&machine, &file_of(&machine, &listener));
    let mut found = status();
    for source in found["sourceControl"]["sources"].as_array_mut().unwrap() {
        source["availability"] = json!("unsupported");
    }
    let serving = std::thread::spawn(move || {
        let failure = json!({
            "error": { "code": "command-failed", "message": "It broke." },
            "ok": false,
            "protocolVersion": 5,
        });
        serve_once(&listener, 200, &found);
        serve_once(&listener, 500, &failure);
    });
    assert_eq!(machine.run("report"), Answer::failed("Usage engine command failed."));
    serving.join().unwrap();
}

/// The command failed because of the source only if the engine lacks one, and says nothing but that it failed.
#[test]
fn a_running_engine_without_every_source_fails_as_a_report_that_is_not_ported() {
    let machine = Machine::new();
    let not_ported = "The Rust command line does not have the command `report` yet. Use the TypeScript application.\n";
    let not_ported = Answer {
        code: Some(64),
        stdout: String::new(),
        stderr: not_ported.to_owned(),
    };
    for (availability, code, expected) in [
        ("unsupported", "command-failed", not_ported),
        (
            "detected",
            "command-failed",
            Answer::failed("Usage engine command failed."),
        ),
        (
            "unsupported",
            "aborted",
            Answer::failed("Usage engine request was aborted."),
        ),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        leave(&machine, &file_of(&machine, &listener));
        let mut found = status();
        for source in found["sourceControl"]["sources"].as_array_mut().unwrap() {
            if source["id"] == "cursor.sessions" {
                source["availability"] = json!(availability);
            }
        }
        let serving = std::thread::spawn(move || fail_a_report(&listener, &found, code));
        assert_eq!(machine.run("report"), expected, "{availability}, {code}");
        serving.join().unwrap();
    }
}

/// Takes the command of a report as an engine with this status, and tells later that it failed.
fn fail_a_report(listener: &TcpListener, status: &Value, code: &str) {
    let mut events = loop {
        let mut asked = accepted(listener);
        if request_of(&mut asked).starts_with("GET /v1/events ") {
            break asked;
        }
        respond(&mut asked, 200, status);
    };
    events
        .write_all(b"HTTP/1.1 200 X\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n")
        .unwrap();
    let mut tell = |event: Value| {
        let event_id = event["eventId"].as_str().unwrap();
        let frame = format!("id: {event_id}\nevent: usage-engine\ndata: {event}\n\n");
        events.write_all(frame.as_bytes()).unwrap();
    };
    tell(json!({
        "event": "status",
        "eventId": "status-1",
        "instanceId": INSTANCE,
        "sequence": 1,
        "status": status,
    }));

    let mut asked = accepted(listener);
    let request = request_of(&mut asked);
    assert!(request.starts_with("POST /v1/commands "), "{request}");
    let length = request.lines().find_map(|line| line.strip_prefix("content-length: "));
    let mut body = vec![0; length.unwrap().parse().unwrap()];
    asked.read_exact(&mut body).unwrap();
    let request: Value = serde_json::from_slice(&body).unwrap();
    let command_id = &request["commandId"];
    let taken = json!({
        "admission": "accepted",
        "commandId": command_id,
        "instanceId": INSTANCE,
        "ok": true,
        "protocolVersion": 5,
    });
    respond(&mut asked, 200, &taken);
    tell(json!({
        "completion": {
            "command": "collect-fresh-report",
            "commandId": command_id,
            "completedAt": support::GENERATED_AT,
            "error": { "code": code, "message": "It broke." },
            "state": "failed",
        },
        "event": "command-completed",
        "eventId": "completion:2",
        "instanceId": INSTANCE,
        "sequence": 2,
    }));
}

/// The one that takes its place was not asked whether it is ready, nor for which store it is.
#[test]
fn a_command_stays_with_the_engine_that_was_found() {
    let machine = Machine::new();
    machine.engine(STARTED);
    let [found, next] = [(); 2].map(|()| TcpListener::bind("127.0.0.1:0").unwrap());
    leave(&machine, &file_of(&machine, &found));
    let child = machine
        .command("quota")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut asked = accepted(&found);
    assert!(request_of(&mut asked).starts_with("GET /v1/status "));
    leave(&machine, &file_of(&machine, &next));
    respond(&mut asked, 200, &status());
    let mut asked = accepted(&found);
    request_of(&mut asked);
    let refusal = json!({
        "error": { "code": "authentication-failed", "message": "Not you." },
        "ok": false,
        "protocolVersion": 5,
    });
    respond(&mut asked, 401, &refusal);

    assert_eq!(finish(child), Answer::failed("Usage engine authentication failed."));
    next.set_nonblocking(true).unwrap();
    assert!(next.accept().is_err(), "the next engine was asked");
    assert!(!machine.at("temporary/started").exists());
}

/// Cargo gives every program of a build the features that one of them asks of a library. Built with the web server, as in a
/// release and in a test of the workspace, this program has TLS in it, and TLS looks for certificates.
#[test]
fn an_engine_is_reached_on_a_machine_without_certificates() {
    for line in ["quota", "report"] {
        let machine = Machine::new();
        machine.engine(STARTED);
        let engine = TcpListener::bind("127.0.0.1:0").unwrap();
        leave(&machine, &file_of(&machine, &engine));
        let child = machine
            .command(line)
            .env("SSL_CERT_FILE", "/dev/null")
            .env("SSL_CERT_DIR", machine.at("none"))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut asked = accepted(&engine);
        assert!(request_of(&mut asked).starts_with("GET /v1/status "), "{line}");
        respond(&mut asked, 200, &status());
        let mut asked = accepted(&engine);
        request_of(&mut asked);
        let refusal = json!({
            "error": { "code": "authentication-failed", "message": "Not you." },
            "ok": false,
            "protocolVersion": 5,
        });
        respond(&mut asked, 401, &refusal);
        assert_eq!(
            finish(child),
            Answer::failed("Usage engine authentication failed."),
            "{line}"
        );
        assert!(!machine.at("temporary/started").exists(), "{line}");
    }
}

/// What the engine that listens there leaves for its clients.
fn file_of(machine: &Machine, listener: &TcpListener) -> String {
    let rendezvous = Rendezvous {
        instance_id: InstanceId::parse(INSTANCE).unwrap(),
        port: listener.local_addr().unwrap().port(),
        target: TargetId::of(&machine.paths()),
        token: Token::random(),
    };
    rendezvous.document()
}

fn accepted(listener: &TcpListener) -> TcpStream {
    listener.set_nonblocking(true).unwrap();
    let mut stream = None;
    wait_for("a request", || {
        stream = listener.accept().ok();
        stream.is_some()
    });
    let (stream, _) = stream.unwrap();
    stream.set_nonblocking(false).unwrap();
    stream
}

fn leave(machine: &Machine, text: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let path = machine.at("state/rendezvous.json");
    write(&path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
}

fn serve_once(listener: &TcpListener, code: u16, document: &Value) {
    let (mut stream, _) = listener.accept().unwrap();
    request_of(&mut stream);
    respond(&mut stream, code, document);
}

/// The first line of a request and its headers.
fn request_of(stream: &mut TcpStream) -> String {
    let mut request = Vec::new();
    let mut byte = [0];
    while !request.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).unwrap();
        request.extend(byte);
    }
    String::from_utf8(request).unwrap()
}

fn respond(stream: &mut TcpStream, code: u16, document: &Value) {
    let body = document.to_string();
    let head = format!(
        "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body.as_bytes()).unwrap();
}

/// Does nothing for as long as the test takes, whose home goes with it. A signal does not wait for the end of the second.
fn stay() -> String {
    let pause = installed("sleep");
    format!(
        "while [ -d \"$HOME\" ]; do '{}' 1 > /dev/null 2>&1 & wait $!; done",
        pause.display()
    )
}

/// The engine says who it is, and then does not end by itself.
fn endless() -> String {
    format!("echo $$ > \"$AI_USAGE_TEMP_ROOT/engine\"\n{}\n", stay())
}

/// Starts a refresh with this engine, and waits until the engine wrote its number.
fn refreshing(machine: &Machine, script: &str) -> (Child, Pid) {
    refreshing_by(machine.command("quota"), machine, script)
}

/// The same, with this command.
fn refreshing_by(mut command: std::process::Command, machine: &Machine, script: &str) -> (Child, Pid) {
    machine.engine(script);
    let child = command
        .env_clear()
        .envs(machine.environment())
        .current_dir(machine.at("work"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut engine = None;
    wait_for("the start of the engine", || {
        let written = read_to_string(machine.at("temporary/engine")).unwrap_or_default();
        engine = written
            .strip_suffix('\n')
            .and_then(|number| Pid::from_raw(number.parse().unwrap()));
        engine.is_some()
    });
    (child, engine.unwrap())
}

#[test]
fn an_interrupted_refresh_stops_its_engine() {
    let cancelled = "Error: Usage engine command was cancelled.\n";
    // Nobody can be told when the terminal was closed.
    for (signal, code, told) in [
        (Signal::HUP, 129, ""),
        (Signal::INT, 130, cancelled),
        (Signal::TERM, 143, cancelled),
    ] {
        let machine = Machine::new();
        // It has more last words than a pipe holds, leaves the store in order before it goes, and says which signal it got.
        let traps = "line=$(printf '%0200d' 0)\n\
                     trap 'left=1000; while [ $left -gt 0 ]; do echo $line >&2; left=$((left - 1)); done; echo interrupted > \"$AI_USAGE_TEMP_ROOT/told\"; exit 0' INT\n\
                     trap 'echo terminated > \"$AI_USAGE_TEMP_ROOT/told\"; exit 0' TERM\n";
        let (child, engine) = refreshing(&machine, &format!("{traps}{}", endless()));
        kill_process(pid_of(&child), signal).unwrap();
        let answer = finish(child);
        assert_eq!(answer.code, Some(code));
        assert_eq!(answer.stderr, told);
        assert_eq!(read_to_string(machine.at("temporary/told")).unwrap(), "interrupted\n");
        assert!(test_kill_process(engine).is_err());
    }
}

#[test]
fn an_interrupted_export_leaves_what_was_there() {
    let machine = Machine::new();
    write(machine.at("work/out.json"), "before").unwrap();
    let (child, engine) = refreshing_by(machine.command("snapshot --out out.json"), &machine, &endless());
    let before = machine.files();
    kill_process(pid_of(&child), Signal::INT).unwrap();
    let interrupted = Answer {
        code: Some(130),
        ..Answer::failed("Usage engine command was cancelled.")
    };
    assert_eq!(finish(child), interrupted);
    assert!(test_kill_process(engine).is_err());
    assert_eq!(machine.files(), before);
    assert_eq!(read_to_string(machine.at("work/out.json")).unwrap(), "before");
}

/// Starts a process that holds both outputs of the engine, says when it is told to stop and does not.
fn beside_a_helper() -> String {
    format!(
        "(trap ': > \"$AI_USAGE_TEMP_ROOT/helper-told\"' INT TERM; {}) &\n\
         echo $! > \"$AI_USAGE_TEMP_ROOT/helper\"\n",
        stay()
    )
}

fn helper_of(machine: &Machine) -> Pid {
    let helper = read_to_string(machine.at("temporary/helper")).unwrap();
    Pid::from_raw(helper.trim().parse().unwrap()).unwrap()
}

#[test]
fn a_program_that_was_told_to_outlive_its_terminal_does() {
    let machine = Machine::new();
    let mut command = std::process::Command::new("/bin/sh");
    command
        .args(["-c", "trap '' HUP; exec \"$0\" quota"])
        .arg(machine.program());
    let (mut child, engine) = refreshing_by(command, &machine, &endless());
    kill_process(pid_of(&child), Signal::HUP).unwrap();
    sleep(Duration::from_millis(100));
    assert!(child.try_wait().unwrap().is_none() && test_kill_process(engine).is_ok());
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
}

#[test]
fn what_an_engine_leaves_behind_ends_with_it() {
    let machine = Machine::new();
    machine.fill();
    let at_once = format!("{}trap 'exit 0' INT\n{}", beside_a_helper(), endless());
    let (child, engine) = refreshing(&machine, &at_once);
    let helper = helper_of(&machine);
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
    assert!(test_kill_process(engine).is_err());
    wait_for("the end of what the engine started", || {
        test_kill_process(helper).is_err()
    });

    // Nor does its answer wait for them.
    let begun = Instant::now();
    machine.engine(&format!("{}{}", beside_a_helper(), answering(&collected())));
    let child = machine
        .command("quota")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let answer = finish(child);
    assert_eq!(
        (answer.code, answer.stdout.as_str()),
        (Some(0), TABLE),
        "{}",
        answer.stderr
    );
    assert!(begun.elapsed() < Duration::from_secs(4), "it waited for the helper");
    let helper = helper_of(&machine);
    wait_for("the end of what the engine started", || {
        test_kill_process(helper).is_err()
    });
}

#[test]
fn an_engine_that_does_not_stop_is_killed_with_all_that_it_started() {
    let machine = Machine::new();
    let deaf = format!("{}trap '' INT TERM\n{}", beside_a_helper(), endless());
    let (child, engine) = refreshing(&machine, &deaf);
    let helper = helper_of(&machine);
    let begun = Instant::now();
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
    assert!(
        begun.elapsed() >= Duration::from_secs(1),
        "the engine got no time to stop"
    );
    let is_told = machine.at("temporary/helper-told").exists();
    assert!(!is_told, "it is for the engine to stop what it started");
    assert!(test_kill_process(engine).is_err());
    wait_for("the end of what the engine started", || {
        test_kill_process(helper).is_err()
    });
}

/// The host stops a process that asks for a terminal in which others are in front, and the command would wait for it.
#[test]
fn a_client_finds_no_terminal() {
    let machine = Machine::new();
    machine.fill();
    // It asks as one does that wants a password.
    let client = "/bin/sh -c 'read -r _ < /dev/tty' 2> /dev/null || : > \"$AI_USAGE_TEMP_ROOT/refused\"\n";
    machine.engine(&format!("{client}{}", answering(&collected())));
    // The program is only started when there is a terminal to ask for.
    let line = format!(
        ": < /dev/tty && exec '{}' quota --no-color",
        machine.program().display()
    );
    assert_eq!(in_a_terminal(&machine, &line), (Some(0), TABLE.to_owned()));
    assert!(machine.at("temporary/refused").exists(), "it found a terminal");
}

/// Both outputs of a line of the shell are a terminal of its own, which has everything in the order it was written.
fn in_a_terminal(machine: &Machine, line: &str) -> (Option<i32>, String) {
    let child = std::process::Command::new(installed("script"))
        .args(["--quiet", "--return", "--command", line, "/dev/null"])
        .env_clear()
        .envs(machine.environment())
        .envs([("SHELL", "/bin/sh"), ("TZ", "Europe/Paris")])
        .current_dir(machine.at("work"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let answer = finish(child);
    // A terminal writes a line end as two characters.
    (answer.code, answer.stdout.replace("\r\n", "\n"))
}

/// As `console.error` of Bun writes it. The options of the command are about its output, and not about errors.
#[test]
fn an_error_is_red_in_a_terminal() {
    let machine = Machine::new();
    let program = machine.program().display().to_string();
    let message = "Error: --limit expects a positive integer";
    let red = format!("\u{1b}[0m\u{1b}[31m{message}\u{1b}[0m\n");
    let plain = format!("{message}\n");
    for (before, after, expected) in [("", "", &red), ("", "> /dev/null", &red), ("NO_COLOR=1 ", "", &plain)] {
        let line = format!("{before}'{program}' report --stored --no-color --limit 0 {after}");
        let (_, shown) = in_a_terminal(&machine, &line);
        assert_eq!(&shown, expected, "{line}");
    }
    let mut command = machine.command("report --stored --limit 0");
    assert_eq!(Answer::of(command.output().unwrap()).stderr, plain);
    let forced = command.env("FORCE_COLOR", "1").output().unwrap();
    assert_eq!(Answer::of(forced).stderr, red);
}

/// As the reference, which a closed terminal ends before it hears anything else.
#[test]
fn the_last_signal_gives_the_code_unless_the_terminal_was_closed() {
    use Signal as S;
    for (signals, code) in [
        ([S::INT, S::TERM], 143),
        ([S::INT, S::HUP], 129),
        ([S::HUP, S::TERM], 129),
    ] {
        let machine = Machine::new();
        let (child, engine) = refreshing(&machine, &format!("trap '' INT TERM\n{}", endless()));
        for signal in signals {
            kill_process(pid_of(&child), signal).unwrap();
            sleep(Duration::from_millis(100));
        }
        assert_eq!(finish(child).code, Some(code), "{signals:?}");
        assert!(test_kill_process(engine).is_err());
    }
}

#[test]
fn a_second_signal_does_not_wait() {
    let machine = Machine::new();
    let (child, engine) = refreshing(&machine, &format!("trap '' INT TERM\n{}", endless()));
    let begun = Instant::now();
    kill_process(pid_of(&child), Signal::INT).unwrap();
    // Two signals that are not read yet are one.
    sleep(Duration::from_millis(100));
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
    assert!(begun.elapsed() < Duration::from_millis(900), "it waited for the engine");
    wait_for("the end of the engine", || test_kill_process(engine).is_err());
}
