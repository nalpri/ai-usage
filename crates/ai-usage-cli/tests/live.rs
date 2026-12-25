//! The program beside the TypeScript one: the same lines on the same store, in the same places. They need `bun`, the
//! installed packages and `script` of util-linux, so they only run when they are asked for:
//!
//! ```text
//! bun install --frozen-lockfile --ignore-scripts
//! cargo test -p ai-usage-cli --test live -- --ignored
//! ```
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "a fixture that cannot be made and an answer nobody expects fail the test"
)]

mod support;

use std::fmt::Write as _;
use std::fs::{read_to_string, remove_file, write};

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use ai_usage_domain::quota::instant::instant_text;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};
use serde_json::json;
use support::{Answer, LONGEST, Machine, Serving, installed, reading, told};

const MINUTE_MS: i64 = 60_000;

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

/// Readings of two accounts of one provider and of another machine, up to a minute ago, with a gap between them.
fn fill(machine: &Machine) {
    machine.fill();
    let clock = Clock::from_environment().unwrap();
    let now = clock.now();
    let ago = |minutes: i64| instant_text(now.as_millisecond() - minutes * MINUTE_MS).unwrap();
    let mut items = Vec::new();
    for (index, minutes) in [3000, 2990, 400, 395, 390, 200, 30, 25, 20, 1].into_iter().enumerate() {
        for (account, used) in [("personal", index * 9), ("équipe 🦀", 100 - index * 5)] {
            let mut observation = reading();
            observation["accountScope"] = json!(account);
            observation["observedAt"] = json!(ago(minutes));
            observation["windows"][0]["usedPercent"] = json!(used);
            observation["windows"][0]["resetsAt"] = json!(ago(minutes - 300));
            if account != "personal" && index % 2 == 0 {
                observation["machineId"] = json!("machine-2");
                observation["machineLabel"] = json!("Portable");
            }
            items.push(QuotaItem {
                observation: observation.into(),
                source_event_key: None,
            });
        }
    }
    let batch = QuotaBatch {
        items,
        cursors: Vec::new(),
        imported_at: now,
    };
    let mut writer = StoreWriter::open(&machine.at("store/usage.sqlite"), &clock).unwrap();
    import_batch(&mut writer, &batch).unwrap();
    writer.quiesce().unwrap();
}

/// What one run said, and what it told the log.
#[derive(Debug, Eq, PartialEq)]
struct Ran {
    answer: Answer,
    /// As they are written, so that the order of the members counts.
    events: Vec<String>,
}

fn ran(machine: &Machine, command: &mut Command) -> Ran {
    let events = || {
        let events = machine.events().into_iter();
        let events = events.filter(|event| event["resource"]["surface"] == "cli");
        events.map(|event| told(&event).to_string()).collect::<Vec<_>>()
    };
    let earlier = events().len();
    let answer = Answer::of(command.output().unwrap());
    Ran {
        answer,
        events: events().split_off(earlier),
    }
}

/// The same line for each program, the reference first.
struct Both<'a> {
    machine: &'a Machine,
    line: &'a str,
}

impl Both<'_> {
    fn commands(&self) -> [Command; 2] {
        let mut reference = Command::new(installed("bun"));
        reference
            .args(["--no-env-file", "--config=/dev/null"])
            .arg(repository().join("apps/cli/src/main.ts"))
            .args(self.line.split_whitespace());
        let candidate = self.machine.command(self.line);
        reference
            .env_clear()
            .envs(candidate.get_envs().filter_map(|(name, value)| Some((name, value?))))
            .current_dir(self.machine.at("work"))
            .stdin(Stdio::null());
        [reference, candidate]
    }

    fn answers(&self, change: impl Fn(&mut Command)) -> [Ran; 2] {
        self.commands().map(|mut command| {
            change(&mut command);
            let mut ran = ran(self.machine, &mut command);
            // What it wrote for the person is a part of its answer.
            let out = self.machine.at("work/out.json");
            if let Ok(text) = read_to_string(&out) {
                remove_file(out).unwrap();
                ran.answer.stdout.push_str(&text);
            }
            ran
        })
    }
}

/// The moment when a feed or an export was made, and the id of an export, are all that two runs do not share.
fn without_moment(mut ran: Ran) -> Ran {
    let answer = &mut ran.answer;
    for (member, example) in [
        ("generatedAt", "2026-07-29T12:00:00.000Z"),
        ("snapshotId", "11111111-1111-4111-8111-111111111111"),
    ] {
        let begin = format!("\n  \"{member}\": \"");
        if let Some(start) = answer.stdout.find(&begin) {
            let start = start + begin.len();
            let end = start + example.len();
            assert_eq!(answer.stdout.get(end..end + 2), Some("\","));
            answer.stdout.replace_range(start..end, "<new>");
        }
    }
    ran
}

fn assert_same(what: &str, answers: [Ran; 2]) {
    let [reference, candidate] = answers.map(without_moment);
    assert_eq!(candidate, reference, "{what}");
}

const LINES: [&str; 32] = [
    "--help",
    "-h quota",
    "quota --help --live",
    "quota --stored",
    "quota --stored --color",
    "quota --stored --no-color",
    "quota --stored --color --no-color",
    "quota --stored --json",
    "quota --json --color --stored",
    "quota --history",
    "quota --history 24h",
    "quota --history 7d --color",
    "quota --history 30d",
    "quota --history --history 24h",
    "quota --live",
    "quota stored",
    "quota --json=true",
    "quota --",
    "quota --history 1y",
    "quota --history 7D",
    "quota --history -7d",
    "quota --history 24h 7d",
    "quota --history --json",
    "quota --history --stored",
    "quota --stored --json --history 24h",
    "quota --stored -j",
    "report --stored",
    "--stored --json",
    "--stored --csv --no-cursor",
    "report --stored --payload-json",
    "report --help --stored",
    "report --since 5m",
];

#[test]
#[ignore = "runs the TypeScript command line, which needs bun and the installed packages"]
fn both_answer_the_same_to_the_same_line() {
    let machine = Machine::new();
    for is_filled in [false, true] {
        if is_filled {
            fill(&machine);
        }
        for line in LINES {
            let both = Both {
                machine: &machine,
                line,
            };
            let answers = both.answers(|_| {});
            let is_help = line.contains("-h ") || line.contains("--help");
            let is_told = line.starts_with("quota") && !is_help && answers[0].answer.code == Some(0);
            assert_eq!(answers[0].events.len(), usize::from(is_told), "{line}");
            assert_same(line, answers);
        }
    }
    let line = "quota --stored";
    let both = Both {
        machine: &machine,
        line,
    };
    for (name, value) in [
        ("LC_ALL", "C"),
        ("LC_ALL", "fr_FR.UTF-8"),
        ("LANG", "sv_SE.UTF-8"),
        ("TZ", "America/St_Johns"),
        ("TZ", ""),
        ("TZ", "Nowhere/Known"),
        ("COLUMNS", "20"),
        ("NO_COLOR", "1"),
        ("FORCE_COLOR", "1"),
        ("TERM", "dumb"),
        ("AI_USAGE_LOG_DIR", "logs"),
        ("AI_USAGE_LOG_DIR", ""),
    ] {
        let what = format!("{name}={value}");
        assert_same(
            &what,
            both.answers(|command| {
                command.env(name, value);
            }),
        );
    }
    assert_same(
        "no time zone",
        both.answers(|command| {
            command.env_remove("TZ");
        }),
    );
}

/// `script` gives the program a terminal, and writes what the terminal got.
#[test]
#[ignore = "runs the TypeScript command line, which needs bun and the installed packages"]
fn both_show_colours_in_a_terminal_only() {
    let machine = Machine::new();
    fill(&machine);
    for (line, is_coloured) in [
        ("quota --stored", true),
        ("quota --stored --no-color", false),
        ("quota --history", true),
        ("quota --stored --json", false),
        ("quota --stored --live --no-color", true),
        ("report --stored --limit 0 --no-color", true),
    ] {
        let both = Both {
            machine: &machine,
            line,
        };
        let answers = both.commands().map(|command| {
            let mut words = String::new();
            for word in std::iter::once(command.get_program()).chain(command.get_args()) {
                write!(words, "'{}' ", word.to_str().unwrap()).unwrap();
            }
            let mut terminal = Command::new(installed("script"));
            terminal
                .args(["--quiet", "--return", "--command", &words, "/dev/null"])
                .env_clear()
                .envs(command.get_envs().filter_map(|(name, value)| Some((name, value?))))
                .env("SHELL", "/bin/sh")
                .current_dir(machine.at("work"))
                .stdin(Stdio::null());
            ran(&machine, &mut terminal)
        });
        let has_colours = answers[0].answer.stdout.contains('\u{1b}');
        assert_eq!(has_colours, is_coloured, "{line}");
        // A terminal writes a line end as two characters, which the moment of the feed does not depend on.
        assert_same(line, answers);
    }
}

/// A Session of one answer, as Codex writes it.
fn codex_wrote(machine: &Machine, id: &str, input: u64) {
    let used =
        json!({ "input_tokens": input, "cached_input_tokens": 0, "output_tokens": 10, "total_tokens": input + 10 });
    let info = json!({ "total_token_usage": used, "last_token_usage": used });
    let cwd = machine.at("work");
    let records = [
        (
            "session_meta",
            json!({ "id": id, "cwd": cwd, "originator": "codex_cli_rs", "source": "cli" }),
        ),
        (
            "turn_context",
            json!({ "turn_id": "turn-1", "model": "gpt-5", "cwd": cwd }),
        ),
        (
            "event_msg",
            json!({ "type": "user_message", "message": "Fix the parser" }),
        ),
        ("event_msg", json!({ "type": "token_count", "info": info })),
    ];
    let text = records.map(|(kind, payload)| {
        let record = json!({ "timestamp": "2026-05-01T10:00:00.000Z", "type": kind, "payload": payload });
        format!("{record}\n")
    });
    let directory = machine.at("home/.codex/sessions/2026/05/01");
    std::fs::create_dir_all(&directory).unwrap();
    let file = directory.join(format!("rollout-2026-05-01T10-00-00-{id}.jsonl"));
    std::fs::write(file, text.concat()).unwrap();
}

/// An export of another machine.
const LAPTOP: &str = r#"{
    "schemaVersion": 3,
    "snapshotId": "snapshot-1",
    "generatedAt": "2026-05-01T12:00:00.000Z",
    "machine": { "id": "machine-2", "label": "Portable" },
    "source": { "appVersion": null, "platform": "linux" },
    "rows": [],
    "warnings": [{ "message": "Of the laptop." }]
}"#;

/// Both ask the TypeScript engine, which has every source, to read the histories first. Each of them publishes a report, so
/// they are compared in what does not tell when.
#[test]
#[ignore = "starts the TypeScript engine, which needs bun and the installed packages"]
fn both_collect_through_the_same_engine() {
    let machine = Machine::new();
    codex_wrote(&machine, "11111111-1111-4111-8111-111111111111", 1200);
    codex_wrote(&machine, "22222222-2222-4222-8222-222222222222", 34_000);
    machine.engine(&format!("{} \"$0\" \"$@\"\n", typescript_engine()));
    write(machine.at("work/laptop.json"), LAPTOP).unwrap();
    let collect = |what: &str| {
        for (line, told) in [
            ("report --json", "codex 11111111"),
            ("--csv --no-cursor", "codex 11111111"),
            ("--harness codex --color", "codex 11111111"),
            ("report --harness opencode", "  0 sessions "),
            ("snapshot --out out.json", "codex 11111111"),
            ("snapshot --out out.json --harness codex --no-cursor", "codex 11111111"),
            ("snapshot --out out.json --harness claude", "\"rows\": []"),
            ("merge --local --csv", "codex 11111111"),
            ("merge laptop.json --local", "Of the laptop"),
            ("projects list --local --paths laptop.json", "\nwork "),
        ] {
            let both = Both {
                machine: &machine,
                line,
            };
            let begun = Instant::now();
            let answers = loop {
                let answers = both.answers(|command| {
                    command.env("AI_USAGE_ROOT_DIR", machine.at("installation"));
                });
                if answers[0].answer.code == Some(0) || begun.elapsed() > LONGEST {
                    break answers;
                }
            };
            let shown = answers[0].answer.stdout.contains(told);
            assert_eq!(
                (answers[0].answer.code, shown),
                (Some(0), true),
                "{line}, {what}: {answers:?}"
            );
            assert_same(&format!("{line}, {what}"), answers);
        }
    };
    collect("an engine for the command");
    let serving = serve(&machine);
    collect("an engine that runs");
    drop(serving);
}

/// A name that no command may carry is refused by the programs themselves, in each way to the engine.
#[test]
#[ignore = "starts the TypeScript engine, which needs bun and the installed packages"]
fn both_name_the_machine_through_the_same_engine() {
    let machine = Machine::new();
    machine.engine(&format!("{} \"$0\" \"$@\"\n", typescript_engine()));
    let too_long = format!("machine set-label {}", "x".repeat(600));
    let name = |what: &str| {
        for (line, name) in [
            ("machine", None),
            ("machine set-label Büro", Some("Büro")),
            ("machine", Some("Büro")),
            ("machine set-label -x", Some("-x")),
            (&too_long, None),
            ("machine", Some("-x")),
        ] {
            let both = Both {
                machine: &machine,
                line,
            };
            let answers = both.answers(|command| {
                command.env("AI_USAGE_ROOT_DIR", machine.at("installation"));
            });
            assert_eq!(
                answers[0].answer.code,
                Some(i32::from(line == too_long)),
                "{what}: {answers:?}"
            );
            if let Some(name) = name {
                assert!(
                    answers[0].answer.stdout.starts_with(&format!("Machine: {name}\nID: ")),
                    "{what}"
                );
            }
            assert_same(&format!("{line}, {what}"), answers);
        }
    };
    name("an engine for the command");
    let serving = serve(&machine);
    name("an engine that runs");
    drop(serving);
}

/// The first import of a file is said to be one, so each program imports a file that no one has imported.
#[test]
#[ignore = "starts the TypeScript engine, which needs bun and the installed packages"]
fn both_import_an_export_through_the_same_engine() {
    let machine = Machine::new();
    machine.engine(&format!("{} \"$0\" \"$@\"\n", typescript_engine()));
    let export = |place: &str, tokens: usize| {
        let columns = "Date,User,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost";
        let request =
            format!("2026-05-01T10:00:00.000Z,one@example.com,Included,gpt-5,No,0,{tokens},0,0,{tokens},0.01");
        write(machine.at(place), format!("{columns}\n{request}\n")).unwrap();
    };
    let import = |what: &str, first: usize| {
        let both = Both {
            machine: &machine,
            line: "cursor import usage.csv",
        };
        let imported = both.commands().map(|mut command| {
            export(
                "work/usage.csv",
                first + usize::from(command.get_program() == machine.program()),
            );
            ran(&machine, command.env("AI_USAGE_ROOT_DIR", machine.at("installation")))
        });
        for ran in &imported {
            let is_told = ran.answer.stdout.starts_with("Imported Cursor usage export: ");
            assert!(is_told, "{what}: {ran:?}");
        }
        let without_name = imported.map(|mut ran| {
            let end_of_directory = ran.answer.stdout.rfind('/').unwrap();
            ran.answer.stdout.truncate(end_of_directory);
            ran
        });
        assert_same(what, without_name);
        write(machine.at("work/none.csv"), "Date,User\n").unwrap();
        for (line, code, told) in [
            ("cursor import usage.csv", 0, "Already imported: "),
            ("cursor import ../work/./usage.csv", 0, "Already imported: "),
            ("cursor import none.csv", 1, ""),
            ("cursor import missing.csv", 1, ""),
            ("cursor import .", 1, ""),
            ("cursor import", 1, ""),
        ] {
            let answers = Both {
                machine: &machine,
                line,
            }
            .answers(|command| {
                command.env("AI_USAGE_ROOT_DIR", machine.at("installation"));
            });
            let answer = &answers[0].answer;
            assert_eq!(answer.code, Some(code), "{line}, {what}: {answers:?}");
            assert!(answer.stdout.starts_with(told), "{line}, {what}: {answers:?}");
            assert_same(&format!("{line}, {what}"), answers);
        }
    };
    import("an engine for the command", 10);
    let serving = serve(&machine);
    import("an engine that runs", 20);
    drop(serving);
}

fn typescript_engine() -> String {
    let engine = repository().join("apps/usage-engine/src/main.ts");
    format!(
        "exec '{}' --no-env-file --config=/dev/null '{}'",
        installed("bun").display(),
        engine.display()
    )
}

fn serve(machine: &Machine) -> Serving {
    machine.serve("/bin/sh", &["-c", &format!("{} serve --port 0", typescript_engine())])
}

/// Nothing is installed on that machine, so no provider is asked. Each source says so, and the stored readings are shown.
#[test]
#[ignore = "starts the TypeScript engine, which needs bun and the installed packages"]
fn both_refresh_through_the_same_engine() {
    let machine = Machine::new();
    fill(&machine);
    machine.engine(&format!("{} \"$0\" \"$@\"\n", typescript_engine()));
    let refresh = |what: &str| {
        for line in ["quota --color", "quota --json"] {
            let both = Both {
                machine: &machine,
                line,
            };
            // Until the engine is ready it takes no command, and both say so.
            let begun = Instant::now();
            let answers = loop {
                let answers = both.answers(|command| {
                    command.env("AI_USAGE_ROOT_DIR", machine.at("installation"));
                });
                if answers[0].answer.code == Some(0) || begun.elapsed() > LONGEST {
                    break answers;
                }
            };
            assert!(answers[0].answer.stderr.contains("  ! codex: "), "{what}: {answers:?}");
            assert_same(&format!("{line}, {what}"), answers);
        }
    };
    refresh("an engine for the command");
    assert!(!machine.at("state/rendezvous.json").exists());
    let serving = serve(&machine);
    refresh("an engine that runs");
    drop(serving);
    assert!(machine.at("state/rendezvous.json").exists());
    refresh("the file of an engine that was killed");
}
