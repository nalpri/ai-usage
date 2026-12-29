//! What the tools answer from a store. The MCP server of the TypeScript application answered the same calls in
//! `tests/golden/make-reads.js`, from stores that its own writers made.

use std::fs::{self, DirBuilder, File, Permissions};
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
use std::path::Path;
use std::time::Duration;

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_store_writer::StoreWriter;
use jiff::Timestamp;
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader, duplex, split};
use tokio::time::timeout;

use super::*;
use crate::server::tests::server;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recorded {
    now: Timestamp,
    zone: String,
    /// What comes of a payload beyond the bound: a context, and something of a delegation.
    too_long: [Value; 2],
    /// The statements that make the jobs of the stores that have them.
    jobs: Vec<String>,
    places: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    about: String,
    there: Place,
    asked: Vec<(String, Answer)>,
    /// The names in the directory of the store after that.
    left: Vec<String>,
}

/// What is in the place of the store.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Place {
    Nothing,
    Directory,
    File {
        mode: String,
        text: String,
    },
    /// A new one, after some statements.
    Store {
        #[serde(default)]
        has_jobs: bool,
        sql: Vec<String>,
        /// Where only its beginning is there.
        length: Option<u64>,
        #[serde(default)]
        is_open: bool,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Answer {
    Whole { text: String },
    Long { hash: String, length: usize },
}

fn recorded() -> Recorded {
    serde_json::from_str(include_str!("../../tests/golden/reads.json")).unwrap()
}

/// One conversation, like there: whatever is in the place of the store counts for the next call.
#[test]
fn a_store_tells_what_it_told_in_typescript() {
    let Recorded {
        now,
        zone,
        jobs,
        places,
        ..
    } = recorded();
    let home = tempfile::tempdir().unwrap();
    let clock = Clock::frozen(now);
    let server = server(home.path(), clock, TimeZone::get(&zone).unwrap());
    let store = &server.store.path;
    let (client, connection) = duplex(64 * 1024);
    let (input, output) = split(connection);
    let asking = async move {
        let (answers, mut calls) = split(client);
        let mut answers = BufReader::new(answers).lines();
        for Case {
            about,
            there,
            asked,
            left,
        } in places
        {
            let writer = put(store, there, &jobs, &clock);
            for (call, expected) in asked {
                calls.write_all(format!("{call}\n").as_bytes()).await.unwrap();
                let answer = answers.next_line().await.unwrap().unwrap();
                match expected {
                    Answer::Whole { text } => assert_eq!(answer, text, "{about}: {call}"),
                    Answer::Long { hash, length } => {
                        assert_eq!((answer.len(), sha256_hex(&answer)), (length, hash), "{about}: {call}");
                    }
                }
            }
            assert_eq!(beside(store), left, "{about}");
            drop(writer);
        }
    };
    let conversation = async { tokio::join!(server.serve(input, output), asking) };
    let runtime = crate::runtime().unwrap();
    runtime
        .block_on(async { timeout(Duration::from_secs(60), conversation).await })
        .unwrap();
}

/// More than may wait for the client: whatever comes at once is answered before anything is read again.
#[test]
fn a_client_that_reads_gets_all_that_it_asked_for_at_once() {
    let Recorded {
        now,
        zone,
        jobs,
        mut places,
        ..
    } = recorded();
    let home = tempfile::tempdir().unwrap();
    let clock = Clock::frozen(now);
    let server = server(home.path(), clock, TimeZone::get(&zone).unwrap());
    let index = places
        .iter()
        .position(|case| case.about == "as much as an answer may hold");
    let Case { there, mut asked, .. } = places.swap_remove(index.unwrap());
    put(&server.store.path, there, &jobs, &clock);
    let (call, answer) = asked.remove(0);
    let Answer::Long { length, .. } = answer else {
        panic!("the answer is short");
    };
    let often = 34 * 1024 * 1024 / length;
    let (mut client, output) = duplex(64 * 1024);
    let asked = format!("{call}\n").repeat(often);
    let mut told = Vec::new();
    let conversation = async { tokio::join!(server.serve(asked.as_bytes(), output), client.read_to_end(&mut told)) };
    let runtime = crate::runtime().unwrap();
    let ended = runtime.block_on(async { timeout(Duration::from_secs(60), conversation).await });
    assert_eq!(ended.unwrap().1.unwrap(), often * (length + 1));
}

/// Puts it in the place of the store, and gives the writer that goes on.
fn put(store: &Path, there: Place, jobs: &[String], clock: &Clock) -> Option<StoreWriter> {
    let directory = store.parent().unwrap();
    // There is none at first.
    drop(fs::remove_dir_all(directory));
    DirBuilder::new().recursive(true).mode(0o700).create(directory).unwrap();
    match there {
        Place::Nothing => {}
        Place::Directory => fs::create_dir(store).unwrap(),
        Place::File { mode, text } => {
            fs::write(store, text).unwrap();
            let mode = u32::from_str_radix(&mode, 8).unwrap();
            fs::set_permissions(store, Permissions::from_mode(mode)).unwrap();
        }
        Place::Store {
            has_jobs,
            sql,
            length,
            is_open,
        } => {
            let mut writer = StoreWriter::open(store, clock).unwrap();
            let written = writer.transaction("fixture", |database| {
                for statement in jobs.iter().filter(|_| has_jobs).chain(&sql) {
                    database.execute_batch(statement)?;
                }
                Ok(())
            });
            written.unwrap();
            if is_open {
                return Some(writer);
            }
            drop(writer);
            if let Some(length) = length {
                File::options()
                    .write(true)
                    .open(store)
                    .unwrap()
                    .set_len(length)
                    .unwrap();
            }
        }
    }
    None
}

/// The names in the directory of the store.
fn beside(store: &Path) -> Vec<String> {
    let entries = store.parent().unwrap().read_dir().unwrap();
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn a_payload_beyond_the_bound_is_not_told() {
    let [context, delegation] = recorded().too_long;
    let payload = |length: usize| stringify(&json!({ "text": "x".repeat(length - r#"{"text":""}"#.len()) }));
    for (retrieval, refusal) in [("Work context", context), ("Delegation", delegation)] {
        let told = |length| -> Value { serde_json::from_str(&succeeded(&payload(length), retrieval)).unwrap() };
        assert_eq!(told(LONGEST_ANSWER)["content"][0]["text"], payload(LONGEST_ANSWER));
        assert_eq!(told(LONGEST_ANSWER + 1), refusal);
    }
}
