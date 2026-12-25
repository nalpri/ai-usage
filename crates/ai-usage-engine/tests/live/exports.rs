//! Exports of Cursor, given to both engines.

use std::fs::{
    File, Permissions, create_dir_all, hard_link, read_dir, remove_dir_all, remove_file, set_permissions, write,
};
use std::io::Write as _;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::{Command, FileInput};
use rusqlite::Connection;
use serde_json::{Value, json};

use crate::handed::{ask, hand, inbox, named};
use crate::merges::without_dates;
use crate::support::{Machine, answering, own_words};
use crate::{rows_of, run, serve, story, text};

const COLUMNS: &str = "Date,User,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost";
const KEPT: &str = "installation/.ai-usage/cursor-exports";

/// An export with a request for each of these minutes, whose tokens and cost depend on the minute alone.
fn export(minutes: &[u32]) -> String {
    let request = |minute: &u32| {
        let kind = if minute.is_multiple_of(2) {
            "Included"
        } else {
            "On-Demand"
        };
        format!(
            "2026-06-01T10:{minute:02}:00.000Z,one@example.com,{kind},gpt-5,No,0,{0},0,1,{1},0.{minute:02}\n",
            minute + 1,
            minute + 2
        )
    };
    format!("{COLUMNS}\n{}", minutes.iter().map(request).collect::<String>())
}

/// Two conversations, of which Cursor counted the answer of the first one.
fn use_cursor(machine: &Machine) {
    let place = machine.path("home/.config/Cursor/User/globalStorage");
    create_dir_all(&place).unwrap();
    let database = Connection::open(place.join("state.vscdb")).unwrap();
    database
        .execute_batch("CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
        .unwrap();
    let began = 1_780_308_000_000_i64;
    for (key, value) in [
        ("composerData:one", json!({ "createdAt": began, "name": "One" })),
        ("bubbleId:one:a", json!({ "text": "Fix the login form", "type": 1 })),
        (
            "bubbleId:one:b",
            json!({ "tokenCount": { "inputTokens": 40 }, "type": 2 }),
        ),
        (
            "composerData:two",
            json!({ "createdAt": began + 30 * 60_000, "name": "Two" }),
        ),
        ("bubbleId:two:a", json!({ "text": "Now the page", "type": 1 })),
    ] {
        let row = (key, value.to_string());
        database.execute("INSERT INTO cursorDiskKV VALUES (?, ?)", row).unwrap();
    }
}

/// The names of the copies, with who may do what to them and how long they are.
fn copies(machine: &Machine) -> Vec<String> {
    let Ok(entries) = read_dir(machine.path(KEPT)) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|entry| {
            let (entry, file) = entry.map(|entry| (entry.file_name(), entry.metadata())).unwrap();
            let file = file.unwrap();
            format!("{} {:o} {}", entry.to_str().unwrap(), file.mode(), file.len())
        })
        .collect();
    names.sort();
    names
}

/// Who may do what in the directory of the copies, and in the one above it.
fn modes(machine: &Machine) -> Vec<Option<u32>> {
    let mode = |place| machine.path(place).metadata().ok().map(|found| found.mode());
    [KEPT, "installation/.ai-usage"].map(mode).to_vec()
}

/// A digest over the path of an export is another one in another directory.
fn without_digests(text: &str) -> String {
    let mut told = String::new();
    for word in text.split_inclusive(|character: char| !character.is_ascii_hexdigit()) {
        let digits = word.trim_end_matches(|character: char| !character.is_ascii_hexdigit());
        if digits.len() == 64 {
            told.push_str("<digest>");
            told.push_str(word.trim_start_matches(digits));
        } else {
            told.push_str(word);
        }
    }
    told
}

fn stored(machine: &Machine) -> Vec<Vec<Vec<String>>> {
    ["usage_rows", "usage_row_source_turns"]
        .into_iter()
        .map(|table| {
            let mut rows = without_dates(rows_of(machine, table));
            for column in rows.iter_mut().flatten() {
                *column = without_digests(column);
            }
            // They were in the order of a digest.
            rows.sort();
            rows
        })
        .collect()
}

struct Told {
    answers: Vec<(String, Value)>,
    events: Vec<String>,
    store: Vec<Vec<Vec<String>>>,
}

async fn story_of(is_reference: bool) -> Told {
    let machine = Machine::new(&answering());
    use_cursor(&machine);
    let engine = serve(&machine, is_reference).await;
    let mut answers = Vec::new();
    let mut import = async |what: &str, input: FileInput| {
        let answer = ask(&machine, Command::ImportCursor { input }).await;
        let sources = machine.status().await.source_control.sources;
        let of_cursor = sources.into_iter().find(|entry| entry.id == SourceId::CursorSessions);
        let entry = of_cursor.unwrap();
        let known = json!([
            entry.availability,
            entry.last_outcome,
            entry.warnings,
            entry.output_count
        ]);
        answers.push((what.to_owned(), json!([answer, known, copies(&machine)])));
    };
    let file = |name: &str| FileInput::OperatorFile {
        file_path: machine.path(name).to_str().unwrap().to_owned(),
    };
    let first = export(&[0, 1, 31]);
    for (name, text) in [
        ("My usage (May), $x;y.csv", first.as_str()),
        ("the same.csv", &first),
        ("\u{e9}t\u{e9} 2026.CSV", &export(&[1, 2, 31, 32])),
        ("usage", &export(&[4])),
        (&format!("{}.csv", "long name ".repeat(20)), &export(&[5])),
        ("marked.csv", &format!("\u{feff}{}", export(&[6]))),
        ("ends.csv", export(&[7]).trim_end()),
        ("windows.csv", &export(&[8]).replace('\n', "\r\n")),
        ("header.csv", COLUMNS),
        ("less.csv", "Date,User,Kind\n2026-06-01T10:00:00.000Z,one,Free\n"),
        ("not one line.csv", &format!("\n{}", export(&[9]))),
        ("empty.csv", ""),
        ("quoted.csv", &export(&[10]).replace("Date,", "\"Date\",")),
        ("nonsense.csv", &export(&[11, 12]).replace(",12,", ",many,")),
    ] {
        write(machine.path(name), text).unwrap();
        import(name, file(name)).await;
        assert!(machine.path(name).exists(), "{name}");
    }
    write(
        machine.path("bytes.csv"),
        [export(&[13]).as_bytes(), b"\xff\xfe\n"].concat(),
    )
    .unwrap();
    import("bytes", file("bytes.csv")).await;
    // Nothing but its size is wrong with it.
    let mut largest = File::create(machine.path("too large.csv")).unwrap();
    writeln!(largest, "{COLUMNS}").unwrap();
    largest.set_len(64 * 1024 * 1024 + 1).unwrap();
    import("too large", file("too large.csv")).await;
    symlink(machine.path("ends.csv"), machine.path("link.csv")).unwrap();
    hard_link(machine.path("windows.csv"), machine.path("second name.csv")).unwrap();
    for name in ["link.csv", "second name.csv", "missing.csv", "installation"] {
        import(name, file(name)).await;
    }

    for (id, text) in [
        ("known", first),
        ("new", export(&[14, 15])),
        ("none", "none".to_owned()),
    ] {
        import(id, hand(&machine, id, text)).await;
        assert!(!inbox(&machine, id).exists(), "{id}");
    }
    import("missing", named("missing")).await;

    // What the engine did not leave there.
    let foreign = |name: &str| machine.path(KEPT).join(name);
    write(foreign("notes.txt"), "mine").unwrap();
    import("a note", hand(&machine, "note", export(&[16]))).await;
    remove_file(foreign("notes.txt")).unwrap();
    // A name of which nothing is left. The copy is taken in, and refused from then on.
    for (name, minute) in [(".csv", 2), ("--.csv", 3)] {
        write(machine.path(name), export(&[minute])).unwrap();
        import(name, file(name)).await;
        import("after it", hand(&machine, "after", export(&[minute + 20]))).await;
        let left = copies(&machine).into_iter().filter(|copy| copy.contains("-.csv "));
        for copy in left {
            remove_file(foreign(copy.split(' ').next().unwrap())).unwrap();
        }
    }
    set_permissions(machine.path(KEPT), Permissions::from_mode(0o755)).unwrap();
    import("an open directory", hand(&machine, "open", export(&[17]))).await;
    let configuration = json!({ "cursor": { "usageExportPaths": ["../ends.csv"], "user": "ONE@example.com" } });
    write(
        machine.path("home/.config/ai-usage/config.json"),
        configuration.to_string(),
    )
    .unwrap();
    import("other settings", hand(&machine, "settings", export(&[18]))).await;
    let policy = |enabled| Command::SetSourceEnabled {
        enabled,
        source_id: SourceId::CursorSessions,
    };
    ask(&machine, policy(false)).await.unwrap();
    import("a source that is left out", hand(&machine, "disabled", export(&[19]))).await;
    ask(&machine, policy(true)).await.unwrap();

    answers.push(("all again".to_owned(), json!(ask(&machine, Command::DetectAll).await)));
    let store = stored(&machine);
    assert_eq!(engine.stop().await.0, Some(0));
    let events = story::events(&machine)
        .into_iter()
        .filter(|event| event["annotations"]["command"] == "import-cursor" || event["boundary"] == "handoff.cleanup");
    Told {
        answers,
        events: events.map(|event| story::summary(&event)).collect(),
        store,
    }
}

#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_import_the_same_exports() {
    let expected = story_of(true).await;
    let told = story_of(false).await;
    for (told, expected) in told.answers.iter().zip(&expected.answers) {
        assert_eq!(told, expected);
    }
    assert_eq!(told.answers.len(), expected.answers.len());
    assert_eq!(told.events, expected.events);
    assert_eq!(told.store, expected.store);
    let is_imported = |(_, answer): &&(String, Value)| answer[0]["Ok"]["alreadyImported"] == false;
    assert!(told.answers.iter().filter(is_imported).count() > 10);
}

/// What was there before the engine starts: the copies of another version, of a backup, or of somebody else.
#[tokio::test]
#[ignore = "runs the TypeScript engine, which needs bun and the installed packages"]
async fn both_engines_start_over_the_same_copies() {
    type Spoil = fn(&Machine);
    let spoilt: [(&str, Spoil); 10] = [
        ("a copy", |_| {}),
        ("no copy", |machine| {
            remove_file(machine.path(KEPT).join("0123456789ab-usage.csv")).unwrap();
        }),
        ("no directory", |machine| {
            remove_dir_all(machine.path("installation/.ai-usage")).unwrap();
        }),
        ("open to others", |machine| {
            set_permissions(machine.path(KEPT), Permissions::from_mode(0o755)).unwrap();
            set_permissions(machine.path("installation/.ai-usage"), Permissions::from_mode(0o755)).unwrap();
        }),
        ("a name of its own", |machine| {
            write(machine.path(KEPT).join("mine.csv"), COLUMNS).unwrap();
        }),
        ("a copy that is a link", |machine| {
            symlink("/nowhere.csv", machine.path(KEPT).join("0123456789ac-a.csv")).unwrap();
        }),
        ("a copy with two names", |machine| {
            hard_link(
                machine.path(KEPT).join("0123456789ab-usage.csv"),
                machine.path("second"),
            )
            .unwrap();
        }),
        ("a copy that is empty", |machine| {
            write(machine.path(KEPT).join("0123456789ac-a.csv"), "").unwrap();
        }),
        ("a directory that is a link", |machine| {
            std::fs::rename(machine.path(KEPT), machine.path("elsewhere")).unwrap();
            symlink(machine.path("elsewhere"), machine.path(KEPT)).unwrap();
        }),
        ("a link above it", |machine| {
            let above = machine.path("installation/.ai-usage");
            std::fs::rename(&above, machine.path("elsewhere")).unwrap();
            symlink(machine.path("elsewhere"), above).unwrap();
        }),
    ];
    for (what, spoil) in spoilt {
        let mut told = Vec::new();
        for is_reference in [true, false] {
            let machine = Machine::new(&answering());
            create_dir_all(machine.path(KEPT)).unwrap();
            let copy = machine.path(KEPT).join("0123456789ab-usage.csv");
            write(copy, export(&[0, 31])).unwrap();
            spoil(&machine);
            let command = json!({ "command": "run-source", "sourceId": "cursor.sessions" });
            let request = json!({ "command": command, "commandId": "command-1", "protocolVersion": 5 }).to_string();
            let mode = ["once", &request];
            let output = if is_reference {
                run(&machine, "apps/usage-engine/src/main.ts", &mode).await
            } else {
                machine.run(&mode).await
            };
            let answer = serde_json::from_slice(&output.stdout).unwrap_or(Value::Null);
            told.push((
                output.status.code(),
                own_words(text(&output.stderr)),
                answer["completion"]["state"].clone(),
                (copies(&machine), modes(&machine)),
                if answer.is_null() { Vec::new() } else { stored(&machine) },
            ));
        }
        assert_eq!(told[1], told[0], "{what}");
    }
}
