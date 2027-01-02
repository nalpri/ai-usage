//! Compare complete local answers. Diagnostics name the field and the synthetic home, never a body.
#![allow(clippy::unwrap_used, reason = "a test that stops says where")]
use ai_usage_platform::clock::Clock;
use ai_usage_sources::codex_sessions::session_analysis::{Error, Harness, read};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command, sync::mpsc, thread, time::Duration};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

fn analyse(home: &Path, harness: Harness, id: &str) -> Result<Option<Value>, Error> {
    read(
        home,
        harness,
        id,
        &Clock::frozen(jiff::Timestamp::UNIX_EPOCH),
        &CancellationToken::new(),
    )
}

fn difference(a: &Value, b: &Value) -> Option<String> {
    match (a, b) {
        (Value::Object(a), Value::Object(b)) if a.len() == b.len() => a.iter().find_map(|(key, v)| {
            let path = match b.get(key) {
                None => String::new(),
                Some(other) => difference(v, other)?,
            };
            Some(format!(".{key}{path}"))
        }),
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => a
            .iter()
            .zip(b)
            .enumerate()
            .find_map(|(i, (a, b))| Some(format!("[{i}]{}", difference(a, b)?))),
        (Value::Number(a), Value::Number(b)) => (a.as_f64() != b.as_f64()).then(String::new),
        _ => (a != b).then(String::new),
    }
}

#[derive(serde::Deserialize)]
struct Home {
    tool: String,
    expected: Vec<(String, Value)>,
    locked: Vec<String>,
}

#[test]
#[ignore = "runs the TypeScript application, whose packages may not be installed"]
fn same_homes_as_typescript() {
    let seed = std::env::var("SEED").unwrap_or_else(|_| "1".to_owned());
    let count = std::env::var("HOMES").unwrap_or_else(|_| "30".to_owned());
    let tmp = TempDir::new().unwrap();
    let made = Command::new("bun")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-session-analysis.js"))
        .args([&seed, &count])
        .arg(tmp.path())
        .env("HOME", tmp.path())
        .output()
        .unwrap();
    assert!(made.status.success(), "SEED={seed}");
    let cases: Vec<Home> = serde_json::from_slice(&fs::read(tmp.path().join("analysis.json")).unwrap()).unwrap();
    let mut failures = vec![];
    let mut successes = [0; 3];
    for (i, Home { tool, expected, locked }) in cases.iter().enumerate() {
        let home = tmp.path().join(i.to_string());
        let mut locks = Vec::new();
        for path in locked {
            let db = rusqlite::Connection::open(home.join(path)).unwrap();
            db.execute_batch("BEGIN EXCLUSIVE").unwrap();
            locks.push(db);
        }
        let (harness, place) = match tool.as_str() {
            "codex" => (Harness::Codex, 0),
            "claude" => (Harness::Claude, 1),
            _ => (Harness::OpenCode, 2),
        };
        for (n, (id, value)) in expected.iter().enumerate() {
            let actual = match analyse(&home, harness, id) {
                Ok(Some(v)) => v,
                Ok(None) => Value::Null,
                Err(Error::Unreadable) => json!("unreadable"),
                Err(error) => panic!("SEED={seed}, {tool} {i}/{n} {error}"),
            };
            if let Some(path) = difference(&actual, value) {
                failures.push(format!(
                    "{tool} {i}/{n} {path} (object: {} vs {})",
                    actual.is_object(),
                    value.is_object()
                ));
            } else if value.is_object() {
                successes[place] += 1;
            }
        }
    }
    println!("SEED={seed}, matched {successes:?}");
    let count = failures.len();
    let first = failures.into_iter().take(15).collect::<Vec<_>>().join("\n");
    assert!(
        count == 0 && successes.iter().all(|n| *n > 0),
        "SEED={seed}, matched {successes:?}, {count} differences\n{first}"
    );
}

fn put(home: &Path, path: &str, data: impl AsRef<[u8]>) {
    let path = home.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, data).unwrap();
}

#[test]
fn missing_unsafe_and_cancelled_reads_are_distinct() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path();
    for tool in [Harness::Codex, Harness::Claude, Harness::OpenCode] {
        assert!(analyse(home, tool, "gone").unwrap().is_none());
        let token = CancellationToken::new();
        token.cancel();
        assert_eq!(
            read(home, tool, "gone", &Clock::frozen(jiff::Timestamp::UNIX_EPOCH), &token)
                .err()
                .unwrap(),
            Error::Cancelled
        );
    }
    put(home, ".claude/projects/a/session.jsonl", b"private request\xff");
    let failure = analyse(home, Harness::Claude, "session").err().unwrap();
    assert_eq!(failure, Error::Unreadable);
    assert!(!failure.to_string().contains("private"));
    let link = home.join(".claude/projects/a/link.jsonl");
    std::os::unix::fs::symlink("session.jsonl", link).unwrap();
    assert_eq!(analyse(home, Harness::Claude, "link").err().unwrap(), Error::Unreadable);
    assert!(analyse(home, Harness::Claude, "a/session").unwrap().is_none());
}

#[test]
fn codex_keeps_the_best_copy_and_one_request_per_duplicate_window() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path();
    let meta = r#"{"timestamp":"2026-01-01T00:00:00Z","type":"session_meta","payload":{"id":"a"}}"#;
    let rollout=[meta,r#"
{"timestamp":"2026-01-01T00:00:01Z","payload":{"type":"task_started","turn_id":"t"}}
{"timestamp":"2026-01-01T00:00:02Z","type":"turn_context","payload":{"model":"gpt-5.5","effort":"high","turn_id":"t"}}
{"timestamp":"2026-01-01T00:00:03Z","payload":{"type":"user_message","message":"First request"}}
{"timestamp":"2026-01-01T00:00:04Z","payload":{"type":"user_message","message":"First  request"}}
{"timestamp":"2026-01-01T00:00:05Z","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":13,"input_tokens":10,"cached_input_tokens":3,"output_tokens":3}}}}
{"timestamp":"2026-01-01T00:00:06Z","payload":{"type":"task_complete","turn_id":"t","duration_ms":3700}}
{"type":"token_count""#].concat();
    put(home, ".codex/sessions/z-a.jsonl", meta);
    put(
        home,
        ".codex/archived_sessions/b-a.jsonl.zst",
        zstd::encode_all(rollout.as_bytes(), 1).unwrap(),
    );
    let result = analyse(home, Harness::Codex, "a").unwrap().unwrap();
    let d = &result["detail"];
    assert_eq!(d["prompts"].as_array().unwrap().len(), 1);
    assert_eq!(d["turns"][0]["promptIds"], json!(["prompt-1"]));
    assert_eq!(d["activeDurationMs"], 3700);
    assert_eq!(d["turns"][0]["tokens"]["total"], 13);
    assert_eq!(d["turns"][0]["tokens"], result["projection"]["tokens"]);
    assert_eq!(d["coverage"]["grouping"]["reasons"], json!(["record-malformed"]));
    put(home, ".codex/sessions/c-a.jsonl.zst", "not compressed");
    assert_eq!(analyse(home, Harness::Codex, "a").err().unwrap(), Error::Unreadable);
}

#[test]
fn claude_counts_streamed_usage_once_and_links_the_launch_to_the_round() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path();
    put(
        home,
        ".claude/projects/p/root.jsonl",
        r#"{"type":"user","uuid":"u","timestamp":"2026-01-01T00:00:00Z","message":{"content":"Please help"}}
{"type":"assistant","uuid":"a","parentUuid":"u","timestamp":"2026-01-01T00:00:01Z","message":{"id":"m","model":"X","usage":{"input_tokens":3,"output_tokens":1}}}
{"type":"assistant","uuid":"b","timestamp":"2026-01-01T00:00:02Z","message":{"id":"m","model":"X","usage":{"input_tokens":3,"output_tokens":4},"content":[{"type":"tool_use","id":"task","name":"Task","input":{"description":"Review"}}]}}
{"type":"system","subtype":"turn_duration","durationMs":3000,"parentUuid":"b","timestamp":"2026-01-01T00:00:03Z"}
{"#,
    );
    put(
        home,
        ".claude/projects/p/root/subagents/agent-one.meta.json",
        r#"{"agentType":"tester","toolUseId":"task"}"#,
    );
    let r = analyse(home, Harness::Claude, "root").unwrap().unwrap();
    assert_eq!(r["projection"]["calls"], 1);
    assert_eq!(r["projection"]["tokens"]["total"], 7);
    let d = &r["detail"];
    assert_eq!(d["activeDurationMs"], 3000);
    assert_eq!(d["children"][0]["spawnTurnIndex"], 0);
    assert_eq!(d["interactions"][0]["childSourceSessionId"], "agent-one");
    assert_eq!(d["coverage"]["grouping"]["omittedCount"], 1);
}

#[test]
fn open_code_groups_both_schemas_and_only_projects_its_own_work() {
    let tmp = TempDir::new().unwrap();
    let path = tmp.path().join(".local/share/opencode/opencode.db");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(r#"
 CREATE TABLE session(id,parent_id,title,time_created,time_updated);
 CREATE TABLE message(id,session_id,time_created,data);
 CREATE TABLE part(id,message_id,session_id,time_created,data);
 CREATE TABLE session_v2 AS SELECT * FROM session;
 CREATE TABLE session_message(id,session_id,type,seq,time_created,data);
 INSERT INTO session VALUES ('s',NULL,NULL,1,6);
 INSERT INTO session_v2 SELECT * FROM session;
 INSERT INTO message VALUES ('u','s',1,'{"role":"user"}'),('a','s',2,'{"role":"assistant","parentID":"u","tokens":{"input":5},"time":{"completed":5}}');
 INSERT INTO part VALUES ('p','u','s',1,'{"type":"text","text":"First"}');
 INSERT INTO session_message VALUES ('a','s','assistant',1,2,'{"tokens":{"input":500}}'),('b','s','assistant',2,3,'{"providerID":"claude-agent","tokens":{"input":10},"time":{"completed":6}}');
 "#).unwrap();
    drop(db);
    let r = analyse(tmp.path(), Harness::OpenCode, "s").unwrap().unwrap();
    assert_eq!(r["projection"]["durationMs"], 3);
    assert_eq!(r["projection"]["tokens"]["total"], 5);
    assert_eq!(r["projection"]["partial"], true);
    let turn = &r["detail"]["turns"][0];
    assert_eq!(turn["durationMs"], 4);
    assert_eq!(turn["calls"], 2);
    assert_eq!(turn["promptIds"], json!(["p"]));
    assert_eq!(turn["tokens"]["total"], 15);
    assert!(
        analyse(tmp.path(), Harness::OpenCode, "s' OR 1=1 --")
            .unwrap()
            .is_none()
    );
}

#[test]
fn codex_recomputes_time_over_kept_turns_and_projects_every_task() {
    let tmp = TempDir::new().unwrap();
    let start = 1_780_000_000_000_i64;
    let mut records = vec![json!({"timestamp":start,"type":"session_meta","payload":{"id":"many"}})];
    for i in 0..1025 {
        let at = start + i * 1000;
        records.extend([
            json!({"timestamp":at,"payload":{"type":"task_started","turn_id":"t"}}),
            json!({"timestamp":at,"type":"turn_context","payload":{"model":"gpt-5.5","turn_id":"t"}}),
            json!({"timestamp":at,"payload":{"type":"user_message","message":"Another request"}}),
            json!({"timestamp":at+500,"payload":{"type":"task_complete","turn_id":"t"}}),
        ]);
    }
    put(
        tmp.path(),
        ".codex/sessions/many.jsonl",
        records.iter().map(Value::to_string).collect::<Vec<_>>().join("\n"),
    );
    let r = analyse(tmp.path(), Harness::Codex, "many").unwrap().unwrap();
    assert_eq!(r["projection"]["durationMs"], 512500);
    let d = &r["detail"];
    assert_eq!(d["activeDurationMs"], 512000);
    assert_eq!(d["coverage"]["grouping"]["omittedCount"], 1);
    assert_eq!(
        d["coverage"]["promptBodies"]["reasons"],
        json!(["prompt-body-budget", "prompt-budget"])
    );
    assert_eq!(d["turns"].as_array().unwrap().len(), 1024);
}

#[test]
fn claude_keeps_prompt_identities_after_the_utf8_budget_and_refuses_an_oversized_answer() {
    let tmp = TempDir::new().unwrap();
    let path = ".claude/projects/p/many.jsonl";
    let write = |body: &str| {
        let records = (0..35)
            .map(|i| {
                json!({
                    "type": "user", "uuid": format!("u-{i}"),
                    "timestamp": "2026-01-01T00:00:00Z", "message": {"content": body}
                })
                .to_string()
            })
            .collect::<Vec<_>>();
        put(tmp.path(), path, records.join("\n"));
        analyse(tmp.path(), Harness::Claude, "many")
    };
    let r = write(&"é".repeat(17000)).unwrap().unwrap();
    let d = &r["detail"];
    assert_eq!(d["prompts"][0]["text"].as_str().unwrap().len(), 32768);
    assert!(d["prompts"][32]["text"].as_str().unwrap().is_empty());
    assert_eq!(d["turns"][32]["promptIds"], json!(["u-32"]));
    assert_eq!(d["coverage"]["promptBodies"]["omittedCount"], 3);
    assert_eq!(write(&"\u{1}".repeat(33000)).err().unwrap(), Error::TooLarge);
}

#[test]
fn claude_bounds_children_and_interactions_independently() {
    let tmp = TempDir::new().unwrap();
    let calls: Vec<_> = (0..2050)
        .map(|i| {
            json!({
                "type": "tool_use", "id": format!("t{i}"), "name": "SendMessage",
                "input": {"to": format!("agent-{i}")}
            })
        })
        .collect();
    let row = json!({"type":"assistant","uuid":"a","timestamp":"2026-01-01T00:00:00Z","message":{"model":"X","usage":{"input_tokens":3},"content":calls}});
    put(tmp.path(), ".claude/projects/p/many.jsonl", row.to_string());
    let r = analyse(tmp.path(), Harness::Claude, "many").unwrap().unwrap();
    let d = &r["detail"];
    assert_eq!(d["children"].as_array().unwrap().len(), 512);
    assert_eq!(d["interactions"].as_array().unwrap().len(), 2048);
    assert!(d["interactions"][512]["childSourceSessionId"].is_null());
    assert_eq!(d["coverage"]["interactionAttribution"]["omittedCount"], 2);
    assert_eq!(d["coverage"]["childDiscovery"]["omittedCount"], 1538);
}

#[test]
fn one_lost_record_is_distinct_from_a_history_that_cannot_be_read() {
    use std::io::Write as _;
    let tmp = TempDir::new().unwrap();
    let name = ".claude/projects/p/large.jsonl";
    let path = tmp.path().join(name);
    let limit = ai_usage_sources::claude_sessions::Budget::default();
    put(tmp.path(), name, b"");
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    file.set_len(limit.record_bytes as u64 + 1).unwrap();
    file.write_all(
        br#"
{"type":"user","uuid":"u","timestamp":"2026-01-01T00:00:00Z","message":{"content":"Still here"}}
{"type":"user""#,
    )
    .unwrap();
    let r = analyse(tmp.path(), Harness::Claude, "large").unwrap().unwrap();
    let coverage = &r["detail"]["coverage"]["grouping"];
    assert_eq!(coverage["omittedCount"], 2);
    assert_eq!(coverage["reasons"], json!(["record-malformed", "record-oversized"]));
    assert_eq!(r["projection"]["partial"], false);
    file.set_len(limit.file_bytes + 1).unwrap();
    assert!(matches!(
        analyse(tmp.path(), Harness::Claude, "large"),
        Err(Error::Unreadable)
    ));
}

#[test]
fn codex_hides_inherited_usage_even_when_the_ancestor_is_unreadable() {
    let tmp = TempDir::new().unwrap();
    let home = tmp.path();
    let counter = r#"{"timestamp":"2026-01-01T00:00:02Z","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":13,"input_tokens":10,"cached_input_tokens":3,"output_tokens":3},"last_token_usage":{"total_tokens":4,"input_tokens":3,"cached_input_tokens":0,"output_tokens":1}}}}"#;
    let meta = |payload: Value| {
        json!({"timestamp":"2026-01-01T00:00:01Z","type":"session_meta","payload":payload}).to_string()
    };
    let parent = meta(json!({"id":"parent"}));
    let child = meta(json!({"id":"child","source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}}));
    let path = ".codex/sessions/parent.jsonl";
    put(home, path, format!("{parent}\n{counter}"));
    put(home, ".codex/sessions/child.jsonl", format!("{child}\n{counter}"));
    let known = analyse(home, Harness::Codex, "child").unwrap().unwrap();
    assert!(known["projection"]["tokens"].is_null());
    assert_eq!(known["projection"]["modelSegments"][0]["tokens"]["total"], 0);
    put(home, path, b"\xff");
    let unknown = analyse(home, Harness::Codex, "child").unwrap().unwrap();
    assert!(unknown["projection"]["tokens"].is_null());
    assert!(unknown["projection"]["modelSegments"].is_null());
}

#[test]
fn open_code_orders_prompts_before_charging_bytes_and_bounds_child_discovery() {
    let tmp = TempDir::new().unwrap();
    let path = tmp.path().join(".local/share/opencode/opencode.db");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute_batch(
        r#"
 CREATE TABLE session_v2(id,parent_id,title,time_created,time_updated);
 CREATE TABLE session_message(id,session_id,type,seq,time_created,data);
 INSERT INTO session_v2 VALUES ('s',NULL,NULL,1,100);
 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<513)
 INSERT INTO session_v2 SELECT 'child-'||i,'s',NULL,i,i FROM n;
 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<18)
 INSERT INTO session_message SELECT 'u-'||i,'s','user',19-i,i,json_object('text',hex(zeroblob(16384))) FROM n;
 INSERT INTO session_message VALUES ('a','s','assistant',19,20,'{"tokens":{"output":1}}');
 "#,
    )
    .unwrap();
    drop(db);
    let r = analyse(tmp.path(), Harness::OpenCode, "s").unwrap().unwrap();
    let d = &r["detail"];
    let prompts = d["prompts"].as_array().unwrap();
    assert_eq!(prompts.len(), 18);
    assert_eq!(prompts[0]["text"].as_str().unwrap().len(), 32768);
    assert!(prompts[16]["text"].as_str().unwrap().is_empty());
    assert_eq!(d["turns"][0]["promptIds"], json!(["u-18"]));
    assert_eq!(d["coverage"]["promptBodies"]["omittedCount"], 2);
    assert_eq!(d["children"].as_array().unwrap().len(), 512);
    assert_eq!(
        d["coverage"]["childDiscovery"]["reasons"],
        json!(["harness-no-spawn-evidence", "child-budget"])
    );
}

#[test]
fn open_code_uses_a_fallback_for_a_broken_database_but_not_for_invalid_turns() {
    let tmp = TempDir::new().unwrap();
    let dir = tmp.path().join(".local/share/opencode");
    fs::create_dir_all(&dir).unwrap();
    let live = rusqlite::Connection::open(dir.join("opencode.db")).unwrap();
    let stable = rusqlite::Connection::open(dir.join("opencode-stable.db")).unwrap();
    let schema = r#"
        CREATE TABLE session_v2(id,parent_id,title,time_created,time_updated);
        CREATE TABLE session_message(id,session_id,type,seq,time_created,data);
        INSERT INTO session_v2 VALUES ('s',NULL,NULL,1,6);
        INSERT INTO session_message VALUES ('a','s','assistant',1,2,'{"tokens":{"input":5}}');"#;
    stable.execute_batch(schema).unwrap();
    assert!(analyse(tmp.path(), Harness::OpenCode, "s").unwrap().is_some());
    live.execute_batch(schema).unwrap();
    live.execute_batch("UPDATE session_message SET time_created = NULL")
        .unwrap();
    assert_eq!(
        analyse(tmp.path(), Harness::OpenCode, "s").err(),
        Some(Error::Unreadable)
    );
}

#[test]
fn codex_links_trimmed_thread_ids_once_and_reports_a_lost_metadata_table() {
    let tmp = TempDir::new().unwrap();
    put(
        tmp.path(),
        ".codex/sessions/s.jsonl",
        r#"{"type":"session_meta","timestamp":"2026-01-01T00:00:00Z","payload":{"id":"s"}}"#,
    );
    let db = rusqlite::Connection::open(tmp.path().join(".codex/state_5.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE threads(id,cwd,first_user_message,source,thread_source,model,created_at,updated_at);
        CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id);
        INSERT INTO thread_spawn_edges VALUES ('s','s'),('s','child'),('s',' child ');",
    )
    .unwrap();
    let answer = analyse(tmp.path(), Harness::Codex, "s").unwrap().unwrap();
    assert_eq!(answer["detail"]["children"].as_array().unwrap().len(), 1);
    db.execute_batch("DROP TABLE thread_spawn_edges").unwrap();
    let answer = analyse(tmp.path(), Harness::Codex, "s").unwrap().unwrap();
    assert_eq!(
        answer["detail"]["coverage"]["childDiscovery"]["reasons"],
        json!(["thread-metadata-unreadable"])
    );
}

/// SQLite would wait for somebody to write to such a journal, and the other application takes no such log either.
#[test]
fn codex_has_no_threads_when_a_pipe_is_beside_their_database() {
    let tmp = TempDir::new().unwrap();
    put(
        tmp.path(),
        ".codex/sessions/s.jsonl",
        r#"{"type":"session_meta","timestamp":"2026-01-01T00:00:00Z","payload":{"id":"s"}}"#,
    );
    let state = tmp.path().join(".codex/state_5.sqlite");
    let db = rusqlite::Connection::open(&state).unwrap();
    db.execute_batch(
        "CREATE TABLE threads(id,cwd,first_user_message,source,thread_source,model,created_at,updated_at);
        CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id);
        INSERT INTO thread_spawn_edges VALUES ('s','child');",
    )
    .unwrap();
    db.close().unwrap();
    for (beside, children, reasons) in [
        (None, 1, json!(["harness-no-spawn-evidence"])),
        (Some("sqlite-journal"), 0, json!(["thread-metadata-unreadable"])),
        (Some("sqlite-wal"), 0, json!(["thread-metadata-unreadable"])),
    ] {
        let pipe = beside.map(|ending| state.with_extension(ending));
        if let Some(pipe) = &pipe {
            assert!(Command::new("mkfifo").arg(pipe).status().unwrap().success());
        }
        let (tell, told) = mpsc::channel();
        let home = tmp.path().to_owned();
        thread::spawn(move || tell.send(analyse(&home, Harness::Codex, "s")));
        let answer = told.recv_timeout(Duration::from_secs(60)).unwrap().unwrap().unwrap();
        assert_eq!(
            answer["detail"]["children"].as_array().unwrap().len(),
            children,
            "{beside:?}"
        );
        assert_eq!(
            answer["detail"]["coverage"]["childDiscovery"]["reasons"], reasons,
            "{beside:?}"
        );
        if let Some(pipe) = pipe {
            fs::remove_file(pipe).unwrap();
        }
    }
}

#[test]
fn claude_names_workflow_agents_from_the_run_that_started_them() {
    let tmp = TempDir::new().unwrap();
    put(
        tmp.path(),
        ".claude/projects/p/root.jsonl",
        r#"{"type":"user","uuid":"u","timestamp":"2026-01-01T00:00:00Z","message":{"content":"Check this"}}
{"type":"assistant","uuid":"a","parentUuid":"u","timestamp":"2026-01-01T00:00:01Z","message":{"model":"X","usage":{"input_tokens":3},"content":[{"type":"tool_use","id":"w","name":"Workflow"}]}}
{"type":"user","uuid":"r","parentUuid":"a","timestamp":"2026-01-01T00:00:02Z","toolUseResult":{"runId":"first"},"message":{"content":[{"type":"tool_result","tool_use_id":"w"}]}}"#,
    );
    for run in ["first", "second"] {
        put(
            tmp.path(),
            &format!(".claude/projects/p/root/subagents/workflows/{run}/agent-one.meta.json"),
            json!({"agentType":run}).to_string(),
        );
    }
    let r = analyse(tmp.path(), Harness::Claude, "root").unwrap().unwrap();
    let d = &r["detail"];
    assert_eq!(d["children"].as_array().unwrap().len(), 1);
    assert_eq!(d["children"][0]["agentType"], "first");
    assert_eq!(d["children"][0]["spawnTurnIndex"], 0);
    assert!(d["interactions"][0]["childSourceSessionId"].is_null());
}

#[derive(serde::Deserialize)]
struct Kept {
    tool: String,
    name: String,
    files: std::collections::BTreeMap<String, Vec<(usize, String)>>,
    compact: bool,
    rejected: bool,
    expected: Value,
}

fn sample(items: &Value) -> Value {
    let list = items.as_array().unwrap();
    json!({"count": list.len(), "first": list.first(), "last": list.last()})
}

fn summary(answer: &Value) -> Value {
    let detail = &answer["detail"];
    json!({
        "coverage":detail["coverage"],
        "phases":sample(&detail["phases"]),
        "prompts":sample(&detail["prompts"]),
        "intervals":sample(&detail["turns"][0]["intervals"]),
        "turns":detail["turns"].as_array().unwrap().len(),
        "projection":answer["projection"]
    })
}

#[test]
fn the_kept_analyses_match_typescript() {
    use std::io::Write as _;
    let cases: Vec<Kept> = serde_json::from_str(include_str!("golden/session-analysis.json")).unwrap();
    for case in cases {
        let home = TempDir::new().unwrap();
        for (file, parts) in case.files {
            let path = home.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            if path.extension().unwrap() == "db" {
                let db = rusqlite::Connection::open(path).unwrap();
                for (_, sql) in parts {
                    db.execute_batch(&sql).unwrap();
                }
            } else {
                let mut out = std::io::BufWriter::new(fs::File::create(path).unwrap());
                for (n, part) in parts {
                    for i in 0..n {
                        out.write_all(part.replace("{n}", &i.to_string()).as_bytes()).unwrap();
                    }
                }
                out.flush().unwrap();
            }
        }
        let tool = match case.tool.as_str() {
            "codex" => Harness::Codex,
            "claude" => Harness::Claude,
            "opencode" => Harness::OpenCode,
            _ => panic!("unknown fixture"),
        };
        let read = analyse(home.path(), tool, "session");
        if case.rejected {
            // The raw reader produced this many items. The report contract rejects the detail.
            assert_eq!(read.err(), Some(Error::TooLarge), "{}", case.name);
            continue;
        }
        let actual = read.unwrap().unwrap();
        let actual = if case.compact { summary(&actual) } else { actual };
        if let Some(field) = difference(&actual, &case.expected) {
            panic!("{} differs at {field}", case.name);
        }
    }
}
