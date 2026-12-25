//! Another program has a database open that both engines read.

use std::fs::create_dir_all;

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::Command;
use rusqlite::Connection;
use serde_json::{Value, json};

use crate::support::Machine;
use crate::{ask, serve};

/// What the program did last, how it came to that, and whether nobody else can read then.
struct Held {
    what: &'static str,
    /// Each one of a connection that stays open.
    statements: &'static [&'static str],
    is_busy: bool,
}

const READ: &str = "SELECT count(*) FROM cursorDiskKV";
const WRITE: &str = "INSERT INTO cursorDiskKV VALUES ('unfinished', '')";

const IN_PLACE: [Held; 5] = [
    Held {
        what: "is open",
        statements: &[READ],
        is_busy: false,
    },
    Held {
        what: "is being read",
        statements: &["BEGIN", READ],
        is_busy: false,
    },
    Held {
        what: "is being written",
        statements: &["BEGIN IMMEDIATE", WRITE],
        is_busy: false,
    },
    Held {
        what: "is locked",
        statements: &["BEGIN EXCLUSIVE", WRITE],
        is_busy: true,
    },
    Held {
        what: "is held alone",
        statements: &["PRAGMA locking_mode = EXCLUSIVE", WRITE],
        is_busy: true,
    },
];

const THROUGH_A_LOG: [Held; 7] = [
    Held {
        what: "is open",
        statements: &[READ],
        is_busy: false,
    },
    Held {
        what: "is being read",
        statements: &["BEGIN", READ],
        is_busy: false,
    },
    Held {
        what: "is being written",
        statements: &["BEGIN IMMEDIATE", WRITE],
        is_busy: false,
    },
    Held {
        what: "is locked",
        statements: &["BEGIN EXCLUSIVE", WRITE],
        is_busy: false,
    },
    Held {
        what: "is open, with a log that was emptied",
        statements: &[WRITE, "PRAGMA wal_checkpoint(TRUNCATE)"],
        is_busy: false,
    },
    Held {
        what: "is held alone, without a log",
        statements: &["PRAGMA locking_mode = EXCLUSIVE", READ],
        is_busy: true,
    },
    Held {
        what: "is held alone, with a log",
        statements: &["PRAGMA locking_mode = EXCLUSIVE", WRITE],
        is_busy: true,
    },
];

/// Runs a statement to its end, whether it gives rows or not.
fn execute(database: &Connection, statement: &str) {
    let mut statement = database.prepare(statement).unwrap();
    let mut rows = statement.query([]).unwrap();
    while rows.next().unwrap().is_some() {}
}

/// Every lock that SQLite has. The engines are other processes than the one that holds the database.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_read_a_database_that_another_program_has_open_or_say_that_they_cannot() {
    const SESSIONS: SourceId = SourceId::CursorSessions;
    let mut told: Vec<Vec<(String, Value)>> = Vec::new();
    for is_reference in [true, false] {
        let machine = Machine::new("exit 3");
        let path = machine.path("home/.config/Cursor/User/globalStorage/state.vscdb");
        create_dir_all(path.parent().unwrap()).unwrap();
        let table = "CREATE TABLE cursorDiskKV (key, value)";
        Connection::open(&path).unwrap().execute_batch(table).unwrap();
        let engine = serve(&machine, is_reference).await;
        let mut found = Vec::new();
        let mut tokens = 0;
        for (journal, all) in [("DELETE", IN_PLACE.as_slice()), ("WAL", THROUGH_A_LOG.as_slice())] {
            for Held {
                what,
                statements,
                is_busy,
            } in all
            {
                // It changed since the engine read it, so what is known of it does not count.
                let writer = Connection::open(&path).unwrap();
                execute(&writer, &format!("PRAGMA journal_mode = {journal}"));
                let answer = json!({ "type": 2, "tokenCount": { "inputTokens": 1 } }).to_string();
                writer
                    .execute(
                        "INSERT INTO cursorDiskKV VALUES ('bubbleId:one:' || random(), ?)",
                        [answer],
                    )
                    .unwrap();
                writer.close().unwrap();
                tokens += 1;
                let program = Connection::open(&path).unwrap();
                for statement in *statements {
                    execute(&program, statement);
                }
                let what = format!("{journal}: it {what}");
                drop(machine.ran(SESSIONS).await);
                ask(&machine, Command::RunSource { source_id: SESSIONS }).await.unwrap();
                let run = machine.ran(SESSIONS).await;
                let warnings: Vec<String> = run.warnings.into_iter().map(|warning| warning.code).collect();
                let stored: Option<u64> = Connection::open(machine.path("store/usage.sqlite"))
                    .unwrap()
                    .query_row("SELECT sum(token_total) FROM usage_rows", (), |row| row.get(0))
                    .unwrap();
                let expected = if *is_busy { vec!["openDatabase"] } else { Vec::new() };
                assert_eq!(warnings, expected, "{what}, the reference: {is_reference}");
                assert_eq!(
                    stored == Some(tokens),
                    !is_busy,
                    "{what}, the reference: {is_reference}"
                );
                found.push((what, json!([run.input_count, run.output_count, stored])));
            }
        }
        assert_eq!(engine.stop().await.0, Some(0));
        told.push(found);
    }
    let [expected, found] = told.as_slice() else {
        unreachable!();
    };
    assert_eq!(found, expected);
}
