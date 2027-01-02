//! The program: what it listens on, and how it starts and stops.
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "the helpers of these tests fail with the test"
)]

mod support;

use std::fs;
use std::io::{BufRead as _, BufReader, ErrorKind, Read as _, Write as _};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpStream};
use std::os::unix::fs::PermissionsExt as _;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{LazyLock, mpsc};
use std::thread::{self, sleep};
use std::time::{Duration, Instant};

use ai_usage_domain::json_output::sha256_hex;
use ai_usage_platform::clock::Clock;
use ai_usage_store_writer::StoreWriter;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params_from_iter};
use serde_json::{Value, json};
use support::free_port;
use tempfile::TempDir;

/// Longer than a test ever waits for something that comes.
const LONGEST: Duration = Duration::from_secs(60);
/// How long a change of the Skills waits for a lock that another program has.
const OF_A_LOCK: Duration = Duration::from_secs(10);

/// The program and its pages, as a candidate has them.
static CANDIDATE: LazyLock<PathBuf> = LazyLock::new(|| {
    let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join("candidate");
    fs::create_dir_all(root.join("bin")).unwrap();
    fs::create_dir_all(root.join("web/client")).unwrap();
    for shell in ["shell.html", "shell.html.br", "shell.html.gz"] {
        fs::write(root.join("web").join(shell), "the pages").unwrap();
    }
    fs::write(
        root.join("web/shell.json"),
        r#"{"contentSecurityPolicy":"script-src 'self'","demo":null,"documentRoutes":["/"]}"#,
    )
    .unwrap();
    let program = root.join("bin/ai-usage-web");
    // The one of the last run is another build.
    if program.exists() {
        fs::remove_file(&program).unwrap();
    }
    fs::hard_link(env!("CARGO_BIN_EXE_ai-usage-web"), &program).unwrap();
    program
});

fn server(home: &TempDir, port: &str) -> Command {
    server_of(&CANDIDATE, home, port)
}

fn server_of(program: &Path, home: &TempDir, port: &str) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("HOME", home.path())
        // The log would be in this workspace otherwise.
        .env("AI_USAGE_LOG_DIR", home.path().join("logs"))
        .env("PORT", port)
        // A machine without certificates, which only the announcements need.
        .env("SSL_CERT_FILE", "/dev/null")
        .env("SSL_CERT_DIR", home.path().join("none"))
        .current_dir(home.path())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        // One that has ended already is no failure.
        let _is_killed = self.0.kill();
        let _status = self.0.wait();
    }
}

impl Running {
    /// Starts a server and waits until it listens.
    fn start(home: &TempDir, port: u16) -> Self {
        Self::spawn(server(home, &port.to_string()), port)
    }

    fn spawn(mut server: Command, port: u16) -> Self {
        let mut running = Self(server.spawn().unwrap());
        let mut line = String::new();
        BufReader::new(running.0.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        if line.is_empty() {
            let mut why = String::new();
            running.0.stderr.take().unwrap().read_to_string(&mut why).unwrap();
            panic!("the server ended before it listened: {why}");
        }
        assert_eq!(line, format!("Listening on http://127.0.0.1:{port}/\n"));
        running
    }

    /// How it ended, soon after it was told to.
    fn end(&mut self) -> ExitStatus {
        let told = Instant::now();
        loop {
            if let Some(status) = self.0.try_wait().unwrap() {
                return status;
            }
            assert!(told.elapsed() < Duration::from_secs(10), "it does not stop");
            sleep(Duration::from_millis(50));
        }
    }

    fn terminate(&self) {
        let sent = Command::new("kill")
            .args(["-TERM", &self.0.id().to_string()])
            .status()
            .unwrap();
        assert!(sent.success());
    }
}

#[test]
fn it_answers_on_the_loopback_until_it_is_told_to_stop() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);

    let ask = |head: &str| {
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        connection.write_all(head.as_bytes()).unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).unwrap();
        answer
    };
    let answer = ask("GET /api/v1/openapi.json HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    let answer = ask("GET /api/v1/openapi.json HTTP/1.1\r\nconnection: close\r\n\r\n");
    assert!(answer.starts_with("HTTP/1.1 400 Bad Request\r\n"), "{answer}");
    assert!(answer.contains(r#""code":"MissingHost""#), "{answer}");

    let answer = ask(concat!(
        "POST /api/v1/campaign/labelOverrides HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n",
        "content-type: application/json\r\ncontent-length: 2\r\n\r\n{}",
    ));
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");

    let answer = ask("GET / HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    assert!(answer.ends_with("\r\n\r\nthe pages"), "{answer}");

    // A second server does not take the port of the first.
    let second = server(&home, &port.to_string()).output().unwrap();
    assert_eq!(second.status.code(), Some(1));
    let error = String::from_utf8(second.stderr).unwrap();
    assert!(
        error.starts_with(&format!("The web server cannot listen on http://127.0.0.1:{port}/: ")),
        "{error}"
    );

    let told = Instant::now();
    running.terminate();
    assert_eq!(running.0.wait().unwrap().code(), Some(0));
    // It waits for requests, and there are none.
    assert!(told.elapsed() < Duration::from_secs(2), "{:?}", told.elapsed());
    let written: Vec<_> = home
        .path()
        .read_dir()
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(written, ["logs"], "it wrote in the home");
    let mut files = home.path().join("logs").read_dir().unwrap();
    let events = fs::read_to_string(files.next().unwrap().unwrap().path()).unwrap();
    // The last request had its answer before the log had its event.
    assert!(events.contains(r#""procedure":"/campaign/labelOverrides""#), "{events}");
    assert_eq!((events.lines().count(), files.count()), (1, 0), "{events}");
}

/// A client of the network writes any `Host` that it likes, so what keeps it out is that nobody listens there. Linux has
/// more addresses on its loopback than the one of the server, and no other program listens on a port of these tests.
#[test]
fn it_listens_on_no_other_address() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let _running = Running::start(&home, port);
    let reached = |address: IpAddr| TcpStream::connect_timeout(&(address, port).into(), Duration::from_secs(5)).is_ok();
    assert!(reached(Ipv4Addr::LOCALHOST.into()));
    assert!(!reached(Ipv4Addr::new(127, 0, 0, 2).into()));
    assert!(!reached(Ipv6Addr::LOCALHOST.into()));
}

#[test]
fn it_says_that_it_has_no_pages_and_answers_the_api() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let program = Path::new(env!("CARGO_BIN_EXE_ai-usage-web"));
    let mut running = Running::spawn(server_of(program, &home, &port.to_string()), port);
    let mut said = String::new();
    BufReader::new(running.0.stderr.take().unwrap())
        .read_line(&mut said)
        .unwrap();
    assert!(said.starts_with("There are no pages in "), "{said}");

    for (path, status) in [("/", "404 Not Found"), ("/api/v1/openapi.json", "200 OK")] {
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n");
        connection.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).unwrap();
        assert!(answer.starts_with(&format!("HTTP/1.1 {status}\r\n")), "{answer}");
        assert!(answer.contains("content-type: application/json"), "{answer}");
    }
}

/// Every event in the log of the server.
fn events(home: &TempDir) -> Vec<Value> {
    let files = fs::read_dir(home.path().join("logs")).unwrap();
    let texts = files.map(|file| fs::read_to_string(file.unwrap().path()).unwrap());
    let lines = texts.flat_map(|text| text.lines().map(str::to_owned).collect::<Vec<_>>());
    lines.map(|line| serde_json::from_str(&line).unwrap()).collect()
}

const LABELS: &str = "/api/v1/campaign/labelOverrides";
const RANGE: &str = r#"{"from":"2026-07-15T09:00:00.000Z","to":"2026-07-15T11:00:00.000Z"}"#;

/// Asks the server as one of its pages does.
fn asking(port: u16, path: &str, question: &str) -> TcpStream {
    let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    connection.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    let head = format!("POST {path} HTTP/1.1\r\nhost: localhost\r\nconnection: close");
    let own = "content-type: application/json\r\nsec-fetch-site: same-origin";
    write!(
        connection,
        "{head}\r\n{own}\r\ncontent-length: {}\r\n\r\n{question}",
        question.len()
    )
    .unwrap();
    connection
}

fn ask(port: u16, path: &str, question: &str) -> String {
    let mut answer = String::new();
    asking(port, path, question).read_to_string(&mut answer).unwrap();
    answer
}

/// Asks for what does not come.
fn ask_in_vain(port: u16, path: &str, question: &str) -> TcpStream {
    let mut connection = asking(port, path, question);
    connection.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
    let waited = connection.read(&mut [0; 512]).unwrap_err();
    assert_eq!(waited.kind(), ErrorKind::WouldBlock);
    connection
}

/// Asks for what only the engine does. None comes, so the server waits.
fn ask_for_an_engine(port: u16) -> TcpStream {
    ask_in_vain(port, "/api/v1/sync/setMachineLabel", r#"{"label":"Study desk"}"#)
}

/// Waits until a server listens whose output nobody here reads.
fn listens(port: u16) {
    let begun = Instant::now();
    while TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err() {
        assert!(begun.elapsed() < Duration::from_secs(20), "it does not listen");
        sleep(Duration::from_millis(20));
    }
}

fn said_by(running: &mut Running) -> String {
    let mut said = String::new();
    running.0.stderr.take().unwrap().read_to_string(&mut said).unwrap();
    said
}

/// What the log says of a request that was given up.
fn gave_up(event: &Value, procedure: &str) -> bool {
    event["boundary"] == "web.rpc"
        && event["outcome"] == "interrupted"
        && event["annotations"]["procedure"] == procedure
}

#[test]
fn it_stops_in_the_middle_of_a_read_that_does_not_end() {
    let home = TempDir::new().unwrap();
    let database = home.path().join(".config/ai-usage/usage-store.sqlite");
    StoreWriter::open(&database, &Clock::from_environment().unwrap())
        .unwrap()
        .quiesce()
        .unwrap();
    Connection::open(&database)
        .unwrap()
        .execute_batch(
            "DROP TABLE provider_quota_windows;
             CREATE VIEW provider_quota_windows AS
               WITH RECURSIVE endless(n) AS (SELECT 1 UNION ALL SELECT n FROM endless)
               SELECT n AS observation_id, n AS provider_window_id FROM endless WHERE random() IS NULL;
             INSERT INTO provider_quota_observations (
               provider_key, provider_label, machine_id, source_key, source_mode, source_confidence, state,
               first_observed_at, last_observed_at, content_hash
             ) VALUES (
               'codex', 'Codex', 'machine', 'source', 'poll', 'authoritative', 'ok',
               '2026-07-15T10:00:00.000Z', '2026-07-15T10:00:00.000Z', 'hash'
             );",
        )
        .unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    let body = r#"{"from":"2026-07-15T09:00:00.000Z","to":"2026-07-15T11:00:00.000Z"}"#;
    let head = "POST /api/v1/quota/history HTTP/1.1\r\nhost: localhost\r\ncontent-type: application/json";
    write!(connection, "{head}\r\ncontent-length: {}\r\n\r\n{body}", body.len()).unwrap();
    connection.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    let mut answer = [0; 512];
    match connection.read(&mut answer) {
        Ok(length) => panic!("the read ended: {}", String::from_utf8_lossy(&answer[..length])),
        Err(error) => assert_eq!(error.kind(), ErrorKind::WouldBlock),
    }

    running.terminate();
    assert_eq!(running.end().code(), Some(0));
    let events = events(&home);
    assert!(
        matches!(&*events, [event] if gave_up(event, "/quota/history")),
        "{events:?}"
    );
}

/// Another program holds the store at the moment when the server is told to stop.
#[test]
fn it_answers_what_was_asked_before_it_was_told_to_stop() {
    let home = TempDir::new().unwrap();
    let database = home.path().join(".config/ai-usage/usage-store.sqlite");
    StoreWriter::open(&database, &Clock::from_environment().unwrap())
        .unwrap()
        .quiesce()
        .unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let holder = Connection::open(&database).unwrap();
    let hold = "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE held (one)";
    holder.execute_batch(hold).unwrap();
    let mut asked = asking(port, "/api/v1/quota/history", RANGE);
    sleep(Duration::from_millis(200));
    running.terminate();
    sleep(Duration::from_millis(300));
    holder.execute_batch("ROLLBACK").unwrap();
    drop(holder);
    let mut answer = String::new();
    asked.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    assert_eq!(running.end().code(), Some(0));
    let events = events(&home);
    assert!(
        matches!(&*events, [event] if event["outcome"] == "success"),
        "{events:?}"
    );
}

/// The request that makes a stop slow is the one that somebody looks for in the log.
#[test]
fn it_tells_of_a_request_that_it_gave_up() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let _asked = ask_for_an_engine(port);
    let told = Instant::now();
    running.terminate();
    assert_eq!(running.end().code(), Some(0));
    // Whoever starts the servers kills one that takes longer.
    assert!(told.elapsed() < Duration::from_secs(5), "{:?}", told.elapsed());
    let events = events(&home);
    assert!(
        matches!(&*events, [event] if gave_up(event, "/sync/setMachineLabel")),
        "{events:?}"
    );
    // It did not go well, so it is copied beside the output.
    let said = said_by(&mut running);
    assert!(said.contains(r#""outcome":"interrupted""#), "{said}");
}

/// Nobody finds what is missing in the log, unless the server says at its end that something is.
#[test]
fn it_says_how_many_events_were_not_written_also_when_it_gives_up_a_request() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    fs::write(home.path().join("logs"), "no directory").unwrap();
    let _asked = ask_for_an_engine(port);
    running.terminate();
    assert_eq!(running.end().code(), Some(0));
    let said = said_by(&mut running);
    let summary = said.lines().last().unwrap_or_default();
    assert!(
        summary.starts_with("[wide-event] delivery summary file(dropped=0,failed=1,"),
        "{said}"
    );
}

/// Another program may write to the same file at the moment when the server ends.
#[test]
fn it_waits_for_its_last_event_to_be_written() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let logs = home.path().join("logs");
    fs::create_dir(&logs).unwrap();
    fs::set_permissions(&logs, fs::Permissions::from_mode(0o700)).unwrap();
    let lock = logs.join("wide-events.lock");
    fs::write(&lock, format!("{}\n", std::process::id())).unwrap();
    ask(port, LABELS, "{}");
    running.terminate();
    sleep(Duration::from_millis(300));
    fs::remove_file(&lock).unwrap();
    assert!(running.end().success());
    let events = events(&home);
    assert!(
        matches!(&*events, [event] if event["annotations"]["procedure"] == "/campaign/labelOverrides"),
        "{events:?}"
    );
}

#[test]
fn it_counts_the_events_that_its_output_does_not_take() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut server = server(&home, &port.to_string());
    let full = fs::File::options().write(true).open("/dev/full").unwrap();
    server.env("LOG_LEVEL", "debug").stdout(full);
    let mut running = Running(server.spawn().unwrap());
    listens(port);
    ask(port, LABELS, "{}");
    running.terminate();
    assert!(running.end().success());
    let said = said_by(&mut running);
    assert!(said.ends_with("console(dropped=0,failed=1)\n"), "{said}");
}

#[test]
fn it_copies_what_went_well_to_its_output_and_the_rest_beside_it() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut server = server(&home, &port.to_string());
    // A pipe would only be read up to its first line.
    let output = home.path().join("output");
    server
        .env("NODE_ENV", "production")
        .stdout(fs::File::create(&output).unwrap());
    let mut running = Running(server.spawn().unwrap());
    listens(port);
    ask(port, LABELS, "{}");
    ask(port, LABELS, "[]");
    running.terminate();
    assert!(running.end().success());
    let copies = |text: &str| -> Vec<Value> {
        let lines = text.lines().filter_map(|line| serde_json::from_str(line).ok());
        lines.collect()
    };
    let output = copies(&fs::read_to_string(&output).unwrap());
    let errors = copies(&said_by(&mut running));
    assert!(
        matches!(&*output, [event] if event["outcome"] == "success"),
        "{output:?}"
    );
    assert!(
        matches!(&*errors, [event] if event["outcome"] == "degraded"),
        "{errors:?}"
    );
    for event in events(&home) {
        let origin = &event["resource"];
        assert_eq!([&origin["surface"], &origin["runtimeMode"]], ["web", "production"]);
    }
}

#[test]
fn it_does_not_start_with_a_wrong_setting_of_its_log() {
    let home = TempDir::new().unwrap();
    for (name, value, why) in [
        ("LOG_LEVEL", "loud", "one of debug, info, warn, error"),
        ("LOG_FORMAT", "xml", "one of json, pretty"),
        ("AI_USAGE_LOG_DIR", "logs", "an absolute path"),
    ] {
        let mut server = server(&home, &free_port().to_string());
        let mut running = Running(server.env(name, value).spawn().unwrap());
        assert_eq!(running.end().code(), Some(1), "{name}");
        assert_eq!(said_by(&mut running), format!("{name} must be unset or {why}.\n"));
    }
}

#[test]
fn it_says_which_part_of_the_tasks_no_page_can_show_and_not_what_it_holds() {
    let home = TempDir::new().unwrap();
    let database = home.path().join(".config/ai-usage/usage-store.sqlite");
    StoreWriter::open(&database, &Clock::from_environment().unwrap())
        .unwrap()
        .quiesce()
        .unwrap();
    Connection::open(&database)
        .unwrap()
        .execute_batch(
            "INSERT INTO usage_local_machine VALUES (1, 'machine-one', 'Study desk', '2026-07-15T09:00:00.000Z');
             INSERT INTO work_fact_run_state (source_id, machine_id, ran_at, observed, failed, disabled, message)
             VALUES ('checkouts.status', 'machine-one', '2026-07-15T09:40:00.000Z', 0, 1, 0,
               replace(hex(zeroblob(513)), '00', 'x'))",
        )
        .unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let everything = r#"{"cursor":null,"limit":50,"project":null,"search":null,"tab":"open"}"#;
    let answer = ask(port, "/api/v1/workThreads/list", everything);
    assert!(answer.starts_with("HTTP/1.1 500 Internal Server Error\r\n"), "{answer}");

    let mut told = String::new();
    BufReader::new(running.0.stderr.take().unwrap())
        .read_line(&mut told)
        .unwrap();
    assert_eq!(
        told,
        "Operation workThreads.list failed: .sources[0].message has 513 units, and the contract allows 1 to 512\n"
    );
}

/// A home with the report of the golden answers about histories, which lasts longer than a test, and with these files.
fn home_with_histories(golden: &Value, names: &[&str]) -> TempDir {
    let home = TempDir::new().unwrap();
    for name in names {
        let file = home.path().join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, golden["files"][name][0][1].as_str().unwrap()).unwrap();
    }
    let database = home.path().join(".config/ai-usage/usage-store.sqlite");
    StoreWriter::open(&database, &Clock::from_environment().unwrap())
        .unwrap()
        .quiesce()
        .unwrap();
    let store = Connection::open(&database).unwrap();
    store
        .execute_batch("BEGIN; PRAGMA defer_foreign_keys = ON; DELETE FROM usage_store_metadata")
        .unwrap();
    for row in golden["rows"].as_array().unwrap() {
        let columns: Vec<&str> = row["columns"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(Value::as_str)
            .collect();
        let values = row["row"].as_array().unwrap().iter().zip(&columns);
        let values = values.map(|(value, column)| match value {
            Value::String(text) => SqlValue::Text(text.clone()),
            // JSON has no word for the cost that comes after every other.
            Value::Null if column.starts_with("sort_") => SqlValue::Real(f64::NEG_INFINITY),
            Value::Null => SqlValue::Null,
            Value::Number(number) => SqlValue::Real(number.as_f64().unwrap()),
            Value::Bool(_) | Value::Array(_) | Value::Object(_) => panic!("{column} holds no {value}"),
        });
        let places = vec!["?"; columns.len()].join(", ");
        let insert = format!(
            "INSERT INTO {} ({}) VALUES ({places})",
            row["table"].as_str().unwrap(),
            columns.join(", ")
        );
        store.execute(&insert, params_from_iter(values)).unwrap();
    }
    store
        .execute_batch("UPDATE served_report_revisions SET expires_at = 1e15; COMMIT")
        .unwrap();
    home
}

/// What a page sends to ask for the history of the Session with this name.
fn question_about(golden: &Value, name: &str) -> String {
    let exchanges = golden["exchanges"].as_array().unwrap();
    let exchange = exchanges.iter().find(|exchange| exchange["name"] == name).unwrap();
    exchange["input"].to_string()
}

/// SQLite is what holds up the thread that reads this one, and nobody waits for that thread.
#[test]
fn it_stops_in_the_middle_of_a_history_that_does_not_end() {
    let golden: Value = serde_json::from_str(include_str!("golden/session-detail.json")).unwrap();
    let home = home_with_histories(&golden, &[".codex/sessions/rollout-codex-same.jsonl"]);
    Connection::open(home.path().join(".codex/state_5.sqlite"))
        .unwrap()
        .execute_batch(
            "CREATE VIEW threads AS
               WITH RECURSIVE endless(n) AS (SELECT 1 UNION ALL SELECT n FROM endless)
               SELECT n AS id, n AS cwd, n AS first_user_message, n AS source, n AS thread_source, n AS model,
                 n AS created_at, n AS updated_at FROM endless WHERE random() IS NULL",
        )
        .unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let question = question_about(&golden, "codex-same");
    let mut connection = ask_in_vain(port, "/api/v1/session/detail", &question);

    running.terminate();
    assert_eq!(running.end().code(), Some(0));
    let mut answer = String::new();
    connection.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 500 "), "{answer}");
}

/// What a history holds, and where it is, is for the page that asks for it and for nobody else.
#[test]
fn it_tells_what_a_history_holds_only_to_the_page() {
    let golden: Value = serde_json::from_str(include_str!("golden/session-detail.json")).unwrap();
    let histories = [
        ".codex/sessions/rollout-codex-same.jsonl",
        ".codex/sessions/rollout-codex-broken.jsonl",
    ];
    let home = home_with_histories(&golden, &histories);
    let port = free_port();
    // The histories are those of the home that the engine has, and never those of whoever starts the server.
    let elsewhere = TempDir::new().unwrap();
    let mut server = server(&home, &port.to_string());
    server.env("AI_USAGE_HOME", home.path()).env("HOME", elsewhere.path());
    let mut running = Running::spawn(server, port);
    for (name, told) in [
        ("codex-same", "Run the checks"),
        ("codex-broken", "The local Codex history could not be read safely."),
        (
            "codex-gone",
            "The local Codex history for this session is no longer available.",
        ),
    ] {
        let answer = ask(port, "/api/v1/session/detail", &question_about(&golden, name));
        assert!(
            answer.starts_with("HTTP/1.1 200 OK\r\n") && answer.contains(told),
            "{answer}"
        );
        assert!(!answer.contains(home.path().to_str().unwrap()), "{answer}");
    }

    running.terminate();
    assert!(running.end().success());
    let events = events(&home);
    assert_eq!(events.len(), 3);
    let said = format!("{} {}", said_by(&mut running), json!(events));
    for private in [
        "Run the checks",
        "mmmm",
        "codex-",
        "rollout",
        home.path().to_str().unwrap(),
    ] {
        assert!(!said.contains(private), "{private}: {said}");
    }
}

/// The log has the failure too, but only by its kind.
#[test]
fn it_says_why_when_it_cannot_send_what_it_read() {
    let home = TempDir::new().unwrap();
    let settings = home.path().join(".config/ai-usage");
    fs::create_dir_all(&settings).unwrap();
    fs::set_permissions(&settings, fs::Permissions::from_mode(0o700)).unwrap();
    let named = |campaign: u32| json!({ "campaignKey": campaign.to_string(), "label": "x".repeat(200) });
    let labels: Vec<Value> = (0..5000).map(named).collect();
    let file = settings.join("config.json");
    fs::write(&file, json!({ "campaignLabelOverrides": labels }).to_string()).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    let answer = ask(port, LABELS, "{}");
    assert!(answer.starts_with("HTTP/1.1 500 Internal Server Error\r\n"), "{answer}");
    running.terminate();
    assert_eq!(running.end().code(), Some(0));
    assert_eq!(
        said_by(&mut running).lines().last(),
        Some("Operation campaign.labelOverrides failed: it has more than 524288 bytes")
    );
}

#[test]
fn it_answers_and_stops_when_nobody_reads_its_output() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut server = server(&home, &port.to_string());
    server.env("LOG_LEVEL", "debug");
    let mut running = Running::spawn(server, port);
    let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    connection.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let body = r#"{"from":"2026-07-15T09:00:00.000Z","to":"2026-07-15T11:00:00.000Z"}"#;
    let head = "POST /api/v1/quota/history HTTP/1.1\r\nhost: localhost\r\ncontent-type: application/json";
    let request = format!("{head}\r\ncontent-length: {}\r\n\r\n{body}", body.len());
    // There is no store, and the copy of the log says so each time. The output holds less than all of that.
    for _ in 0..2000 {
        connection.write_all(request.as_bytes()).unwrap();
        let mut answer = [0; 512];
        let length = connection.read(&mut answer).unwrap();
        let answer = String::from_utf8_lossy(&answer[..length]);
        assert!(answer.starts_with("HTTP/1.1 500 Internal Server Error\r\n"), "{answer}");
    }

    running.terminate();
    assert_eq!(running.end().code(), Some(0));
    let mut told = String::new();
    running.0.stderr.take().unwrap().read_to_string(&mut told).unwrap();
    assert!(
        told.starts_with(r#"{"schemaVersion":2,"event":"wide-event","boundary":"web.rpc""#),
        "{told}"
    );
    // The pipe holds 64 KiB, in pages that a line may not fill. One that does not fit waits.
    assert!(told.len() > 48 * 1024, "nothing held the output: {} bytes", told.len());
}

/// A server that was asked so often, and copies each of these events to an output that nobody has read yet.
fn asked_unread(home: &TempDir, times: usize) -> (Running, BufReader<ChildStdout>) {
    let port = free_port();
    let mut server = server(home, &port.to_string());
    server.env("LOG_LEVEL", "debug").env("LOG_FORMAT", "json");
    let mut running = Running(server.spawn().unwrap());
    let mut output = BufReader::with_capacity(1, running.0.stdout.take().unwrap());
    output.read_line(&mut String::new()).unwrap();
    let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    connection.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    // Whole, for a request in pieces waits 40 ms for the server to take the first.
    let request = concat!(
        "POST /api/v1/campaign/labelOverrides HTTP/1.1\r\nhost: localhost\r\n",
        "content-type: application/json\r\ncontent-length: 2\r\n\r\n{}",
    );
    for _ in 0..times {
        connection.write_all(request.as_bytes()).unwrap();
        let mut answer = [0; 512];
        let length = connection.read(&mut answer).unwrap();
        assert!(answer[..length].starts_with(b"HTTP/1.1 200 OK\r\n"));
    }
    (running, output)
}

fn whole_events(mut output: BufReader<ChildStdout>) -> usize {
    let mut told = String::new();
    output.read_to_string(&mut told).unwrap();
    let is_whole = |line: &&str| serde_json::from_str::<Value>(line).is_ok();
    told.lines().filter(is_whole).count()
}

/// A pipe holds a part of the events, and the server a part of the others, until it ends. For the rest it has no room.
#[test]
fn it_counts_the_events_that_nobody_read_until_the_end() {
    for asked in [250, 2000] {
        let home = TempDir::new().unwrap();
        let (mut running, output) = asked_unread(&home, asked);
        running.terminate();
        assert_eq!(running.end().code(), Some(0));
        let whole = whole_events(output);
        assert!((1..asked).contains(&whole), "{whole} events were read");
        let said = said_by(&mut running);
        let lost = format!("console(dropped={},failed=0)", asked - whole);
        assert_eq!(said.lines().filter(|line| line.ends_with(&lost)).count(), 1, "{said}");
    }
}

#[test]
fn it_waits_for_somebody_who_reads_its_last_events_late() {
    let home = TempDir::new().unwrap();
    let (mut running, output) = asked_unread(&home, 250);
    running.terminate();
    sleep(Duration::from_millis(300));
    assert_eq!(whole_events(output), 250);
    assert_eq!(running.end().code(), Some(0));
    let said = said_by(&mut running);
    assert!(!said.contains("delivery summary"), "{said}");
}

#[test]
fn it_says_only_to_the_page_why_there_is_no_file_for_another_machine() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut running = Running::start(&home, port);
    // An operation that has no store either tells it only to the log.
    let answer = ask(port, "/api/v1/quota/history", RANGE);
    assert!(answer.starts_with("HTTP/1.1 500 Internal Server Error\r\n"), "{answer}");
    let answer = ask(port, "/api/manual-merge/download", "");
    assert!(answer.starts_with("HTTP/1.1 503 Service Unavailable\r\n"), "{answer}");

    running.terminate();
    assert!(running.end().success());
    let said = said_by(&mut running);
    let own_words: Vec<&str> = said.lines().filter(|line| !line.starts_with('{')).collect();
    assert!(own_words.is_empty() && said.contains("/quota/history"), "{said}");
}

#[test]
fn it_hands_a_file_to_the_inbox_of_the_engine_and_keeps_none() {
    let home = TempDir::new().unwrap();
    let inbox = home.path().join(".config/ai-usage/engine/inbox");
    let port = free_port();
    let mut running = Running::start(&home, port);
    let upload = || {
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let head = "POST /api/manual-merge/upload HTTP/1.1\r\nhost: localhost\r\nconnection: close";
        let own = "content-type: application/json\r\nsec-fetch-site: same-origin\r\nx-ai-usage-merge-action: preview";
        write!(connection, "{head}\r\n{own}\r\ncontent-length: 2\r\n\r\n{{}}").unwrap();
        connection
    };
    // An engine makes the directory when it starts.
    let mut answer = String::new();
    upload().read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 503 Service Unavailable\r\n"), "{answer}");
    assert!(answer.contains("EngineInboxUnavailable"), "{answer}");

    fs::create_dir_all(&inbox).unwrap();
    fs::set_permissions(&inbox, fs::Permissions::from_mode(0o700)).unwrap();
    let holds = |count: usize| {
        let begun = Instant::now();
        while fs::read_dir(&inbox).unwrap().count() != count {
            assert!(begun.elapsed() < Duration::from_secs(20), "{count} files");
            sleep(Duration::from_millis(5));
        }
    };
    // No engine comes, so the page waits, until it leaves.
    let page = upload();
    holds(1);
    drop(page);
    holds(0);

    running.terminate();
    assert!(running.end().success());
    // The answers had the reasons.
    let said = said_by(&mut running);
    assert!(!said.contains("Operation"), "{said}");
}

#[test]
fn it_reads_nothing_in_a_demo_and_has_no_answers_for_end_to_end_tests() {
    let home = TempDir::new().unwrap();
    let port = free_port();
    let mut demo = server(&home, &port.to_string());
    demo.env("VITE_AI_USAGE_DEMO", "1");
    // No server of a store starts with any of these.
    demo.env("AI_USAGE_HOME", "home")
        .env("AI_USAGE_DATABASE_PATH", "store.sqlite")
        .env("AI_USAGE_ENGINE_STATE_DIR", "state");
    demo.env("LOG_LEVEL", "debug");
    let mut running = Running::spawn(demo, port);
    let ask = |operation: &str, question: &str| {
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let head = format!("POST /api/v1/{operation} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nconnection: close");
        let own = format!("origin: http://127.0.0.1:{port}\r\ncontent-type: application/json");
        let length = question.len();
        write!(
            connection,
            "{head}\r\n{own}\r\ncontent-length: {length}\r\n\r\n{question}"
        )
        .unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).unwrap();
        answer
    };
    let answer = ask("quota/announcements", "{}");
    assert!(answer.starts_with("HTTP/1.1 404 Not Found\r\n"), "{answer}");
    assert!(answer.ends_with("\r\n\r\n"), "{answer}");
    let everything = r#"{"cursor":null,"limit":1,"project":null,"search":null,"tab":"open"}"#;
    let answer = ask("workThreads/list", everything);
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    // It tells of this event nowhere. A log would be in the home.
    running.terminate();
    assert!(running.end().success());
    let said = said_by(&mut running);
    assert!(
        said.starts_with("There are no pages in ") && said.lines().count() == 1,
        "{said}"
    );
    assert_eq!(home.path().read_dir().unwrap().count(), 0);

    let output = server(&home, "3000").env("VITE_AI_USAGE_E2E", "1").output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "This server has no synthetic answers for end-to-end tests: unset VITE_AI_USAGE_E2E.\n"
    );
}

#[test]
fn it_measures_only_for_a_benchmark_that_asks_clearly() {
    let home = TempDir::new().unwrap();
    let measured = |flag: &str| {
        let port = free_port();
        let mut server = server(&home, &port.to_string());
        server.env("AI_USAGE_PERF", flag);
        let _running = Running::spawn(server, port);
        let told = ask(port, "/api/v1/runtime/reportPerfEnabled", "{}");
        let mut connection = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let head = "GET /__ai-usage/perf/session-query HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n";
        connection.write_all(head.as_bytes()).unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).unwrap();
        (told, answer)
    };
    let (told, answer) = measured("true");
    assert!(told.ends_with("\r\n\r\ntrue"), "{told}");
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    assert!(answer.contains(r#""identityChecks":0"#), "{answer}");
    // Otherwise it is a page that does not exist.
    let (told, answer) = measured("0");
    assert!(told.ends_with("\r\n\r\nfalse"), "{told}");
    assert!(answer.starts_with("HTTP/1.1 404 Not Found\r\n"), "{answer}");

    let output = server(&home, "3000").env("AI_USAGE_PERF", "yes").output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "AI_USAGE_PERF must be unset, empty, 0, false, 1 or true.\n"
    );
}

#[test]
fn it_does_not_start_on_a_port_that_is_none() {
    let home = TempDir::new().unwrap();
    let output = server(&home, "03000").output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(output.stdout, b"");
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "PORT must be a canonical integer between 1 and 65535.\n"
    );
}

/// A library with one Skill that belongs into two directories. In the place of the lock of the second one is a named pipe,
/// which nobody can take away as abandoned.
fn plant_skills(home: &Path) -> PathBuf {
    let targets = ["first", "second"].map(|name| home.join(name));
    let locks = home.join(".config/ai-usage/skills-projection-locks");
    let skill = home.join("library/skills/write-notes");
    for directory in targets.iter().chain([&locks, &skill]) {
        fs::create_dir_all(directory).unwrap();
    }
    fs::set_permissions(&locks, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        skill.join("SKILL.md"),
        "---\nname: write-notes\ndescription: To write notes\n---\n",
    )
    .unwrap();
    let target = |path: &Path| json!({ "enabled": true, "kind": "native", "path": path, "scope": "system" });
    let [first, second] = &targets;
    let skills = json!({
        "sourceRepoPath": home.join("library"),
        "targets": { "first": target(first), "second": target(second) },
    });
    let settings = json!({ "skills": skills }).to_string();
    fs::write(home.join(".config/ai-usage/config.json"), settings).unwrap();
    let lock = locks.join(format!("{}.lock", sha256_hex(second.to_str().unwrap())));
    assert!(Command::new("mkfifo").arg(&lock).status().unwrap().success());
    lock
}

/// Comes back once somebody who wants the lock looks at the pipe in its place. Only then can it be opened to write.
fn wait_for_a_look(pipe: &Path, longest: Duration) {
    let (says_so, is_seen) = mpsc::channel();
    let pipe = pipe.to_owned();
    // Nobody waits for the thread, as nobody may ever look.
    thread::spawn(move || says_so.send(fs::File::options().write(true).open(pipe).map(drop)));
    is_seen.recv_timeout(longest).unwrap().unwrap();
}

/// Tries this, which has a lock for a while. On a slow machine that may be longer than the server waits for it. A failure
/// after that time says nothing of the server, and then it is tried again, also when something was waited for in vain
/// meanwhile.
fn in_time(attempt: impl Fn()) {
    let begun = Instant::now();
    loop {
        let tried = Instant::now();
        let Err(failure) = catch_unwind(AssertUnwindSafe(&attempt)) else {
            return;
        };
        if tried.elapsed() < OF_A_LOCK || begun.elapsed() > 3 * LONGEST {
            resume_unwind(failure);
        }
    }
}

fn wait_until(mut is_so: impl FnMut() -> bool) {
    let asked = Instant::now();
    while !is_so() {
        assert!(asked.elapsed() < LONGEST, "it does not come");
        sleep(Duration::from_millis(10));
    }
}

/// The links of a Skill are half made when the server is told to stop, and its page has left.
#[test]
fn it_ends_a_change_of_the_skills_before_it_stops() {
    in_time(stop_during_a_change);
}

fn stop_during_a_change() {
    let directory = TempDir::new().unwrap();
    let home = directory.path().canonicalize().unwrap();
    let lock = plant_skills(&home);
    let are_there = || {
        let link = |target| home.join(target).join("write-notes").symlink_metadata().is_ok();
        [link("first"), link("second")]
    };
    let port = free_port();
    let mut running = Running::start(&directory, port);
    let page = asking(port, "/api/v1/skills/reconcileAll", "{}");
    wait_for_a_look(&lock, LONGEST);
    drop(page);
    running.terminate();
    wait_until(|| TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    // It answers nobody any more, and has nothing else to wait for. A server that left the change would be gone by then.
    for _ in 0..20 {
        wait_for_a_look(&lock, OF_A_LOCK);
    }
    assert_eq!(are_there(), [true, false]);
    fs::remove_file(&lock).unwrap();
    wait_until(|| running.0.try_wait().unwrap().is_some());
    assert_eq!(running.end().code(), Some(0));
    assert_eq!(are_there(), [true, true]);
    assert_eq!(fs::read_dir(lock.parent().unwrap()).unwrap().count(), 0);
}
