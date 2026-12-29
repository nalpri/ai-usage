//! The reviews, where one may run, and the delegations. `tests/golden/work-routing.js` says how the TypeScript
//! application answered.

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_domain::json_output::canonical;
use ai_usage_platform::clock::Clock;
use axum::http::StatusCode;
use jiff::tz::TimeZone;
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::campaign::write_private;
use super::work_threads::assert_answer;
use super::{Parts, Server, Store, answer_of, code_of, places};
use crate::idle::IDLE;

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/work-routing.json")).unwrap()
}

fn named<'a>(items: &'a Value, name: &Value) -> Option<&'a Value> {
    items.as_array().unwrap().iter().find(|item| item["name"] == *name)
}

/// A home with the settings that the golden answers call so, and other ones beside the program.
fn home_of(golden: &Value, name: &Value) -> (TempDir, ConfigFiles) {
    let directory = TempDir::new().unwrap();
    let files = ConfigFiles::new(directory.path(), &directory.path().join("installation"));
    let home = named(&golden["homes"], name).unwrap();
    for (file, text) in [
        (files.home_config(), &home["config"]),
        (files.machine_file(), &home["machine"]),
        (files.installation_config(), &golden["installation"]),
    ] {
        if let Some(text) = text.as_str() {
            write_private(&file, text);
        }
    }
    (directory, files)
}

fn sound_store(golden: &Value) -> Store {
    Store::new(golden, "reviews")
}

fn parts_of(golden: &Value, database: PathBuf, configuration: ConfigFiles) -> Parts {
    Parts {
        places: places(database),
        configuration,
        clock: Clock::frozen(golden["now"].as_str().unwrap().parse().unwrap()),
        // The golden answers are made in this zone, which is not the one of the machine that runs the tests.
        zone: TimeZone::get("America/New_York").unwrap(),
        ..Parts::default()
    }
}

/// A server of the store and of the home that some of the golden answers are about.
struct Asked {
    server: Server,
    home: TempDir,
    /// Keeps every reader out of the store.
    _holder: Option<Connection>,
}

impl Asked {
    async fn new(golden: &Value, damage: &Value, home: &Value) -> Self {
        let (home, files) = home_of(golden, home);
        let mut holder = None;
        let store = match damage.as_str() {
            None => Some(sound_store(golden)),
            Some("no store") => None,
            Some("no database") => {
                let store = sound_store(golden);
                fs::write(store.path(), "This is no database. ".repeat(100)).unwrap();
                Some(store)
            }
            Some("a store that somebody holds") => {
                let store = sound_store(golden);
                let connection = Connection::open(store.path()).unwrap();
                connection
                    .execute_batch("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE held (one)")
                    .unwrap();
                holder = Some(connection);
                Some(store)
            }
            Some(_) => {
                let damage = named(&golden["damages"], damage).unwrap();
                let statements = damage["statements"].as_str().unwrap();
                Some(sound_store(golden).change(&format!("PRAGMA foreign_keys = OFF; {statements}")))
            }
        };
        let database = store
            .as_ref()
            .map_or_else(|| home.path().join("none.sqlite"), Store::path);
        let server = parts_of(golden, database, files).serve().await;
        Self {
            server: match store {
                Some(store) => server.keeping(store),
                None => server,
            },
            home,
            _holder: holder,
        }
    }

    async fn check(&self, exchange: &Value, secret: &str, context: &str) {
        let path = format!("/api/v1{}", exchange["procedure"].as_str().unwrap());
        let question = exchange["question"].as_str().unwrap();
        let context = format!("{context}: {path} {question}");
        let (status, _, body) = answer_of(self.server.post(&path, question)).await;
        let told = canonical(&body).replace(self.home.path().to_str().unwrap(), "<home>");
        self.server.told.assert(&path, exchange, &context);
        assert_eq!(status.as_u16(), exchange["status"], "{context}: {told}");
        assert!(!told.contains(secret), "{context}: {told}");
        assert_answer(&told, exchange, &context);
    }
}

#[tokio::test]
async fn reviews_and_delegations_are_told_as_the_typescript_application_tells_them() {
    let golden = golden();
    let secret = golden["secret"].as_str().unwrap();
    let mut asked: Option<(Value, Asked)> = None;
    for exchange in golden["exchanges"].as_array().unwrap() {
        let about = json!([exchange["damage"], exchange["home"]]);
        if asked.as_ref().is_none_or(|(served, _)| *served != about) {
            let of = Asked::new(&golden, &exchange["damage"], &exchange["home"]).await;
            asked = Some((about.clone(), of));
        }
        asked
            .as_ref()
            .unwrap()
            .1
            .check(exchange, secret, &about.to_string())
            .await;
    }
}

#[tokio::test]
async fn a_demo_tells_nothing_of_the_work() {
    let golden = golden();
    let server = Server::of_demo().await;
    for asked in golden["demo"].as_array().unwrap() {
        let path = format!("/api/v1{}", asked["procedure"].as_str().unwrap());
        let (status, _, body) = answer_of(server.post(&path, asked["question"].as_str().unwrap())).await;
        assert_eq!(
            (json!(status.as_u16()), &body),
            (asked["status"].clone(), &asked["text"]),
            "{path}"
        );
    }
}

/// Adds so much that no read is over before it looks at whether it may go on.
const MANY_ROWS: &str = "
    CREATE TEMP TABLE numbers AS
      WITH RECURSIVE counted(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counted WHERE n < 40) SELECT n FROM counted;
    CREATE TEMP TABLE reviews AS SELECT review_attempts.* FROM review_attempts, numbers WHERE state = 'refused';
    UPDATE reviews SET attempt_id = rowid, idempotency_key = rowid;
    INSERT INTO review_attempts SELECT * FROM reviews;
    CREATE TEMP TABLE jobs AS SELECT delegation_jobs.* FROM delegation_jobs, numbers WHERE state = 'refused';
    UPDATE jobs SET job_id = rowid, idempotency_key = rowid;
    INSERT INTO delegation_jobs SELECT * FROM jobs;
    INSERT INTO executor_observations (machine_id, harness, observed_at, outcome, auth_state, auth_evidence)
      SELECT 'desk', 'codex', '2026-07-01T10:00:00.000Z', 'observed', 'logged-in', 'it says so'
      FROM numbers, numbers AS more, numbers AS most;";

#[tokio::test]
async fn no_read_goes_on_past_its_time() {
    let golden = golden();
    let (_home, files) = home_of(&golden, &json!("sound"));
    for (longest_read, told) in [
        (IDLE, StatusCode::OK),
        (Duration::ZERO, StatusCode::INTERNAL_SERVER_ERROR),
    ] {
        let store = sound_store(&golden).change(MANY_ROWS);
        let parts = Parts {
            longest_read,
            ..parts_of(&golden, store.path(), files.clone())
        };
        let server = parts.serve().await.keeping(store);
        for path in [
            "/api/v1/workAttempts/list",
            "/api/v1/workRouting/context",
            "/api/v1/delegation/settings",
            "/api/v1/delegation/jobs",
        ] {
            let (status, _, body) = answer_of(server.post(path, "{}")).await;
            assert_eq!(status, told, "{path}: {body}");
            if status != StatusCode::OK {
                assert_eq!(code_of(&body), "Unavailable", "{path}");
            }
        }
    }
}

/// The engine writes the settings while the server runs.
#[tokio::test]
async fn each_answer_is_about_the_settings_of_its_moment() {
    let golden = golden();
    let (_home, files) = home_of(&golden, &json!("without a file"));
    let server = Server::of_configuration(files.clone()).await;
    let targets = async || {
        let (_, _, context) = answer_of(server.post("/api/v1/workRouting/context", "{}")).await;
        let (_, _, settings) = answer_of(server.post("/api/v1/delegation/settings", "{}")).await;
        assert_eq!(context["reviewTargets"], settings["reviewTargets"]["targets"]);
        context["reviewTargets"].clone()
    };
    assert_eq!(targets().await, json!([]));
    let target = json!({ "checkoutPath": "/fixture/shop", "label": null });
    let settings = json!({ "routing": { "executors": [], "reviewTargets": [target] } });
    write_private(&files.home_config(), &settings.to_string());
    assert_eq!(targets().await, json!([target]));
}
