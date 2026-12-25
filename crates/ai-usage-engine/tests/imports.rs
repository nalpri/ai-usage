//! An engine that takes in the exports of Cursor. It does so as the TypeScript engine in `tests/live/exports.rs`.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests below")]

mod handed;
mod story;
mod support;

use std::fs::{create_dir_all, read, read_dir, remove_file, rename, write};
use std::os::unix::fs::{PermissionsExt as _, symlink};

use std::time::{Duration, Instant};

use ai_usage_config::catalogue::SourceId;
use ai_usage_control::command::{Command, FileInput};
use ai_usage_control::identity::{ConfirmationToken, DocumentDigest};
use ai_usage_control::output::Output;
use ai_usage_control::source_control::Lifecycle;
use handed::{ask, hand, inbox};
use rusqlite::Connection;
use support::{Engine, LONGEST, Machine};

const KEPT: &str = "installation/.ai-usage/cursor-exports";
/// In every text that a person could write.
const MARK: &str = "whisper";
const RUN: Command = Command::RunSource {
    source_id: SourceId::CursorSessions,
};

/// An export with a request of so many tokens for each of these minutes.
fn export(requests: &[(u32, u64)]) -> String {
    let columns = "Date,User,Kind,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Cost";
    let line = |(minute, tokens): &(u32, u64)| {
        format!("2026-06-01T10:{minute:02}:00.000Z,={MARK}(1),Included,{MARK},0,{tokens},0,0,$0.01\n")
    };
    format!("{columns}\n{}", requests.iter().map(line).collect::<String>())
}

/// The tokens of each stored Session, by its date.
fn tokens(machine: &Machine) -> Vec<u64> {
    let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
    let query = "SELECT token_total FROM usage_rows WHERE status = 'active' ORDER BY active_date";
    let mut statement = store.prepare(query).unwrap();
    let totals = statement.query_map([], |row| row.get(0)).unwrap();
    totals.collect::<Result<_, _>>().unwrap()
}

/// The same of the report that the pages read.
fn served(machine: &Machine) -> Vec<u64> {
    let store = Connection::open(machine.path("store/usage.sqlite")).unwrap();
    let query = "SELECT json_extract(row_json, '$.tokIn') FROM served_report_rows
                 JOIN served_report_current USING (revision) ORDER BY json_extract(row_json, '$.date')";
    let mut statement = store.prepare(query).unwrap();
    let totals = statement.query_map([], |row| row.get(0)).unwrap();
    totals.collect::<Result<_, _>>().unwrap()
}

fn copies(machine: &Machine) -> Vec<String> {
    let entries = read_dir(machine.path(KEPT)).unwrap();
    let mut names: Vec<_> = entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

async fn import(machine: &Machine, input: FileInput) -> (bool, String) {
    let answer = ask(machine, Command::ImportCursor { input }).await;
    let Ok(Output::CursorImport {
        already_imported,
        artifact_name,
    }) = answer
    else {
        panic!("{answer:?}");
    };
    (already_imported, artifact_name)
}

#[tokio::test]
async fn an_export_is_kept_once_and_its_requests_are_collected() {
    let machine = Machine::new("exit 3");
    let engine = machine.serve().await;
    let first = export(&[(0, 5), (30, 7)]);
    let given = machine.path(&format!("=1+1 {MARK};x.csv"));
    write(&given, &first).unwrap();
    let file_path = given.to_str().unwrap().to_owned();
    let (is_known, name) = import(&machine, FileInput::OperatorFile { file_path }).await;
    assert!(!is_known);
    assert_eq!(copies(&machine), [name.as_str()]);
    let kept = machine.path(KEPT).join(&name);
    assert_eq!(read(&kept).unwrap(), first.as_bytes());
    assert_eq!(kept.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    // Whoever waits for the import waits for them, and the file of the person stays.
    assert_eq!(tokens(&machine), [5, 7]);
    assert!(given.exists());

    // What counts is in the file, and not how it is called.
    assert_eq!(
        import(&machine, hand(&machine, "again", &first)).await,
        (true, name.clone())
    );
    assert!(!inbox(&machine, "again").exists());
    let refused = hand(&machine, "refused", format!("Date,{MARK}\n"));
    let (_, told) = ask(&machine, Command::ImportCursor { input: refused })
        .await
        .unwrap_err();
    assert!(!told.contains(MARK), "{told}");
    assert!(!inbox(&machine, "refused").exists());
    assert_eq!(copies(&machine), [name.as_str()]);
    assert_eq!(tokens(&machine), [5, 7]);

    // An operator who does not want the Sessions of Cursor may still give its exports to the application.
    let policy = |enabled| Command::SetSourceEnabled {
        enabled,
        source_id: SourceId::CursorSessions,
    };
    ask(&machine, policy(false)).await.unwrap();
    let later = hand(&machine, "later", export(&[(30, 7), (50, 9)]));
    assert!(!import(&machine, later).await.0);
    assert_eq!(copies(&machine).len(), 2);
    assert_eq!(tokens(&machine), [5, 7]);
    ask(&machine, policy(true)).await.unwrap();
    ask(&machine, RUN).await.unwrap();
    assert_eq!(tokens(&machine), [5, 7, 9]);

    let (code, said) = engine.stop().await;
    assert_eq!((code, said.contains(MARK)), (Some(0), false), "{said}");
    for event in story::lines(&machine) {
        assert!(!event.contains(MARK), "{event}");
    }
}

/// Has a database of Cursor that another program holds, and an engine that waits for it to be let go.
async fn collecting(machine: &Machine) -> (Connection, Engine) {
    let place = machine.path("home/.config/Cursor/User/globalStorage");
    create_dir_all(&place).unwrap();
    let database = Connection::open(place.join("state.vscdb")).unwrap();
    let locked = "CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB); BEGIN EXCLUSIVE";
    database.execute_batch(locked).unwrap();
    let engine = machine.serve().await;
    let deadline = Instant::now() + LONGEST;
    let is_running = async || {
        let sources = machine.status().await.source_control.sources;
        let mut sources = sources.iter();
        sources.any(|entry| entry.id == SourceId::CursorSessions && entry.lifecycle == Lifecycle::Running)
    };
    while !is_running().await {
        assert!(Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    (database, engine)
}

/// A collection that runs has its list of the copies already.
#[tokio::test]
async fn an_export_that_comes_during_a_collection_is_collected_all_the_same() {
    let machine = Machine::new("exit 3");
    let (database, engine) = collecting(&machine).await;
    let (_, ()) = tokio::join!(import(&machine, hand(&machine, "early", export(&[(0, 5)]))), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        database.execute_batch("COMMIT").unwrap();
    });
    assert_eq!(tokens(&machine), [5]);
    assert_eq!(served(&machine), [5]);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// Its owner keeps it elsewhere. The copies in it are read, and none is written through the link.
#[tokio::test]
async fn an_engine_starts_in_an_installation_that_is_a_link() {
    let machine = Machine::new("exit 3");
    let engine = machine.serve().await;
    import(&machine, hand(&machine, "first", export(&[(0, 5)]))).await;
    assert_eq!(engine.stop().await.0, Some(0));
    let kept = copies(&machine);

    rename(machine.path("installation"), machine.path("elsewhere")).unwrap();
    symlink(machine.path("elsewhere"), machine.path("installation")).unwrap();
    let engine = machine.serve().await;
    ask(&machine, RUN).await.unwrap();
    assert_eq!(tokens(&machine), [5]);
    let input = hand(&machine, "second", export(&[(30, 7)]));
    ask(&machine, Command::ImportCursor { input }).await.unwrap_err();
    assert_eq!(copies(&machine), kept);
    assert_eq!(engine.stop().await.0, Some(0));
}

/// The file may be the very database that is read, whose locks end when anybody closes it.
#[tokio::test]
async fn a_file_of_another_machine_is_not_opened_during_a_collection() {
    let preview = |input| Command::PreviewMerge { input };
    let confirm = |input| Command::ConfirmMerge {
        confirmation_token: ConfirmationToken::parse(&format!("v1.{}", "a".repeat(64))).unwrap(),
        document_digest: DocumentDigest::parse(&"a".repeat(64)).unwrap(),
        input,
    };
    let commands: [&dyn Fn(FileInput) -> Command; 2] = [&preview, &confirm];
    for command in commands {
        let machine = Machine::new("exit 3");
        let (database, engine) = collecting(&machine).await;
        let mut asking = std::pin::pin!(ask(&machine, command(hand(&machine, "early", "{}"))));
        let waited = tokio::time::timeout(Duration::from_millis(300), &mut asking).await;
        assert!(waited.is_err() && inbox(&machine, "early").exists(), "{waited:?}");
        database.execute_batch("COMMIT").unwrap();
        assert!(asking.await.is_err());
        assert!(!inbox(&machine, "early").exists());
        assert_eq!(engine.stop().await.0, Some(0));
    }
}

/// To read them would count what nobody imported, and to leave them out would take Sessions away without a word.
#[tokio::test]
async fn an_engine_does_not_start_over_copies_that_it_did_not_make() {
    type Spoil = fn(&Machine);
    let spoilt: [Spoil; 3] = [
        |machine| write(machine.path(KEPT).join("mine.csv"), export(&[(0, 5)])).unwrap(),
        |machine| symlink("/nowhere.csv", machine.path(KEPT).join("0123456789ab-a.csv")).unwrap(),
        |machine| write(machine.path(KEPT).join("0123456789ab-a.csv"), "").unwrap(),
    ];
    for spoil in spoilt {
        let machine = Machine::new("exit 3");
        create_dir_all(machine.path(KEPT)).unwrap();
        spoil(&machine);
        let before = copies(&machine);
        let (code, said) = machine.start(&["serve", "--port", "0"]).ended().await;
        assert_eq!(code, Some(1), "{said}");
        assert!(said.contains("startupPhase=recovery"), "{said}");
        assert_eq!(copies(&machine), before);
        // The operator takes it away.
        remove_file(machine.path(KEPT).join(&before[0])).unwrap();
        assert_eq!(machine.serve().await.stop().await.0, Some(0));
    }
}
