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
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use ai_usage_control::identity::TargetId;
use ai_usage_control::rendezvous::Rendezvous;
use ai_usage_domain::quota::instant::instant_text;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};
use serde_json::json;
use support::{Answer, Machine, installed, reading, told};

/// Longer than either side should ever need, so that an engine that does not start fails the test.
const LONGEST: Duration = Duration::from_secs(90);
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
                observation,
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
            ran(self.machine, &mut command)
        })
    }
}

/// The moment when a feed was made is the one thing that two runs do not share.
fn without_moment(mut ran: Ran) -> Ran {
    let answer = &mut ran.answer;
    let made_at = "\n  \"generatedAt\": \"";
    if let Some(start) = answer.stdout.find(made_at) {
        let start = start + made_at.len();
        let end = start + "2026-07-29T12:00:00.000Z".len();
        assert_eq!(answer.stdout.get(end..end + 2), Some("\","));
        answer.stdout.replace_range(start..end, "<now>");
    }
    ran
}

fn assert_same(what: &str, answers: [Ran; 2]) {
    let [reference, candidate] = answers.map(without_moment);
    assert_eq!(candidate, reference, "{what}");
}

const LINES: [&str; 26] = [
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
            let is_quota = answers[0].answer.code == Some(0) && !line.contains("-h ") && !line.contains("--help");
            assert_eq!(answers[0].events.len(), usize::from(is_quota), "{line}");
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
    for line in [
        "quota --stored",
        "quota --stored --no-color",
        "quota --history",
        "quota --stored --json",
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
        assert_eq!(
            has_colours,
            !line.contains("--no-color") && !line.contains("--json"),
            "{line}"
        );
        // A terminal writes a line end as two characters, which the moment of the feed does not depend on.
        assert_same(line, answers);
    }
}

/// An engine that does not outlive its test.
struct Serving(Child);

impl Drop for Serving {
    fn drop(&mut self) {
        drop(self.0.kill());
        drop(self.0.wait());
    }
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
    let engine = Command::new("/bin/sh")
        .args(["-c", &format!("{} serve --port 0", typescript_engine())])
        .env_clear()
        .envs(machine.environment())
        .env("AI_USAGE_ROOT_DIR", machine.at("installation"))
        .current_dir(machine.at("work"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let serving = Serving(engine);
    let (paths, begun) = (machine.paths(), Instant::now());
    let is_listening = || {
        Rendezvous::load(&paths.rendezvous, &TargetId::of(&paths))
            .is_ok_and(|engine| TcpStream::connect(("127.0.0.1", engine.port)).is_ok())
    };
    while !is_listening() {
        assert!(begun.elapsed() < LONGEST, "the engine did not start");
        sleep(Duration::from_millis(50));
    }
    serving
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
