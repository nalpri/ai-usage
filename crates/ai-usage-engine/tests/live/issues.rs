//! The issues of Jira. A program answers both engines in the place of `acli`.

use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command as Program;
use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use ai_usage_platform::clock::Clock;
use jiff::Timestamp;
use rusqlite::Connection;
use rusqlite::config::DbConfig;
use rustix::process::{Pid, Signal, test_kill_process};
use serde_json::{Value, json};
use tempfile::TempDir;

use crate::support::{LONGEST, Machine};
use crate::{Known, REGISTRY, SETTINGS, ask, known_of, rows_of, serve, stop_with_a_whole_log, story, works_in};

const JIRA: SourceId = SourceId::JiraIssues;
const LONG_AGO: &str = "2026-05-01T12:00:00.000+0200";

fn now() -> Timestamp {
    Clock::from_environment().unwrap().now()
}

/// A machine with such a program, and with its answers.
struct Jira {
    machine: Machine,
    programs: PathBuf,
}

impl Jira {
    fn new() -> Self {
        let machine = Machine::new("exit 3");
        let programs = machine.path("programs");
        let acli = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs/acli");
        symlink(acli, programs.join("acli")).unwrap();
        let settings = machine.path(SETTINGS);
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::write(settings, r#"{ "jira": { "handedOffStatuses": [" In review "] } }"#).unwrap();
        // Nothing looks for Claude Desktop again once an engine has started.
        std::fs::create_dir_all(machine.path(REGISTRY)).unwrap();
        Self { machine, programs }
    }

    fn answers(&self, name: &str, answer: &Value, code: i32) {
        std::fs::write(self.programs.join(name), format!("{answer}\n")).unwrap();
        std::fs::write(self.programs.join(format!("{name}.code")), format!("{code}\n")).unwrap();
    }

    fn finds(&self, search: &str, numbers: impl IntoIterator<Item = u64>) {
        let found = numbers
            .into_iter()
            .map(|number| json!({ "key": format!("KEY-{number}") }));
        self.answers(search, &found.collect(), 0);
    }

    fn shows(&self, number: u64, status: &str, updated: &str) {
        let status = json!({ "name": status, "statusCategory": { "key": "indeterminate" } });
        let comment =
            json!({ "author": { "displayName": "Somebody" }, "body": "Peas", "created": "2026-05-01T10:00:00Z" });
        let fields = json!({
            "assignee": { "displayName": "Somebody" }, "comment": { "comments": [comment], "total": 3 },
            "parent": { "key": "KEY-100" }, "status": status, "summary": format!("Water bed {number}"),
            "updated": updated,
        });
        self.answers(&format!("KEY-{number}"), &json!({ "fields": fields }), 0);
    }

    /// The store. Whoever closes it last would write the log of an engine that is dead into it, and the next engine has to
    /// do that.
    fn store(&self) -> Connection {
        let store = Connection::open(self.machine.path("store/usage.sqlite")).unwrap();
        store
            .set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)
            .unwrap();
        store
    }

    fn runs(&self) -> Vec<Value> {
        let mut events = story::events(&self.machine);
        events.retain(|event| event["annotations"]["sourceId"] == JIRA.as_str());
        events
    }

    /// What an engine knows, has stored and has asked for by the time that this many runs are over.
    async fn after(&self, count: usize) -> (Known, [Vec<Vec<String>>; 4], Vec<String>) {
        let deadline = Instant::now() + LONGEST;
        while self.runs().len() < count {
            let told: Vec<String> = self.runs().iter().map(story::summary).collect();
            assert!(
                Instant::now() < deadline,
                "there are fewer runs than {count}: {told:#?}"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let asked = self.asked();
        (known_of(&self.machine, JIRA).await, self.stored(), asked)
    }

    /// What `acli` was asked since the last time. Several are asked for at once.
    fn asked(&self) -> Vec<String> {
        let asked = self.programs.join("asked");
        let text = std::fs::read_to_string(&asked).unwrap_or_default();
        drop(std::fs::remove_file(asked));
        let mut asked: Vec<String> = text.lines().map(str::to_owned).collect();
        asked.sort();
        asked
    }

    /// What is stored of the issues: the looks at them, what is left to look at, those of the login, and what the last run
    /// said of itself. The dates of the engine are left out.
    fn stored(&self) -> [Vec<Vec<String>>; 4] {
        let undated = |table, dates: &[usize]| {
            let mut rows = rows_of(&self.machine, table);
            for row in &mut rows {
                for date in dates.iter().rev() {
                    assert!(row.remove(*date).starts_with("Text(\"20"), "{table}: {row:?}");
                }
            }
            rows
        };
        let left = "(SELECT machine_id, json_remove(state_json, '$.checkedThrough', '$.fullScanAt'),
                       json_extract(state_json, '$.checkedThrough') = json_extract(state_json, '$.fullScanAt')
                     FROM jira_sync_state)";
        [
            undated("jira_issue_observations", &[3]),
            rows_of(&self.machine, left),
            undated("work_jira_intake", &[2, 4]),
            undated(
                "(SELECT * FROM work_fact_run_state WHERE source_id = 'jira.issues')",
                &[2],
            ),
        ]
    }
}

/// There are more than one run looks at, so the next one comes long before it is due. Then nobody is signed in any more,
/// some change while no engine is there, Claude Desktop names another one, and `acli` goes away.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_look_at_the_same_jira_issues() {
    const DESKTOP: SourceId = SourceId::ClaudeDesktopSessions;
    let run = |source_id| Command::RunSource { source_id };
    let mut told = Vec::new();
    for is_reference in [true, false] {
        let jira = Jira::new();
        let machine = &jira.machine;
        (1..=30).for_each(|number| jira.shows(number, "To do", LONG_AGO));
        jira.answers("KEY-2", &json!({ "status": 404 }), 1);
        jira.answers("KEY-5", &json!([]), 0);
        jira.finds("assigned", 1..=25);
        let engine = serve(machine, is_reference).await;
        let mut seen = vec![jira.after(2).await];

        jira.answers("assigned", &json!({ "status": 401 }), 1);
        let mut answered = vec![ask(machine, run(JIRA)).await];
        seen.push(jira.after(3).await);
        stop_with_a_whole_log(engine).await;

        // The question about changes names whole minutes.
        let minutes_ago = now() - Duration::from_secs(600);
        let checked = "UPDATE jira_sync_state SET state_json = json_set(state_json, '$.checkedThrough', ?)";
        jira.store().execute(checked, [format!("{minutes_ago:.3}")]).unwrap();
        jira.finds("assigned", (1..=25).filter(|number| *number != 7));
        jira.finds("changed", [3, 21]);
        jira.shows(3, "In Review", LONG_AGO);
        jira.shows(21, "Done", LONG_AGO);
        let engine = serve(machine, is_reference).await;
        seen.push(jira.after(4).await);

        works_in(machine, "one", json!({ "branch": "feat/KEY-30", "title": "" }));
        answered.push(ask(machine, run(DESKTOP)).await);
        seen.push(jira.after(5).await);
        // It names no other issue, so nothing looks before it is asked to.
        works_in(machine, "one", json!({ "branch": "fix/KEY-30", "title": "" }));
        answered.push(ask(machine, run(DESKTOP)).await);
        answered.push(ask(machine, run(JIRA)).await);
        seen.push(jira.after(6).await);

        std::fs::remove_file(jira.programs.join("acli")).unwrap();
        for _ in 0..2 {
            answered.push(ask(machine, run(JIRA)).await);
            seen.push(jira.after(7).await);
        }
        stop_with_a_whole_log(engine).await;
        let mut runs = jira.runs();
        for event in &mut runs {
            // Sources that this engine does not have count changes of their own.
            let notes = event["annotations"].as_object_mut().unwrap();
            notes.remove("publicationDataGeneration");
        }
        let runs: Vec<String> = runs.iter().map(story::summary).collect();
        told.push((seen, answered, runs));
    }
    let [(expected_seen, expected_answers, expected_runs), (seen, answered, runs)] = told.as_slice() else {
        unreachable!();
    };
    for (index, (found, expected)) in seen.iter().zip(expected_seen).enumerate() {
        assert_eq!(found, expected, "look {index}");
    }
    assert_eq!(answered, expected_answers);
    assert_eq!(runs, expected_runs);
    // Each one was looked at once, two that changed and the one of Claude Desktop too, and one at each run. The store keeps
    // the last five looks at an issue.
    let looks: Vec<usize> = seen.iter().map(|(_, [looks, ..], _)| looks.len()).collect();
    assert_eq!(looks, [26, 27, 30, 32, 32, 32, 32], "{runs:?}");
    assert_eq!(runs.len(), 7, "{runs:?}");
    assert!(runs[4].contains("dependency") && runs[5].contains("manual"), "{runs:?}");
}

/// Where a run is when its engine is killed.
struct Death {
    at: &'static str,
    /// What `acli` is asked and does not answer.
    question: &'static str,
    /// When it answers before the death, the table whose next change never ends.
    change: Option<&'static str>,
    /// What is stored by then: the issues that are left to look at, the number of looks, and that of the tasks that wait.
    leaves: (&'static str, u64, u64),
}

const DEATHS: [Death; 4] = [
    Death {
        at: "it asks which issues changed",
        question: "changed",
        change: None,
        leaves: ("[]", 4, 1),
    },
    Death {
        at: "it looks at one of them",
        question: "KEY-3",
        change: None,
        leaves: (r#"["KEY-2","KEY-3"]"#, 4, 1),
    },
    Death {
        at: "it has stored its looks",
        question: "KEY-3",
        change: Some("work_threads"),
        leaves: (r#"["KEY-2","KEY-3"]"#, 6, 1),
    },
    Death {
        at: "it has not noted yet that there is nothing left to look at",
        question: "KEY-3",
        change: Some("jira_sync_state"),
        leaves: (r#"["KEY-2","KEY-3"]"#, 6, 0),
    },
];

const HELD: [&str; 2] = ["INSERT", "UPDATE"];

impl Jira {
    /// A task waits for another status of this issue. It did so before the first look at it.
    fn waits_for(&self, number: u64) {
        let link = format!("jira:default/KEY-{number}");
        let since = "2026-05-02T10:00:00.000Z";
        let wait = json!({ "kind": "jira-update", "linkKey": link, "since": since });
        let task = "00000000-0000-4000-8000-000000000001";
        let task = format!(
            "INSERT INTO work_threads (thread_id, machine_id, title, origin, follow_state, follow_revision, waiting_for,
               waiting_on_json, created_at, updated_at, last_activity_at)
             VALUES ('{task}', '10000000-0000-4000-8000-000000000001', 'Peas', 'user', 'waiting', 1, 'An answer',
               '{wait}', '{since}', '{since}', '{since}');
             INSERT INTO work_thread_links (link_id, thread_id, kind, link_key, provenance, created_at)
             VALUES ('{task}', '{task}', 'jira-issue', '{link}', 'user', '{since}');"
        );
        self.store().execute_batch(&task).unwrap();
    }

    /// The tasks and what happened to them. The dates of an engine are left out, and the names that it makes up.
    fn tasks(&self) -> Vec<String> {
        let events = "(SELECT thread_id, json_remove(event_json, '$.eventId') FROM work_thread_events)";
        let rows = ["work_threads", "work_thread_links", events].map(|table| rows_of(&self.machine, table));
        rows.concat().iter().map(|row| undated(&row.join(", "))).collect()
    }

    /// What an engine left for the next one, as [`Death::leaves`] says it.
    fn left(&self) -> (String, u64, u64) {
        let left = "SELECT json_extract(state_json, '$.pendingKeys'),
                      (SELECT count(*) FROM jira_issue_observations),
                      (SELECT count(*) FROM work_threads WHERE follow_state = 'waiting')
                    FROM jira_sync_state";
        let read = |row: &rusqlite::Row<'_>| Ok((row.get(0)?, row.get(1)?, row.get(2)?));
        self.store().query_row(left, [], read).unwrap()
    }

    /// Starts an engine, and kills it when a run has come that far.
    async fn dies(&self, death: &Death) {
        let stays = self.programs.join(format!("{}.stays", death.question));
        std::fs::write(&stays, "").unwrap();
        let engine = self.machine.start(&["serve", "--port", "0"]);
        self.machine.has("programs/staying").await;
        if let Some(table) = death.change {
            for change in HELD {
                let endless = "WITH RECURSIVE endless (number) AS (SELECT 1 UNION ALL SELECT number + 1 FROM endless)
                               SELECT number FROM endless";
                let held = format!(
                    "CREATE TRIGGER held_{change} BEFORE {change} ON {table}
                     BEGIN SELECT count(*) FROM ({endless}); END"
                );
                self.store().execute_batch(&held).unwrap();
            }
            std::fs::remove_file(&stays).unwrap();
        }
        let (pending, looks, waiting) = death.leaves;
        let expected = (pending.to_owned(), looks, waiting);
        let deadline = Instant::now() + LONGEST;
        while self.left() != expected {
            assert!(Instant::now() < deadline, "{:?} when {}", self.left(), death.at);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        engine.signal(Signal::KILL);
        assert_eq!(engine.ended().await.0, None);

        // It ended nobody that it had asked.
        drop(std::fs::remove_file(stays));
        for process in std::fs::read_to_string(self.programs.join("staying")).unwrap().lines() {
            let process = Pid::from_raw(process.parse().unwrap()).unwrap();
            while test_kill_process(process).is_ok() {
                assert!(Instant::now() < deadline, "an acli goes on");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
        for change in HELD {
            let given_back = format!("DROP TRIGGER IF EXISTS held_{change}");
            self.store().execute_batch(&given_back).unwrap();
        }
        assert_eq!(self.left(), expected, "{}", death.at);
        assert!(
            std::fs::metadata(self.machine.path("store/usage.sqlite-wal"))
                .unwrap()
                .len()
                > 0
        );
        // It may have been writing an event. Its lock would count for half a minute.
        drop(std::fs::remove_file(self.machine.path("logs/wide-events.lock")));
    }
}

/// The text without the instants in it. Each stands between quotes, which a text within a text has a backslash before.
fn undated(text: &str) -> String {
    let is_instant = |part: &str| part.trim_end_matches('\\').parse::<Timestamp>().is_ok();
    let parts = text
        .split('"')
        .map(|part| if is_instant(part) { "a date" } else { part });
    parts.collect::<Vec<_>>().join("\"")
}

/// Copies what is in a directory, with its links and its permissions.
fn copy(from: &Path, to: &Path) {
    let copied = Program::new("cp").arg("-Rp").arg(from.join(".")).arg(to).status();
    assert!(copied.unwrap().success());
}

/// Nothing that an engine does at its end helps here: the next one has only what is on the disk. One of each language goes on
/// from the same files.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_go_on_alike_after_one_that_was_killed() {
    for death in &DEATHS {
        let jira = Jira::new();
        (1..=4).for_each(|number| jira.shows(number, "To do", LONG_AGO));
        jira.finds("assigned", 1..=4);
        let engine = serve(&jira.machine, false).await;
        jira.after(1).await;
        stop_with_a_whole_log(engine).await;

        jira.waits_for(3);
        jira.shows(2, "Done", &now().to_string());
        jira.shows(3, "In Review", &now().to_string());
        jira.finds("changed", [2, 3]);
        jira.dies(death).await;
        jira.asked();

        let kept = TempDir::new().unwrap();
        let root = jira.machine.path("");
        copy(&root, kept.path());
        let mut told = Vec::new();
        for is_reference in [true, false] {
            for entry in std::fs::read_dir(&root).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    std::fs::remove_dir_all(path).unwrap();
                } else {
                    std::fs::remove_file(path).unwrap();
                }
            }
            copy(kept.path(), &root);
            let engine = serve(&jira.machine, is_reference).await;
            let (known, stored, mut asked) = jira.after(2).await;
            stop_with_a_whole_log(engine).await;
            for question in &mut asked {
                // How many minutes ago Jira was asked before.
                question.truncate(question.find(" AND updated").unwrap_or(question.len()));
            }
            told.push((known, stored, jira.tasks(), asked));
        }
        let [expected, found] = told.as_slice() else {
            unreachable!();
        };
        assert_eq!(found, expected, "it was killed when {}", death.at);
        // What changed is not asked again once it is noted. Nobody would look at these for hours if it was lost.
        let mut questions = vec!["KEY-2", "KEY-3", "assigned"];
        questions.extend((death.question == "changed").then_some("changed"));
        let asked: Vec<&str> = found.3.iter().filter_map(|asked| asked.split(' ').next()).collect();
        assert_eq!(asked, questions, "{}", death.at);
        let (_, looks, _) = death.leaves;
        assert_eq!(jira.left(), ("[]".to_owned(), looks + 2, 0), "{}", death.at);
    }
}
