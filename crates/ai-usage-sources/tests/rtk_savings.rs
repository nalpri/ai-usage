//! Which Sessions the commands of RTK are given to, held to what the TypeScript application says of the same ones.
//! `tests/golden/make-rtk-savings.js` writes the expected values.

#![allow(clippy::unwrap_used, reason = "a test that stops says where")]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::usage_row::RtkSavings;
use ai_usage_sources::rtk_savings::{Window, collect};
use rusqlite::Connection;
use serde::Deserialize;
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    sessions: Vec<Session>,
    script: String,
    is_database: bool,
    savings: Vec<(usize, RtkSavings)>,
    warnings: Vec<String>,
}

#[derive(Deserialize)]
struct Session {
    directory: Option<String>,
    start: Option<Instant>,
    end: Option<Instant>,
}

impl History {
    fn windows(&self) -> Vec<Option<Window>> {
        let window = |session: &Session| Window::of(session.directory.as_deref()?, session.start, session.end);
        self.sessions.iter().map(window).collect()
    }

    fn write(&self, path: &Path) {
        if self.is_database {
            let database = Connection::open(path).unwrap();
            let script = format!("PRAGMA synchronous = OFF; BEGIN; {} COMMIT;", self.script);
            database.execute_batch(&script).unwrap();
        } else {
            fs::write(path, &self.script).unwrap();
        }
    }

    /// What differs, when something does.
    fn difference(&self) -> Option<String> {
        let place = TempDir::new().unwrap();
        let database = place.path().join("history.db");
        self.write(&database);
        let found = collect(&[database], &self.windows(), &CancellationToken::new());
        let savings: Vec<_> = found.savings.into_iter().collect();
        let warnings: Vec<_> = found.warning.iter().map(|warning| warning.operation).collect();
        if savings != self.savings {
            return Some(format!("{savings:?}, not {:?}", self.savings));
        }
        (warnings != self.warnings).then(|| format!("{warnings:?}, not {:?}", self.warnings))
    }
}

fn differences(golden: &str) -> Vec<String> {
    let histories: Vec<History> = serde_json::from_str(golden).unwrap();
    assert!(histories.iter().any(|history| !history.savings.is_empty()));
    let differences = histories.iter().enumerate();
    let differences =
        differences.filter_map(|(index, history)| Some(format!("history {index}: {}", history.difference()?)));
    differences.collect()
}

#[test]
fn commands_are_given_to_the_sessions_that_ran_them() {
    let differences = differences(include_str!("golden/rtk-savings.json"));
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn other_commands_are_given_as_the_typescript_application_does() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let directory = TempDir::new().unwrap();
    let written = directory.path().join("savings.json");
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-rtk-savings.js"))
        .args([&seed, "500"])
        .arg(&written)
        .env("HOME", directory.path())
        .status()
        .unwrap();
    assert!(made.success());
    let differences = differences(&fs::read_to_string(&written).unwrap());
    let first: Vec<_> = differences.iter().take(5).map(String::as_str).collect();
    let (count, first) = (differences.len(), first.join("\n"));
    assert!(count == 0, "SEED={seed}: {count} histories differ, first\n{first}");
}

/// The first database that is there is read, a link is not followed, and nobody needs one that no Session waits for.
#[test]
fn a_history_is_read_where_it_is() {
    let place = TempDir::new().unwrap();
    let path = |name: &str| place.path().join(name);
    let wanted = Connection::open(path("wanted.db")).unwrap();
    let script = "CREATE TABLE commands (timestamp, project_path, input_tokens, output_tokens, saved_tokens);
         INSERT INTO commands VALUES ('2026-06-01T09:00:00Z', '/work', 5, 2, 3);";
    wanted.execute_batch(script).unwrap();
    std::os::unix::fs::symlink(path("wanted.db"), path("link.db")).unwrap();
    let windows = [Window::of("/work", Instant::parse("2026-06-01T09:00:00.000Z"), None)];
    let collect = |names: &[&str], windows: &[Option<Window>], cancellation: &CancellationToken| {
        let paths: Vec<PathBuf> = names.iter().copied().map(path).collect();
        let found = collect(&paths, windows, cancellation);
        (found.savings.len(), found.warning.map(|warning| warning.operation))
    };
    let running = CancellationToken::new();
    assert_eq!(collect(&["missing.db", "wanted.db"], &windows, &running), (1, None));
    assert_eq!(collect(&["missing.db"], &windows, &running), (0, None));
    assert_eq!(collect(&["link.db"], &windows, &running), (0, Some("sqlite.identity")));
    assert_eq!(collect(&["link.db"], &[None], &running), (0, None));
    let stopped = CancellationToken::new();
    stopped.cancel();
    assert_eq!(collect(&["wanted.db"], &windows, &stopped).0, 0);
}
