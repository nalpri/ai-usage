//! The program from the outside: its exit codes, what it writes where, and what it leaves on the machine. An engine that
//! it starts is a shell script of the test.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "a fixture that cannot be made and a program that does not end fail the test"
)]

mod support;

use std::fs::{OpenOptions, read_to_string, write};
use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::process::{Child, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::identity::{InstanceId, TargetId};
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_control::token::Token;
use rustix::process::{Pid, Signal, kill_process, test_kill_process};
use serde_json::{Value, json};
use support::{Answer, INSTANCE, Machine, source, status};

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

/// A script that answers with this outcome, for the command that it is asked for.
fn answering(outcome: &Value) -> String {
    let outcome = outcome.to_string();
    assert!(!outcome.contains('\''));
    format!(
        "id=${{1#*'\"commandId\":\"'}}\noutcome='{outcome}'\nprintf '%s\\n' \"${{outcome%%<command>*}}${{id%%'\"'*}}${{outcome#*<command>}}\"\n"
    )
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
        (
            "--since 24h",
            64,
            Some(""),
            "The Rust command line does not have the command `report` yet. Use the TypeScript application.\n",
        ),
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
            format!("while :; do echo '{long}'; done\n"),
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

fn leave(machine: &Machine, text: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let path = machine.at("state/rendezvous.json");
    write(&path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
}

fn serve_once(listener: &TcpListener, code: u16, document: &Value) {
    let (mut stream, _) = listener.accept().unwrap();
    let mut request = Vec::new();
    let mut byte = [0];
    while !request.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).unwrap();
        request.extend(byte);
    }
    let body = document.to_string();
    let head = format!(
        "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).unwrap();
    stream.write_all(body.as_bytes()).unwrap();
}

/// The engine says who it is, and then never ends by itself.
const ENDLESS: &str = "echo $$ > \"$AI_USAGE_TEMP_ROOT/engine\"
while :; do read -r _ < \"$AI_USAGE_TEMP_ROOT/never\"; done
";

/// Starts a refresh with this engine, and waits until the engine wrote its number.
fn refreshing(machine: &Machine, script: &str) -> (Child, Pid) {
    let status = std::process::Command::new("mkfifo")
        .arg(machine.at("temporary/never"))
        .status()
        .unwrap();
    assert!(status.success());
    machine.engine(script);
    let child = machine
        .command("quota")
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
    for (signal, code) in [(Signal::INT, 130), (Signal::TERM, 143)] {
        let machine = Machine::new();
        // It has a last word, leaves the store in order before it goes, and says which signal it got.
        let traps = "trap 'echo leaving >&2; echo interrupted > \"$AI_USAGE_TEMP_ROOT/told\"; exit 0' INT\n\
                     trap 'echo terminated > \"$AI_USAGE_TEMP_ROOT/told\"; exit 0' TERM\n";
        let (child, engine) = refreshing(&machine, &format!("{traps}{ENDLESS}"));
        kill_process(pid_of(&child), signal).unwrap();
        let answer = finish(child);
        assert_eq!(answer.code, Some(code));
        assert_eq!(answer.stderr, "Error: Usage engine command was cancelled.\n");
        assert_eq!(read_to_string(machine.at("temporary/told")).unwrap(), "interrupted\n");
        assert!(test_kill_process(engine).is_err());
    }
}

#[test]
fn an_engine_that_does_not_stop_is_killed_with_all_that_it_started() {
    let machine = Machine::new();
    let deaf = "trap '' INT TERM\n(while :; do read -r _ < \"$AI_USAGE_TEMP_ROOT/never\"; done) &\n\
                echo $! > \"$AI_USAGE_TEMP_ROOT/helper\"\n";
    let (child, engine) = refreshing(&machine, &format!("{deaf}{ENDLESS}"));
    let helper = read_to_string(machine.at("temporary/helper")).unwrap();
    let helper = Pid::from_raw(helper.trim().parse().unwrap()).unwrap();
    let begun = Instant::now();
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
    assert!(
        begun.elapsed() >= Duration::from_secs(1),
        "the engine got no time to stop"
    );
    assert!(test_kill_process(engine).is_err());
    wait_for("the end of what the engine started", || {
        test_kill_process(helper).is_err()
    });
}

#[test]
fn a_second_signal_does_not_wait() {
    let machine = Machine::new();
    let (child, engine) = refreshing(&machine, &format!("trap '' INT TERM\n{ENDLESS}"));
    let begun = Instant::now();
    kill_process(pid_of(&child), Signal::INT).unwrap();
    // Two signals that are not read yet are one.
    sleep(Duration::from_millis(100));
    kill_process(pid_of(&child), Signal::INT).unwrap();
    assert_eq!(finish(child).code, Some(130));
    assert!(begun.elapsed() < Duration::from_millis(900), "it waited for the engine");
    wait_for("the end of the engine", || test_kill_process(engine).is_err());
}
