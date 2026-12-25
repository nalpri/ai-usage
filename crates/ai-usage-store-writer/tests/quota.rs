//! Quota readings: the same calls as `golden/make.js` made to the TypeScript store, with the same answers and rows.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

use std::collections::BTreeMap;
use std::path::PathBuf;

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use ai_usage_platform::clock::Clock;
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot};
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::quota::{
    QuotaBatch, QuotaCursorUpdate, QuotaItem, QuotaSourceKey, clear_cursors, import_answer, import_batch, read_cursors,
    record_attempt, retain_observations,
};
use jiff::Timestamp;
use rusqlite::types::ValueRef;
use serde_json::{Value, json};
use tempfile::TempDir;

/// The tables of a quota, each with what orders its rows.
const TABLES: [(&str, &str); 7] = [
    (
        "provider_quota_latest_heads",
        "provider_key, machine_id, account_scope_key",
    ),
    ("provider_quota_observations", "id"),
    (
        "provider_quota_source_events",
        "provider_key, machine_id, source_key, source_event_key",
    ),
    (
        "provider_quota_source_state",
        "provider_key, machine_id, source_key, cursor_key",
    ),
    (
        "provider_quota_streams",
        "provider_key, machine_id, account_scope_key, source_key",
    ),
    ("provider_quota_windows", "observation_id, provider_window_id"),
    ("usage_store_metadata", "key"),
];

fn new_store(directory: &TempDir) -> (StoreWriter, PathBuf) {
    let path = directory.path().join("usage-store.sqlite");
    (
        StoreWriter::open(&path, &Clock::from_environment().unwrap()).unwrap(),
        path,
    )
}

fn text_of(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

fn instant_of(value: &Value) -> Timestamp {
    value.as_str().unwrap().parse().unwrap()
}

fn source_of(value: &Value) -> QuotaSourceKey {
    QuotaSourceKey {
        provider_key: text_of(&value["providerKey"]),
        machine_id: text_of(&value["machineId"]),
        source_key: text_of(&value["sourceKey"]),
    }
}

fn batch_of(input: &Value) -> QuotaBatch {
    QuotaBatch {
        items: input["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| QuotaItem {
                observation: item["observation"].clone().into(),
                source_event_key: item["sourceEventKey"].as_str().map(str::to_owned),
            })
            .collect(),
        cursors: input["checkpointUpdates"]
            .as_array()
            .unwrap()
            .iter()
            .map(|update| QuotaCursorUpdate {
                source: source_of(update),
                cursor_key: text_of(&update["cursorKey"]),
                cursor: update["cursor"].clone(),
            })
            .collect(),
        imported_at: instant_of(&input["importedAt"]),
    }
}

/// Makes the call of a step, and gives its answer as the TypeScript store does.
fn perform(writer: &mut StoreWriter, operation: &str, input: &Value) -> Result<Value, StoreError> {
    match operation {
        "import" => import_batch(writer, &batch_of(input)).map(|result| {
            json!({ "coalesced": result.coalesced, "inserted": result.inserted, "unchanged": result.unchanged })
        }),
        "attempt" => record_attempt(
            writer,
            &source_of(input),
            input["cursorKey"].as_str().unwrap(),
            input["succeeded"].as_bool().unwrap(),
            instant_of(&input["attemptedAt"]),
        )
        .map(|()| Value::Null),
        "change" => writer
            .transaction("change", |transaction| Ok(transaction.execute(input["sql"].as_str().unwrap(), [])?))
            .map(|_| Value::Null),
        "clear" => {
            let keys: Vec<String> = input["cursorKeys"].as_array().unwrap().iter().map(text_of).collect();
            clear_cursors(writer, &source_of(input), &keys, instant_of(&input["clearedAt"])).map(|()| Value::Null)
        }
        "retain" => {
            retain_observations(writer, instant_of(&input["now"])).map(|deleted| json!({ "deleted": deleted }))
        }
        unknown => panic!("unknown operation {unknown}"),
    }
}

/// The rows of a table as JSON, whole numbers without a fraction as JavaScript writes them.
fn rows_of(store: &StoreSnapshot, table: &str, order: &str) -> String {
    let rows = store
        .read("rows", |connection| {
            let mut statement = connection.prepare(&format!("SELECT * FROM {table} ORDER BY {order}"))?;
            let columns = statement.column_count();
            let rows: Vec<Value> = statement
                .query_map([], |row| {
                    (0..columns)
                        .map(|column| {
                            Ok(match row.get_ref(column)? {
                                ValueRef::Null => Value::Null,
                                ValueRef::Integer(integer) => integer.into(),
                                ValueRef::Real(real) => real.into(),
                                text @ (ValueRef::Text(_) | ValueRef::Blob(_)) => text.as_str()?.into(),
                            })
                        })
                        .collect::<Result<Vec<Value>, rusqlite::Error>>()
                        .map(Value::Array)
                })?
                .collect::<Result<_, _>>()?;
            Ok(Value::Array(rows))
        })
        .unwrap();
    stringify(&rows)
}

#[test]
fn readings_become_the_rows_the_typescript_store_makes() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let steps: Value = serde_json::from_str(include_str!("golden/quota-steps.json")).unwrap();
    let mut expected: BTreeMap<&str, String> = BTreeMap::new();
    for (index, step) in steps.as_array().unwrap().iter().enumerate() {
        let operation = step["operation"].as_str().unwrap();
        // A step has a result or a failure. Asking for the one it has not gives nothing, and not a null.
        let (result, failure) = match perform(&mut writer, operation, &step["input"]) {
            Ok(result) => (Some(stringify(&result)), None),
            Err(error) => {
                let failure = format!("UsageStoreError: {error}").replace(path.to_str().unwrap(), "<store>");
                (None, Some(Value::from(failure)))
            }
        };
        assert_eq!(result, step.get("result").map(stringify), "step {index}");
        assert_eq!(failure.as_ref(), step.get("failure"), "step {index}");
        for (table, rows) in step["tables"].as_object().unwrap() {
            expected.insert(table, stringify(rows));
        }
        let store = StoreSnapshot::open(&path).unwrap();
        for (table, order) in TABLES {
            assert_eq!(
                rows_of(&store, table, order),
                expected[table],
                "{table} after step {index}"
            );
        }
    }
}

fn reading(index: usize) -> Value {
    json!({
        "accountScope": format!("account-{index}"), "machineId": "machine-one", "machineLabel": null,
        "observedAt": "2026-07-15T10:00:00.000Z", "plan": null, "providerGeneratedAt": null, "providerKey": "codex",
        "providerLabel": "Codex", "state": "ok", "windows": [],
        "source": { "confidence": "authoritative", "key": "codex-app-server", "mode": "poll" },
    })
}

fn batch(observations: impl IntoIterator<Item = Value>) -> QuotaBatch {
    QuotaBatch {
        items: observations
            .into_iter()
            .map(|observation| QuotaItem {
                observation: observation.into(),
                source_event_key: None,
            })
            .collect(),
        cursors: Vec::new(),
        imported_at: Timestamp::UNIX_EPOCH,
    }
}

fn observations_in(path: &std::path::Path) -> i64 {
    StoreSnapshot::open(path)
        .unwrap()
        .read("count", |connection| {
            Ok(connection.query_row("SELECT COUNT(*) FROM provider_quota_observations", [], |row| row.get(0))?)
        })
        .unwrap()
}

/// The readers take such an observation for one without windows. A source that hands it over has lost them.
#[test]
fn an_answer_is_stored_with_its_success_or_not_at_all() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let source = QuotaSourceKey {
        provider_key: "codex".to_owned(),
        machine_id: "machine".to_owned(),
        source_key: "app-server".to_owned(),
    };
    let successes = |path: &std::path::Path| {
        let store = StoreSnapshot::open(path).unwrap();
        rows_of(&store, "provider_quota_source_state", "cursor_key")
    };
    let refuse = "CREATE TRIGGER refuse BEFORE INSERT ON provider_quota_source_state
                  BEGIN SELECT RAISE(ABORT, 'refused'); END";
    let change = |writer: &mut StoreWriter, sql: &'static str| {
        writer
            .transaction("change", |transaction| Ok(transaction.execute_batch(sql)?))
            .unwrap();
    };

    change(&mut writer, refuse);
    assert!(import_answer(&mut writer, &batch([reading(1)]), &source, "refresh").is_err());
    assert_eq!((observations_in(&path), successes(&path).as_str()), (0, "[]"));

    change(&mut writer, "DROP TRIGGER refuse");
    let answer = batch([reading(1)]);
    assert_eq!(
        import_answer(&mut writer, &answer, &source, "refresh")
            .unwrap()
            .inserted,
        1
    );
    assert_eq!(observations_in(&path), 1);
    let together = successes(&path);

    // The rows are those of two calls.
    let apart = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&apart);
    import_batch(&mut writer, &answer).unwrap();
    record_attempt(&mut writer, &source, "refresh", true, answer.imported_at).unwrap();
    assert_eq!(together, successes(&path));
}

#[test]
fn an_observation_without_a_list_of_windows_is_refused_before_anything_is_stored() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let mut absent = reading(1);
    absent.as_object_mut().unwrap().remove("windows");
    let mut null = reading(2);
    null["windows"] = Value::Null;
    for refused in [absent, null, json!({}), Value::Null, json!([]), json!("windows")] {
        let error = import_batch(&mut writer, &batch([reading(0), refused.clone()])).unwrap_err();
        assert_eq!(error.reason(), StoreErrorReason::InvalidInput, "{refused}");
    }
    assert_eq!(observations_in(&path), 0);
}

#[test]
fn a_batch_past_its_budget_is_refused_before_it_is_read() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let mut wide = reading(0);
    wide["windows"] = vec![Value::Null; 257].into();
    let cursors = (0..1001)
        .map(|index| QuotaCursorUpdate {
            source: QuotaSourceKey {
                provider_key: "codex".to_owned(),
                machine_id: "machine-one".to_owned(),
                source_key: "codex-rollout".to_owned(),
            },
            cursor_key: index.to_string(),
            cursor: Value::Null,
        })
        .collect();
    for refused in [
        batch((0..10_001).map(reading)),
        batch([wide]),
        QuotaBatch { cursors, ..batch([]) },
    ] {
        let error = import_batch(&mut writer, &refused).unwrap_err();
        assert_eq!(error.reason(), StoreErrorReason::InvalidInput);
    }
    assert_eq!(observations_in(&path), 0);
}

/// A reading that was cut in another way is another one, though the store writes the same sign for both.
#[test]
fn a_cut_text_counts_as_it_was_and_is_stored_with_the_replacement_character() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let cut = |plan: &str| {
        let text = stringify(&reading(1)).replace(r#""plan":null"#, &format!(r#""plan":"{plan}""#));
        QuotaItem {
            observation: ExactJson::read(&text).unwrap(),
            source_event_key: None,
        }
    };
    let items = [r"cut \ud83d", r"cut \ud83e", r"cut \ufffd", r"cut \ud83e"]
        .map(cut)
        .into();
    let result = import_batch(&mut writer, &QuotaBatch { items, ..batch([]) }).unwrap();
    assert_eq!((result.inserted, result.coalesced), (4, 0));
    let plans = "SELECT group_concat(DISTINCT plan) || count(DISTINCT content_hash) FROM provider_quota_observations";
    let stored: String = StoreSnapshot::open(&path)
        .unwrap()
        .read("plans", |connection| {
            Ok(connection.query_row(plans, [], |row| row.get(0))?)
        })
        .unwrap();
    assert_eq!(stored, "cut \u{fffd}3");
}

#[test]
fn a_cursor_that_cannot_be_read_is_forgotten_and_told_once() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    let source = |provider_key: &str, machine_id: &str, source_key: &str| QuotaSourceKey {
        provider_key: provider_key.to_owned(),
        machine_id: machine_id.to_owned(),
        source_key: source_key.to_owned(),
    };
    let then = "2026-07-15T10:00:00Z".parse().unwrap();
    let set = |writer: &mut StoreWriter, source: &QuotaSourceKey, key: &str, cursor: &str| {
        record_attempt(writer, source, key, true, then).unwrap();
        let sql = format!(
            "UPDATE provider_quota_source_state SET cursor_json = {cursor}
             WHERE provider_key = ? AND machine_id = ? AND source_key = ? AND cursor_key = ?"
        );
        writer
            .transaction("change", |transaction| {
                let row = [&source.provider_key, &source.machine_id, &source.source_key, key];
                Ok(transaction.execute(&sql, row)?)
            })
            .unwrap();
    };
    // The places of others come first.
    for other in [
        source("claude", "machine-one", "codex-rollout"),
        source("codex", "machine-a", "codex-rollout"),
        source("codex", "machine-one", "another"),
    ] {
        set(&mut writer, &other, "a place", r#"'{"offset":7}'"#);
        set(&mut writer, &other, "no JSON", "'{'");
    }
    let rollouts = source("codex", "machine-one", "codex-rollout");
    for (key, cursor) in [
        ("a place", r#"'{"offset":5}'"#),
        ("nothing", "NULL"),
        ("a null", "'null'"),
        ("no JSON", "'{'"),
        ("bytes", "CAST('{}' AS BLOB)"),
        ("not asked for", "'{'"),
    ] {
        set(&mut writer, &rollouts, key, cursor);
    }

    let keys = ["a place", "nothing", "a null", "no JSON", "bytes", "unknown"].map(str::to_owned);
    let now = "2026-07-15T11:00:00Z".parse().unwrap();
    for has_forgotten in [true, false] {
        let cursors = read_cursors(&mut writer, &rollouts, &keys, now).unwrap();
        assert_eq!(cursors.has_forgotten, has_forgotten);
        let mut known: Vec<(String, Value)> = cursors.known.into_iter().collect();
        known.sort_by(|left, right| left.0.cmp(&right.0));
        let expected = [("a null", Value::Null), ("a place", json!({ "offset": 5 }))];
        assert_eq!(known, expected.map(|(key, cursor)| (key.to_owned(), cursor)));
    }
    let store = StoreSnapshot::open(&path).unwrap();
    let query = "SELECT group_concat(place, ', ') FROM (
                   SELECT concat_ws(' ', provider_key, machine_id, source_key, cursor_key) AS place
                   FROM provider_quota_source_state
                   WHERE updated_at = '2026-07-15T11:00:00.000Z' AND cursor_json IS NULL
                     AND last_success_at = '2026-07-15T10:00:00.000Z' ORDER BY place)";
    let cleared: String = store
        .read("cleared", |connection| {
            Ok(connection.query_row(query, [], |row| row.get(0))?)
        })
        .unwrap();
    let own = "codex machine-one codex-rollout";
    assert_eq!(cleared, format!("{own} bytes, {own} no JSON"));
}

#[test]
fn a_store_never_holds_more_streams_than_can_be_read() {
    let directory = TempDir::new().unwrap();
    let (mut writer, path) = new_store(&directory);
    import_batch(&mut writer, &batch((0..10_000).map(reading))).unwrap();
    let error = import_batch(&mut writer, &batch([reading(10_000)])).unwrap_err();
    assert_eq!(
        error.to_string(),
        format!(
            "importProviderQuotaBatch {}: Provider quota import exceeds its 10000-stream read budget",
            path.display()
        )
    );
    assert_eq!(observations_in(&path), 10_000);
}
