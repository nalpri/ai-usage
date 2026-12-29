//! Rebuild each synthetic store from the TypeScript writer's rows, then compare compact JSON including key order.
use std::path::Path;
use std::process::Command;

use ai_usage_domain::instant::Instant;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreSnapshot;
use ai_usage_store_writer::StoreWriter;
use ai_usage_work::{attention, context, issues::Here};
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Case {
    name: String,
    now: Instant,
    zone: Option<String>,
    sql: Vec<String>,
    answers: Vec<(Input, Value)>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Input {
    machine_id: Option<String>,
    limit: Option<usize>,
    since_days: Option<i64>,
    stale_after_ms: Option<i64>,
    scope: Option<context::Scope>,
}
impl Input {
    fn read(&self, path: &Path, now: Instant, zone: &TimeZone) -> Value {
        let here = Here {
            machine: self.machine_id.as_deref(),
            zone,
        };
        if let Some(scope) = &self.scope {
            return context::read(path, scope, here, now, self.since_days);
        }
        let mut query = attention::Query::new(here, now);
        if let Some(limit) = self.limit {
            query.limit = limit;
        }
        if let Some(days) = self.since_days {
            query.since_days = days;
        }
        if let Some(ms) = self.stale_after_ms {
            query.stale_after_ms = ms;
        }
        attention::read(path, query).unwrap_or_else(|e| json!({"reason":e.reason().as_str(),"operation":e.operation()}))
    }
}

fn fixture(case: &Case, path: &Path) -> Result<StoreWriter, Box<dyn std::error::Error>> {
    let clock = Clock::frozen(jiff::Timestamp::from_millisecond(case.now.ms())?);
    let mut writer = StoreWriter::open(path, &clock)?;
    writer.transaction("fixture", |db| {
        for sql in &case.sql {
            db.execute_batch(sql)?;
        }
        Ok(())
    })?;
    Ok(writer)
}

fn compare(input: &str) -> Result<(), Box<dyn std::error::Error>> {
    let cases: Vec<Case> = serde_json::from_str(input)?;
    assert!(!cases.is_empty());
    for case in cases {
        let home = tempfile::tempdir()?;
        let path = home.path().join("store/usage.sqlite");
        let writer = fixture(&case, &path)?;
        drop(writer);
        let zone = TimeZone::get(case.zone.as_deref().unwrap_or("UTC"))?;
        for (index, (query, expected)) in case.answers.into_iter().enumerate() {
            let actual = query.read(&path, case.now, &zone).to_string();
            let expected = expected.to_string();
            if actual != expected {
                let first = actual
                    .bytes()
                    .zip(expected.bytes())
                    .position(|(a, b)| a != b)
                    .unwrap_or(actual.len().min(expected.len()));
                let around = |s: &str| {
                    String::from_utf8_lossy(&s.as_bytes()[first.saturating_sub(80)..(first + 240).min(s.len())])
                        .into_owned()
                };
                return Err(format!(
                    "{} query {index} byte {first}: got {:?}, expected {:?}",
                    case.name,
                    around(&actual),
                    around(&expected)
                )
                .into());
            }
        }
    }
    Ok(())
}

#[test]
fn same_stores_same_bytes() {
    compare(include_str!("golden/attention.json")).unwrap();
}

#[test]
#[ignore = "runs the TypeScript writers and readers with a seed"]
fn other_stores() {
    let home = tempfile::tempdir().unwrap();
    let seed = std::env::var("SEED").unwrap_or_else(|_| "3529".into());
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-attention.js"))
        .args([&seed, "40"])
        .env("HOME", home.path())
        .output()
        .unwrap();
    assert!(
        made.status.success(),
        "{seed}: {}",
        String::from_utf8_lossy(&made.stderr)
    );
    compare(std::str::from_utf8(&made.stdout).unwrap()).unwrap();
}

#[test]
fn an_open_snapshot_keeps_its_campaigns_and_declarations_after_a_write() {
    let fixtures: Vec<Case> = serde_json::from_str(include_str!("golden/attention.json")).unwrap();
    let case = fixtures.into_iter().find(|c| c.name == "linked").unwrap();
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("store/usage.sqlite");
    let mut writer = fixture(&case, &path).unwrap();
    let zone = TimeZone::UTC;
    let snapshot = StoreSnapshot::open(&path).unwrap();
    let query = attention::Query::new(
        Here {
            machine: None,
            zone: &zone,
        },
        case.now,
    );
    let before = attention::query(&snapshot, query).unwrap();
    assert!(before["totalRoots"].as_u64().unwrap() > 0);
    writer
        .transaction("remove synthetic sessions", |db| {
            db.execute_batch("DELETE FROM served_report_current; DELETE FROM claude_desktop_sessions;")?;
            Ok(())
        })
        .unwrap();
    assert_eq!(attention::query(&snapshot, query).unwrap(), before);
    assert_eq!(
        attention::query(&StoreSnapshot::open(&path).unwrap(), query).unwrap()["totalRoots"],
        0
    );
}

#[test]
fn project_labels_do_not_depend_on_the_branch_index() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("store/usage.sqlite");
    let clock = Clock::frozen(jiff::Timestamp::UNIX_EPOCH);
    let mut writer = StoreWriter::open(&path, &clock).unwrap();
    writer
        .transaction("older fixture", |db| {
            db.execute_batch("DROP TABLE work_session_branch_builds")?;
            Ok(())
        })
        .unwrap();
    let here = Here {
        machine: None,
        zone: &TimeZone::UTC,
    };
    let project = context::Scope::ProjectLabel {
        project_label: "repo".into(),
    };
    let checkout = context::Scope::Checkout {
        checkout_path: "/repo".into(),
        branch: None,
    };
    let now = clock.now().into();
    assert_eq!(context::read(&path, &project, here, now, None)["kind"], "success");
    assert_eq!(
        context::read(&path, &checkout, here, now, None)["failure"]["code"],
        "store-not-upgraded"
    );
}

#[test]
fn invalid_bounds_precede_the_attempt_to_open_the_store() {
    let home = tempfile::tempdir().unwrap();
    let zone = TimeZone::UTC;
    let here = Here {
        machine: None,
        zone: &zone,
    };
    let mut query = attention::Query::new(here, Instant::from_ms(0).unwrap());
    query.limit = 201;
    let error = attention::read(&home.path().join("missing.sqlite"), query).unwrap_err();
    assert_eq!(error.reason().as_str(), "invalid-input");
    assert_eq!(error.operation(), "queryWorkAttention");
}

#[test]
fn cancellation_precedes_the_attempt_to_open_the_store() {
    let home = tempfile::tempdir().unwrap();
    let here = Here {
        machine: None,
        zone: &TimeZone::UTC,
    };
    let scope = context::Scope::ProjectLabel {
        project_label: "repo".into(),
    };
    let now = Instant::from_ms(0).unwrap();
    let result = context::read_until(&home.path().join("missing.sqlite"), &scope, here, now, None, || true);
    assert_eq!(result["failure"]["code"], "cancelled");
}
