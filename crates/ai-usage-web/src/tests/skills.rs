//! The Skills of a person. Each test makes the home, the library and the projects that it needs, in a directory of its own.
//! `tests/golden/skills.js` says what the TypeScript application answers about such files, and what it makes of them.

use std::collections::BTreeSet;
use std::error::Error as _;
use std::fs::{self, File, Permissions};
use std::os::unix::ffi::OsStrExt as _;
use std::os::unix::fs::{MetadataExt as _, PermissionsExt as _, symlink};
use std::panic::{AssertUnwindSafe, resume_unwind};
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::process::Command;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use ai_usage_config::files::ConfigFiles;
use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use ai_usage_store::local_projects::local_projects;
use ai_usage_store::served::ServedRevision;
use ai_usage_store::text_order::TextOrder;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use axum::{Extension, Router};
use futures_util::FutureExt as _;
use reqwest::RequestBuilder;
use rusqlite::Connection;
use serde_json::{Map, Value, json};
use tempfile::TempDir;
use tokio::sync::oneshot;
use tokio::task::spawn_blocking;
use tokio::time::{sleep, timeout};
use tower::ServiceExt as _;

use super::{Parts, Server, Store, Told, answer_of, code_of, places};
use crate::idle::ClientConnection;
use crate::listener::application;
use crate::services::Places;

/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(60);
/// How long a change waits for a lock that another program has.
const OF_A_LOCK: Duration = Duration::from_secs(10);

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

    /// A store whose Sessions ran in this directory.
    fn store(&self, golden: &Value, name: &str) -> Store {
        let change = self.within(golden["stores"][name].as_str().unwrap_or_default());
        let of_place = "UPDATE served_report_rows SET source_row_json = replace(source_row_json, '<root>'";
        let damage = format!("{of_place}, '{}'); PRAGMA foreign_keys = OFF; {change}", self.root);
        let store = Store::new(golden, "sessions").change(&damage);
        match name {
            "empty file" => fs::write(store.path(), "").unwrap(),
            "damaged" => fs::write(store.path(), "Not SQLite").unwrap(),
            _ => {}
        }
        store
    }

    /// The settings of the library with these directories.
    fn settings(&self, targets: &[&str]) -> Value {
        let target = |path: &&str| {
            let target = json!({ "enabled": true, "kind": "native", "path": self.at(path), "scope": "system" });
            (path.replace("home/", ""), target)
        };
        let targets: Map<String, Value> = targets.iter().map(target).collect();
        json!({ "sourceRepoPath": self.at("library"), "targets": targets })
    }

    fn saved_settings(&self) -> Value {
        let text = fs::read_to_string(self.at(SETTINGS)).unwrap();
        serde_json::from_str::<Value>(&text).unwrap()["skills"].clone()
    }

    fn links(&self) -> [PathBuf; 2] {
        [FIRST, SECOND].map(|target| self.at(target).join("write-notes"))
    }

    /// Of the switches, of the one `SKILL.md` and of both directories.
    fn locks(&self) -> [PathBuf; 4] {
        let of_target = |target| {
            let name = sha256_hex(self.at(target).to_str().unwrap());
            self.at(&format!("{LOCKS}/{name}.lock"))
        };
        let switches = self.at("library/.skill-tracker/state.json.ai-usage.lock");
        let markdown = self.at(&format!("{NOTES}.ai-usage.lock"));
        [switches, markdown, of_target(FIRST), of_target(SECOND)]
    }

    /// Of a server of the person whose home is there.
    fn parts(&self, database: PathBuf) -> Parts {
        let home = self.at("home");
        Parts {
            configuration: ConfigFiles::new(&home, &self.at("installation")),
            places: Places {
                home,
                ..places(database)
            },
            // Of a lock and of a file it counts how old they are.
            clock: Clock::from_environment().unwrap(),
            ..Parts::default()
        }
    }

    async fn server(&self, database: PathBuf) -> Server {
        self.parts(database).serve().await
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
        let store = course["store"].as_str().map(|name| place.store(&golden, name));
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

/// Asks without a connection. Such a request only goes on when somebody looks whether it is answered.
async fn answer_without_connection(router: &Router, procedure: &str, body: String) -> (StatusCode, Value) {
    let request = Request::post(format!("/api/v1/skills/{procedure}"))
        .header("host", "127.0.0.1:3000")
        .header("origin", "http://127.0.0.1:3000")
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    let response = router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

/// Somebody saves other settings while it is looked up where Sessions ran.
#[test]
fn projects_are_shown_by_the_settings_that_the_typescript_application_goes_by() {
    // There is one thread that reads the disk, so a test can keep it from doing so.
    let mut runtime = tokio::runtime::Builder::new_current_thread();
    let runtime = runtime.enable_all().max_blocking_threads(1).build().unwrap();
    runtime.block_on(projects_with_settings_that_change());
}

async fn projects_with_settings_that_change() {
    let golden = golden();
    let course = &golden["meanwhile"];
    let steps = course["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 2);
    for step in steps {
        let place = Place::new();
        place.plant(&course["entries"]);
        let store = place.store(&golden, "sessions");
        let services = place.parts(store.path()).services(&Told::default());
        let work = services.skills.under_way();
        let connection = Extension(ConnectInfo(ClientConnection::default()));
        let router = application(Some(services), None, 3000).layer(connection);
        let ask = |procedure, body: &Value| {
            let body = place.within(body.as_str().unwrap());
            answer_without_connection(&router, procedure, body)
        };
        let procedure = step["ask"].as_str().unwrap();
        let (until, ends) = mpsc::channel::<()>();
        let taken = spawn_blocking(move || ends.recv_timeout(LONGEST));
        let mut first = pin!(ask(procedure, &step["body"]));
        // The first that it does is to read the settings, once the thread is free. Then it waits until somebody looks again.
        assert!(first.as_mut().now_or_never().is_none());
        drop(until);
        assert_eq!(taken.await.unwrap(), Err(RecvTimeoutError::Disconnected));
        work.close();
        timeout(LONGEST, work.wait()).await.unwrap();
        let (status, saved) = ask("saveConfig", &course["settings"]).await;
        assert_eq!(status, StatusCode::OK, "{saved:#}");
        let (status, answer) = first.await;
        let (mut answer, mut expected) = (place.shown(answer, &[]), step["answer"].clone());
        in_order(&mut answer);
        in_order(&mut expected);
        assert_eq!((status, answer), (StatusCode::OK, expected), "{procedure}");
    }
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
        let store = course["store"].as_str().map(|name| place.store(&golden, name));
        let database = store.as_ref().map_or_else(|| place.at("no-store.sqlite"), Store::path);
        // Another program is in the middle of a change.
        let _held = (course["store"] == "busy").then(|| {
            let connection = Connection::open(&database).unwrap();
            connection.execute_batch("BEGIN EXCLUSIVE").unwrap();
            connection
        });
        let clock = Clock::frozen(moment);
        let server = Parts {
            clock,
            ..place.parts(database)
        }
        .serve()
        .await;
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
const SETTINGS: &str = "home/.config/ai-usage/config.json";
const LOCKS: &str = "home/.config/ai-usage/skills-projection-locks";
const OLD: &str = "---\nname: write-notes\ndescription: To write notes\n---\n";

/// A library with one Skill, and two directories that it belongs into.
fn small() -> Place {
    let place = Place::new();
    let settings = json!({ "skills": place.settings(&[FIRST, SECOND]) }).to_string();
    place.plant(&json!([
        { "path": FIRST },
        { "path": SECOND },
        { "path": "library/.skill-tracker", "mode": 0o700 },
        { "path": "library/skills/write-notes" },
        { "path": NOTES, "text": OLD },
        { "path": "home/.config/ai-usage", "mode": 0o700 },
        { "path": LOCKS, "mode": 0o700 },
        { "path": SETTINGS, "text": settings },
    ]));
    place
}

/// A lock that another program has, with a named pipe in its place. Whoever wants the lock opens it to see whose it is, and
/// only then can it be opened to write. So a test learns that somebody waits, however long that takes.
struct Taken(PathBuf);

impl Taken {
    fn new(lock: &Path) -> Self {
        assert!(Command::new("mkfifo").arg(lock).status().unwrap().success());
        Self(lock.to_owned())
    }

    /// Comes back once somebody looks at it.
    async fn is_wanted(&self) {
        self.is_wanted_within(LONGEST).await;
    }

    /// Whoever wants it looks at it all the time, until they give up.
    async fn is_still_wanted(&self) {
        self.is_wanted_within(OF_A_LOCK).await;
    }

    async fn is_wanted_within(&self, longest: Duration) {
        let (says_so, is_wanted) = oneshot::channel();
        let lock = self.0.clone();
        // Not a thread of the runtime, which would wait for it when nobody ever comes.
        thread::spawn(move || says_so.send(File::options().write(true).open(lock).map(drop)));
        timeout(longest, is_wanted).await.unwrap().unwrap().unwrap();
    }

    fn give_back(self) {
        fs::remove_file(self.0).unwrap();
    }
}

/// Tries this, which makes a home of its own and has a lock in it for a while. On a slow machine that may be longer than the
/// server waits for the lock. A failure after that time says nothing of the server, and then it is tried again, also when
/// something was waited for in vain meanwhile.
async fn in_time(attempt: impl AsyncFn()) {
    let begun = Instant::now();
    loop {
        let tried = Instant::now();
        let Err(failure) = AssertUnwindSafe(attempt()).catch_unwind().await else {
            return;
        };
        if tried.elapsed() < OF_A_LOCK || begun.elapsed() > 3 * LONGEST {
            resume_unwind(failure);
        }
    }
}

fn is_there(place: &Path) -> bool {
    place.symlink_metadata().is_ok()
}

async fn comes_true(is_so: impl Fn() -> bool) {
    let coming = async {
        while !is_so() {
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
    in_time(change_whose_page_left).await;
}

async fn change_whose_page_left() {
    let place = small();
    let ([first, second], locks) = (place.links(), place.locks());
    let taken = Taken::new(&locks[3]);
    let server = place.server(place.at("no-store.sqlite")).await;
    let page = tokio::spawn(sending(&server, "reconcileAll", "{}").send());
    taken.is_wanted().await;
    assert!(is_there(&first));
    page.abort();
    let left = async {
        loop {
            if let Some(event) = server.told.take().first() {
                return event["outcome"].clone();
            }
            sleep(Duration::from_millis(10)).await;
        }
    };
    assert_eq!(timeout(LONGEST, left).await.unwrap(), "interrupted");
    let (status, _, labels) = answer_of(server.post("/api/v1/campaign/labelOverrides", "{}")).await;
    assert_eq!(status, StatusCode::OK, "{labels}");
    taken.is_still_wanted().await;
    assert!(!is_there(&second));
    taken.give_back();
    comes_true(|| is_there(&second) && !locks.iter().any(|lock| is_there(lock))).await;
    let (_, _, seen) = answer_of(sending(&server, "snapshot", "{}")).await;
    assert_eq!(seen["summary"]["healthyProjectionCount"], 2, "{seen:#}");
    let (status, _, done) = answer_of(sending(&server, "reconcileAll", "{}")).await;
    assert_eq!((status, &done["actions"]), (StatusCode::OK, &json!([])));
}

/// Somebody saves other settings while a change waits for its turn.
#[tokio::test]
async fn a_change_that_had_to_wait_ends_by_the_settings_of_then() {
    let save = json!({ "baseSha256": sha256_hex(OLD), "content": "Other.\n", "skillName": "write-notes" });
    for (procedure, body, lock, config) in [
        (
            "toggleProjection",
            json!({ "enabled": false, "skillName": "write-notes" }),
            0,
            "/snapshot/config",
        ),
        ("saveManagedMarkdown", save, 1, "/snapshot/config"),
        ("createTargetDirectory", json!({ "targetId": "first" }), 2, "/config"),
    ] {
        in_time(async || {
            let place = small();
            let server = place.server(place.at("no-store.sqlite")).await;
            let (status, _, done) = answer_of(sending(&server, "reconcileAll", "{}")).await;
            assert_eq!(status, StatusCode::OK, "{done:#}");
            let taken = Taken::new(&place.locks()[lock]);
            let change = tokio::spawn(answer_of(sending(&server, procedure, body.to_string())));
            taken.is_wanted().await;
            let settings = place.settings(&[SECOND]);
            let saving = tokio::spawn(answer_of(sending(&server, "saveConfig", settings.to_string())));
            // The answer shows the library, so it may have to wait for the same lock. The settings are there before.
            comes_true(|| place.saved_settings() == settings).await;
            taken.give_back();
            let (status, _, saved) = saving.await.unwrap();
            assert_eq!((status, &saved["config"]), (StatusCode::OK, &settings), "{procedure}");
            let (status, _, answer) = change.await.unwrap();
            assert_eq!(status, StatusCode::OK, "{procedure}: {answer:#}");
            assert_eq!(answer.pointer(config), Some(&settings), "{procedure}");
            // The first directory is none of the library any more, so nothing in it goes.
            let links = place.links().map(|link| is_there(&link));
            assert_eq!(links, [true, procedure != "toggleProjection"], "{procedure}");
            assert_eq!(place.saved_settings(), settings, "{procedure}");
            assert!(!place.locks().iter().any(|lock| is_there(lock)), "{procedure}");
        })
        .await;
    }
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
        let ((of_one, _, one), (of_other, _, other)) = tokio::join!(one, other);
        assert_eq!([of_one, of_other], [StatusCode::OK; 2], "{one:#}\n{other:#}");
        let answers = [one, other];
        let lost = answers
            .each_ref()
            .map(|answer| *answer == json!({ "reason": "conflict" }));
        assert_eq!(lost.iter().filter(|lost| **lost).count(), 1, "{answers:#?}");
        let winner = usize::from(lost[0]);
        let document = json!({
            "content": texts[winner],
            "path": place.at(NOTES),
            "sha256": sha256_hex(&texts[winner]),
            "skillName": "write-notes",
        });
        assert_eq!(answers[winner]["document"], document);
        assert!(answers[winner].get("reason").is_none());
        assert_eq!(fs::read_to_string(place.at(NOTES)).unwrap(), texts[winner]);
        // Neither a lock nor anything else of the edits is left beside it.
        assert_eq!(fs::read_dir(place.at(NOTES).parent().unwrap()).unwrap().count(), 1);
        before.clone_from(&texts[winner]);
    }
}

#[test]
fn as_many_sessions_and_projects_are_read_as_by_the_typescript_application() {
    let golden = golden();
    let bounds = golden["bounds"].as_array().unwrap();
    assert_eq!(bounds.len(), 17);
    for bound in bounds {
        let change = bound["change"].as_str().unwrap();
        let store = Store::new(&golden, "sessions").change(change);
        let snapshot = StoreSnapshot::open(&store.path()).unwrap();
        let read = ServedRevision::read(&snapshot, None, 0, |revision| {
            local_projects(revision, &TextOrder::new()?)
        });
        let answer = match read {
            Ok(projects) => {
                let sessions: u64 = projects.iter().map(|project| project.sessions).sum();
                json!({ "projects": projects.len(), "sessions": sessions })
            }
            Err(error) => {
                // Each parser has words of its own for what is no JSON.
                let is_compared = !bound["answer"]["message"].is_null();
                let message = is_compared.then(|| error.source().unwrap().to_string());
                json!({ "message": message, "operation": error.operation(), "reason": error.reason().as_str() })
            }
        };
        assert_eq!(answer, bound["answer"], "{change}");
    }
}
