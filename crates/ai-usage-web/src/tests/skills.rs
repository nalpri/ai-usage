//! The Skills of a person. Each test makes the home, the library and the projects that it needs, in a directory of its own.
//! `tests/golden/skills.js` says what the TypeScript application answers about such files, and what it makes of them.

use std::collections::BTreeSet;
use std::fs::{self, Permissions};
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use ai_usage_config::files::ConfigFiles;
use ai_usage_domain::instant::Instant as Moment;
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::clock::Clock;
use axum::http::StatusCode;
use reqwest::RequestBuilder;
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

use super::{Parts, Server, Store, answer_of, code_of, places};
use crate::services::Places;

/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(60);
/// A writer waits this long for another program. A test that holds up a writer proves nothing once it took as long itself.
const PATIENCE: Duration = Duration::from_secs(9);

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/skills.json")).unwrap()
}

/// What stands in the golden file for the texts that are too long for it, with each of them.
fn long_texts(golden: &Value) -> Vec<(&str, String)> {
    let long = golden["long"].as_object().unwrap();
    long.iter()
        .map(|(name, text)| {
            let times = usize::try_from(text[1].as_u64().unwrap()).unwrap();
            (name.as_str(), text[0].as_str().unwrap().repeat(times))
        })
        .collect()
}

/// The directory that all files of a test are in.
struct Place {
    _directory: TempDir,
    root: String,
}

impl Place {
    fn new() -> Self {
        let directory = TempDir::new().unwrap();
        let root = directory.path().canonicalize().unwrap();
        Self {
            root: root.to_str().unwrap().to_owned(),
            _directory: directory,
        }
    }

    fn at(&self, path: &str) -> PathBuf {
        Path::new(&self.root).join(path)
    }

    fn within(&self, text: &str) -> String {
        text.replace("<root>", &self.root)
    }

    /// Does what `golden/disk.js` does with a list of entries, and removes the ones that are only named.
    fn plant(&self, entries: &Value) {
        let mut modes = Vec::new();
        for entry in entries.as_array().unwrap() {
            if let Some(gone) = entry["gone"].as_str() {
                fs::remove_dir_all(self.at(gone)).unwrap();
                continue;
            }
            let place = self.at(entry["path"].as_str().unwrap());
            if let Some(link) = entry["link"].as_str() {
                symlink(self.within(link), place).unwrap();
                continue;
            }
            let mut usual = 0o755;
            if let Some(text) = entry["text"].as_str() {
                let times = entry["times"].as_u64().unwrap_or(1);
                let text = self.within(text).repeat(usize::try_from(times).unwrap());
                fs::write(&place, text).unwrap();
                usual = 0o644;
            } else {
                fs::create_dir_all(&place).unwrap();
            }
            let mode = entry["mode"].as_u64().unwrap_or(usual);
            modes.push((place, u32::try_from(mode).unwrap()));
        }
        for (place, mode) in modes.iter().rev() {
            fs::set_permissions(place, Permissions::from_mode(*mode)).unwrap();
        }
    }

    /// Every entry with its mode and what it holds, and of a file how many names it has, as the generator writes them.
    fn listing(&self) -> BTreeSet<String> {
        let mut lines = BTreeSet::new();
        let mut directories = vec![PathBuf::from(&self.root)];
        while let Some(directory) = directories.pop() {
            for entry in fs::read_dir(directory).unwrap() {
                let place = entry.unwrap().path();
                let metadata = place.symlink_metadata().unwrap();
                let bytes = place.strip_prefix(&self.root).unwrap().as_os_str().as_bytes();
                let shown: String = bytes.iter().copied().map(char::from).collect();
                let mode = metadata.mode() & 0o777;
                lines.insert(if metadata.is_symlink() {
                    let link = fs::read_link(&place).unwrap();
                    format!("{shown} -> {}", link.to_str().unwrap().replace(&self.root, "<root>"))
                } else if metadata.is_dir() {
                    directories.push(place);
                    format!("{shown}/ {mode:o}")
                } else {
                    let text = fs::read_to_string(&place).unwrap().replace(&self.root, "<root>");
                    format!("{shown} {mode:o} {} {}", metadata.nlink(), sha256_hex(&text))
                });
            }
        }
        lines
    }

    /// An answer in the words of the golden file. The number of a directory is another one in every home, so only that it is
    /// told right is of interest.
    fn shown(&self, mut answer: Value, long: &[(&str, String)]) -> Value {
        without_identities(&mut answer);
        let mut text = answer.to_string().replace(&self.root, "<root>");
        for (name, full) in long {
            text = text.replace(full, name);
        }
        serde_json::from_str(&text).unwrap()
    }

    /// The store that a course names, if it has one.
    fn store(&self, golden: &Value, course: &Value) -> Option<Store> {
        let name = course["store"].as_str()?;
        let change = golden["stores"][name].as_str().unwrap_or_default();
        let of_place = "UPDATE served_report_rows SET source_row_json = replace(source_row_json, '<root>'";
        let change = self.within(change);
        let damage = format!("{of_place}, '{}'); PRAGMA foreign_keys = OFF; {change}", self.root);
        let store = Store::new(golden, "sessions").change(&damage);
        match name {
            "empty file" => fs::write(store.path(), "").unwrap(),
            "damaged" => fs::write(store.path(), "Not SQLite").unwrap(),
            _ => {}
        }
        Some(store)
    }

    /// The server of the person whose home is there.
    async fn server(&self, database: PathBuf) -> Server {
        // Of a lock and of a file it counts how old they are.
        self.server_at(database, Clock::from_environment().unwrap()).await
    }

    async fn server_at(&self, database: PathBuf, clock: Clock) -> Server {
        let home = self.at("home");
        let parts = Parts {
            configuration: ConfigFiles::new(&home, &self.at("installation")),
            places: Places {
                home,
                ..places(database)
            },
            clock,
            ..Parts::default()
        };
        parts.serve().await
    }
}

fn without_identities(answer: &mut Value) {
    match answer {
        Value::Object(members) => {
            if let Some(path) = members.get("canonicalPath").and_then(Value::as_str) {
                let metadata = fs::symlink_metadata(path).unwrap();
                assert_eq!(members["dev"], metadata.dev().to_string());
                assert_eq!(members["ino"], metadata.ino().to_string());
                members.insert("dev".to_owned(), json!("<dev>"));
                members.insert("ino".to_owned(), json!("<ino>"));
            }
            members.values_mut().for_each(without_identities);
        }
        Value::Array(values) => values.iter_mut().for_each(without_identities),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

/// A directory is read in the order of the disk, which is another one on every machine, and what is said of the whole
/// library or project is told in this order.
fn in_order(answer: &mut Value) {
    if let Value::Array(answers) = answer {
        answers.iter_mut().for_each(in_order);
        return;
    }
    for whole in ["/diagnostics", "/snapshot/diagnostics"] {
        if let Some(Value::Array(diagnostics)) = answer.pointer_mut(whole) {
            for found in diagnostics.iter_mut() {
                found.sort_all_objects();
            }
            diagnostics.sort_by_cached_key(Value::to_string);
        }
    }
}

/// As a page of this server sends it.
fn sending(server: &Server, procedure: &str, body: impl Into<String>) -> RequestBuilder {
    let path = format!("/api/v1/skills/{procedure}");
    server.post(&path, body).header("origin", &server.origin)
}

fn courses(golden: &Value) -> impl Iterator<Item = &Value> {
    golden["courses"].as_array().unwrap().iter()
}

/// Whether a course asks how the Skills are used, at the moment of the golden file.
fn is_about_use(course: &Value) -> bool {
    course["steps"][0]["ask"] == "observations"
}

#[tokio::test]
async fn the_skills_are_shown_and_changed_as_by_the_typescript_application() {
    let golden = golden();
    let long = long_texts(&golden);
    let mut asked = BTreeSet::new();
    for course in courses(&golden).filter(|course| !is_about_use(course)) {
        let place = Place::new();
        place.plant(&course["entries"]);
        let store = place.store(&golden, course);
        let database = store.as_ref().map_or_else(|| place.at("no-store.sqlite"), Store::path);
        let server = place.server(database).await;
        let mut before = place.listing();
        let steps = course["steps"].as_array().unwrap();
        for (index, step) in steps.iter().enumerate() {
            if !step["change"].is_null() {
                place.plant(&step["change"]);
                before = place.listing();
                continue;
            }
            let procedure = step["ask"].as_str().unwrap();
            asked.insert(procedure);
            let mut body = place.within(step["body"].as_str().unwrap());
            for (name, full) in &long {
                body = body.replace(name, full);
            }
            let context = format!("{}, step {index}: {procedure} {}", course["name"], step["body"]);
            let (status, _, answer) = answer_of(sending(&server, procedure, body)).await;
            let mut answer = place.shown(answer, &long);
            let same = step["same"]
                .as_u64()
                .map(|earlier| &steps[usize::try_from(earlier).unwrap()]);
            let mut expected = same.unwrap_or(step)["answer"].clone();
            in_order(&mut answer);
            in_order(&mut expected);
            assert_eq!(json!(status.as_u16()), step["status"], "{context}: {answer:#}");
            assert_eq!(answer, expected, "{context}");
            let after = place.listing();
            assert_disk(step, [&before, &after], &context);
            before = after;
            server
                .told
                .assert(&format!("/api/v1/skills/{procedure}"), step, &context);
        }
    }
    assert_eq!(asked.len(), 13, "{asked:?}");
}

/// What a step did to the files, against what the golden file has of it.
fn assert_disk(step: &Value, [before, after]: [&BTreeSet<String>; 2], context: &str) {
    let disk = json!({
        "gone": before.difference(after).collect::<Vec<_>>(),
        "new": after.difference(before).collect::<Vec<_>>(),
    });
    let unchanged = json!({ "gone": [], "new": [] });
    assert_eq!(disk, *step.get("disk").unwrap_or(&unchanged), "{context}");
}

/// The answers are compared as they are written, with the order of their members.
#[tokio::test]
async fn how_the_skills_are_used_is_told_in_the_bytes_of_the_typescript_application() {
    let golden = golden();
    let moment = jiff::Timestamp::from_millisecond(golden["clock"].as_i64().unwrap()).unwrap();
    let mut statuses = BTreeSet::new();
    for course in courses(&golden).filter(|course| is_about_use(course)) {
        let place = Place::new();
        place.plant(&course["entries"]);
        let store = place.store(&golden, course);
        let database = store.as_ref().map_or_else(|| place.at("no-store.sqlite"), Store::path);
        // Another program is in the middle of a change.
        let _held = (course["store"] == "busy").then(|| {
            let connection = Connection::open(&database).unwrap();
            connection.execute_batch("BEGIN EXCLUSIVE").unwrap();
            connection
        });
        let server = place.server_at(database, Clock::frozen(moment)).await;
        let mut before = place.listing();
        let steps = course["steps"].as_array().unwrap();
        for (index, step) in steps.iter().enumerate() {
            if !step["change"].is_null() {
                place.plant(&step["change"]);
                before = place.listing();
                continue;
            }
            let procedure = step["ask"].as_str().unwrap();
            let context = format!("{}, step {index}: {procedure}", course["name"]);
            let response = sending(&server, procedure, step["body"].as_str().unwrap())
                .send()
                .await
                .unwrap();
            let status = response.status().as_u16();
            let answer = response.text().await.unwrap();
            assert_eq!(json!(status), step["status"], "{context}: {answer}");
            let same = step["same"]
                .as_u64()
                .map(|earlier| &steps[usize::try_from(earlier).unwrap()]);
            let expected = place.within(&same.unwrap_or(step)["answer"].to_string());
            if procedure == "observations" {
                statuses.insert(status);
                assert_eq!(answer, expected, "{context}");
            } else {
                // The switches of the source state have another order in each application.
                let read = |text: &str| serde_json::from_str::<Value>(text).unwrap();
                assert_eq!(read(&answer), read(&expected), "{context}");
            }
            let after = place.listing();
            assert_disk(step, [&before, &after], &context);
            before = after;
            server
                .told
                .assert(&format!("/api/v1/skills/{procedure}"), step, &context);
        }
    }
    assert_eq!(statuses, BTreeSet::from([200, 503]));
}

const FIRST: &str = "home/first";
const SECOND: &str = "home/second";
const NOTES: &str = "library/skills/write-notes/SKILL.md";
const OLD: &str = "---\nname: write-notes\ndescription: To write notes\n---\n";

/// A library with one Skill, and two directories that it belongs into.
fn small() -> Place {
    let place = Place::new();
    let target = |path: &str| {
        let path = place.at(path);
        json!({ "enabled": true, "kind": "native", "path": path, "scope": "system" })
    };
    let targets = json!({ "first": target(FIRST), "second": target(SECOND) });
    let skills = json!({ "sourceRepoPath": place.at("library"), "targets": targets });
    let settings = json!({ "skills": skills }).to_string();
    place.plant(&json!([
        { "path": FIRST },
        { "path": SECOND },
        { "path": "library/skills/write-notes" },
        { "path": NOTES, "text": OLD },
        { "path": "home/.config/ai-usage", "mode": 0o700 },
        { "path": "home/.config/ai-usage/config.json", "text": settings },
    ]));
    place
}

/// The lock that a program of another host has for the second directory.
struct Taken {
    lock: PathBuf,
    since: Instant,
}

impl Taken {
    fn by_another_program(place: &Place) -> Self {
        let locks = place.at("home/.config/ai-usage/skills-projection-locks");
        fs::create_dir_all(&locks).unwrap();
        fs::set_permissions(&locks, Permissions::from_mode(0o700)).unwrap();
        let now = Moment::from(Clock::from_environment().unwrap().now());
        let owner = json!({
            "createdAt": now,
            "heartbeatAt": now,
            "hostname": "another-host",
            "ownerId": "10000000-0000-4000-8000-000000000001",
            "pid": 1,
            "version": 1,
        });
        let lock = locks.join(format!("{}.lock", sha256_hex(place.at(SECOND).to_str().unwrap())));
        let since = Instant::now();
        fs::write(&lock, format!("{owner}\n")).unwrap();
        Self { lock, since }
    }

    /// Whether whoever waits for it still did so until now.
    fn give_back(self) -> bool {
        fs::remove_file(&self.lock).unwrap();
        self.since.elapsed() < PATIENCE
    }
}

fn is_there(place: &Path) -> bool {
    place.symlink_metadata().is_ok()
}

async fn appears(place: &Path) {
    let coming = async {
        while !is_there(place) {
            sleep(Duration::from_millis(10)).await;
        }
    };
    timeout(LONGEST, coming).await.unwrap();
}

/// The page of another site can have a browser send these, and then nothing says from where they come.
#[tokio::test]
async fn nothing_is_changed_for_who_does_not_say_that_it_is_a_page_of_this_server() {
    let place = small();
    let server = place.server(place.at("no-store.sqlite")).await;
    let before = place.listing();
    for (procedure, body) in [
        ("createTargetDirectory", json!({ "targetId": "first" })),
        ("reconcileAll", json!({})),
        ("reconcileOne", json!({ "skillName": "write-notes" })),
        ("refreshSnapshot", json!({})),
        ("saveConfig", json!({})),
        (
            "saveManagedMarkdown",
            json!({ "baseSha256": sha256_hex(OLD), "content": "Other.\n", "skillName": "write-notes" }),
        ),
        (
            "toggleProjection",
            json!({ "enabled": false, "skillName": "write-notes" }),
        ),
    ] {
        let path = format!("/api/v1/skills/{procedure}");
        let (status, _, refusal) = answer_of(server.post(&path, body.to_string())).await;
        assert_eq!(
            (status.as_u16(), code_of(&refusal)),
            (403, "CsrfRejected"),
            "{procedure}"
        );
    }
    assert_eq!(place.listing(), before);
}

#[tokio::test]
async fn a_change_whose_page_left_comes_to_its_end_and_holds_up_no_other_request() {
    for _ in 0..5 {
        let place = small();
        let [first, second] = [FIRST, SECOND].map(|target| place.at(target).join("write-notes"));
        let taken = Taken::by_another_program(&place);
        let server = place.server(place.at("no-store.sqlite")).await;
        let page = tokio::spawn(sending(&server, "reconcileAll", "{}").send());
        appears(&first).await;
        page.abort();
        let (status, _, labels) = answer_of(server.post("/api/v1/campaign/labelOverrides", "{}")).await;
        let is_half_done = !is_there(&second);
        if !taken.give_back() {
            continue;
        }
        assert_eq!(status, StatusCode::OK, "{labels}");
        assert!(is_half_done);
        appears(&second).await;
        let (_, _, seen) = answer_of(sending(&server, "snapshot", "{}")).await;
        assert_eq!(seen["summary"]["healthyProjectionCount"], 2, "{seen:#}");
        let (status, _, done) = answer_of(sending(&server, "reconcileAll", "{}")).await;
        assert_eq!((status, &done["actions"]), (StatusCode::OK, &json!([])));
        let locks: Vec<_> = place
            .listing()
            .into_iter()
            .filter(|line| line.contains(".lock"))
            .collect();
        assert_eq!(locks, Vec::<String>::new());
        return;
    }
    panic!("this machine is slower than a writer is patient");
}

#[tokio::test]
async fn of_two_saves_over_the_same_text_one_passes_and_the_other_is_told_of_the_conflict() {
    let place = small();
    let server = place.server(place.at("no-store.sqlite")).await;
    let mut before = OLD.to_owned();
    for round in 0..10 {
        let texts = ["one", "the other"].map(|page| format!("{OLD}{round} of {page}\n"));
        let [one, other] = texts.each_ref().map(|text| {
            let save = json!({ "baseSha256": sha256_hex(&before), "content": text, "skillName": "write-notes" });
            answer_of(sending(&server, "saveManagedMarkdown", save.to_string()))
        });
        let ((_, _, one), (_, _, other)) = tokio::join!(one, other);
        let conflict = json!({ "reason": "conflict" });
        let winner = match (&one, &other) {
            (_, lost) if *lost == conflict => 0,
            (lost, _) if *lost == conflict => 1,
            _ => panic!("{one:#}\n{other:#}"),
        };
        let [won, _] = if winner == 0 { [&one, &other] } else { [&other, &one] };
        assert_eq!(won["document"]["content"], texts[winner], "{won:#}");
        assert_eq!(fs::read_to_string(place.at(NOTES)).unwrap(), texts[winner]);
        before.clone_from(&texts[winner]);
    }
}
