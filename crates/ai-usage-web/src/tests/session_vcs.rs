//! Queries of a synthetic publication, with the only gh on the server's PATH in a home of its own.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::time::{Duration, Instant};

use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::process::owner::Owner;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use axum::{Extension, Router};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::{AsyncWriteExt as _, DuplexStream, duplex};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt as _;

use super::{Parts, Store, Told, places};
use crate::idle::ClientConnection;
use crate::listener::application;
use crate::services::Services;
use crate::session::PullRequests;

const VCS: &str = "/api/v1/session/vcs";
/// Far longer than a busy machine needs to start a program, and shorter than what the programs here sleep.
const PATIENCE: Duration = Duration::from_secs(60);
/// No lookup may end by itself while a test waits for another reason.
const DEADLINE: Duration = Duration::from_secs(600);

fn golden() -> Value {
    serde_json::from_str(include_str!("../../tests/golden/session-vcs.json")).unwrap()
}

struct Fixture {
    router: Router,
    store: Store,
    told: Told,
    home: TempDir,
    question: String,
    stopping: CancellationToken,
}

impl Fixture {
    /// The program does what this script says.
    fn new(script: &str) -> Self {
        let home = TempDir::new().unwrap();
        fs::write(home.path().join("behaviour"), script).unwrap();
        install(home.path());
        // Not every system has them in `/bin`.
        for name in ["cat", "sleep"] {
            let tool = Environment::of_this_process().find(name).unwrap();
            symlink(tool, home.path().join(name)).unwrap();
        }
        // A file of that name that nobody can start is passed over.
        let first = home.path().join("first");
        fs::create_dir(&first).unwrap();
        fs::write(first.join("gh"), "not executable").unwrap();
        let path = std::env::join_paths([first.as_path(), home.path()]).unwrap();
        let environment = Environment::default()
            .with("PATH", path)
            .with("HOME", home.path())
            .with("LANG", "C")
            .with("LC_ALL", "C")
            .with("XDG_CONFIG_HOME", home.path())
            .with("TZ", "UTC")
            .with("GH_TOKEN", "private")
            .with("GH_CONFIG_DIR", "private")
            .with("OTHER", "private");
        let golden = golden();
        let store = Store::new(&golden, "local");
        let parts = Parts::default();
        let stopping = parts.stopping.clone();
        let told = Told::default();
        let mut services = Services::new(
            places(store.path()),
            parts.configuration,
            parts.engine,
            parts.stopping,
            parts.clock,
            parts.zone,
            parts.announcements,
        )
        .unwrap()
        .telling(told.log());
        services.pull_requests = PullRequests::new(&environment, DEADLINE);
        let router = application(Some(services), None, 3000).layer(Extension(ConnectInfo(ClientConnection::default())));
        Self {
            router,
            store,
            told,
            home,
            question: golden["question"].to_string(),
            stopping,
        }
    }

    fn change(&self, sql: &str) {
        self.store.alter(sql);
    }

    async fn answer(&self, question: &str) -> (StatusCode, Value) {
        let request = Request::post(VCS)
            .header("host", "127.0.0.1:3000")
            .header("content-type", "application/json")
            .body(Body::from(question.to_owned()))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 128 * 1024).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    /// No answer waits for a program to end by itself, not even one that keeps its thread.
    async fn unavailable(&self, reason: &str) {
        let asked = Instant::now();
        let answer = timeout(PATIENCE, self.answer(&self.question)).await;
        assert!(asked.elapsed() < PATIENCE);
        let (status, body) = answer.unwrap();
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, json!({"status":"unavailable","reason":reason}));
    }

    /// Returns once this many programs told what they started. A clock of Tokio that stands still does not leap before
    /// that, since a thread is busy.
    async fn started(&self, count: usize) -> Vec<Owner> {
        let file = self.home.path().join("pids");
        let waiting = tokio::task::spawn_blocking(move || {
            let began = Instant::now();
            loop {
                let text = fs::read_to_string(&file).unwrap_or_default();
                if text.lines().count() == count {
                    let pids = text.split_whitespace().map(|pid| pid.parse().unwrap());
                    return pids.map(|pid| Owner { pid, start: None }).collect();
                }
                assert!(began.elapsed() < PATIENCE, "{count} programs did not start: {text}");
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        waiting.await.unwrap()
    }
}

/// Puts the stand-in for `gh` into a directory of the `PATH`.
fn install(directory: &Path) {
    let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs/gh");
    symlink(program, directory.join("gh")).unwrap();
}

#[tokio::test]
async fn the_typescript_answers_and_refusals() {
    let golden = golden();
    let fixture = Fixture::new(
        r#"echo private >&2
        echo called > "$HOME/called"
        cat "$HOME/output""#,
    );
    let called = fixture.home.path().join("called");
    let database = rusqlite::Connection::open(fixture.store.path()).unwrap();
    let original: String = database
        .query_row("SELECT source_row_json FROM served_report_rows", [], |row| row.get(0))
        .unwrap();
    for case in golden["exchanges"].as_array().unwrap() {
        let name = &case["name"];
        let mut output = case["stdout"].as_str().unwrap_or("[]").to_owned();
        if let Some(bytes) = case["bytes"].as_u64() {
            output.extend(std::iter::repeat_n(' ', usize::try_from(bytes).unwrap() - output.len()));
        }
        fs::write(fixture.home.path().join("output"), output).unwrap();
        if let Some(change) = case["change"].as_str() {
            fixture.change(change);
        }
        let question = case.get("input").unwrap_or(&golden["question"]).to_string();
        let (status, body) = fixture.answer(&question).await;
        assert_eq!(status.as_u16(), case["status"], "{name}: {body}");
        assert_eq!(body, case["answer"], "{name}");
        fixture.told.assert(VCS, case, name.as_str().unwrap());
        assert_eq!(
            called.exists(),
            case.get("stdout").is_some() || case.get("bytes").is_some(),
            "{name}"
        );
        if called.exists() {
            fs::remove_file(&called).unwrap();
        }
        if case.get("change").is_some() {
            database
                .execute(
                    "UPDATE served_report_rows SET source_row_json = ?, source_authority = 'local-observed'",
                    [&original],
                )
                .unwrap();
        }
    }
}

#[tokio::test]
async fn the_last_recorded_branch_is_one_argument_even_when_it_looks_like_options() {
    let fixture = Fixture::new(
        r#"printf '%s\n' "$@" > "$HOME/arguments"
        /usr/bin/env > "$HOME/environment"
        echo '[]'"#,
    );
    let home = fixture.home.path();
    for branch in ["--web", "-R autre/depot", "$(echo injected)"] {
        fixture.change(&format!("UPDATE served_report_rows SET source_row_json = json_set(source_row_json, '$.source.vcs.branches[1].name', '{branch}')"));
        fixture.unavailable("not-found").await;
        assert_eq!(
            fs::read_to_string(home.join("arguments")).unwrap(),
            format!(
                "pr\nlist\n--repo\nfixture/project\n--head\n{branch}\n--state\nall\n--limit\n16\n--json\nnumber,url\n"
            )
        );
    }
    let environment = fs::read_to_string(home.join("environment")).unwrap();
    let home = home.display();
    for variable in [
        "TZ=UTC",
        "LC_ALL=C",
        "LANG=C",
        &format!("HOME={home}"),
        &format!("XDG_CONFIG_HOME={home}"),
        &format!("PATH={home}/first:{home}"),
    ] {
        assert!(environment.lines().any(|line| line == variable), "{variable}");
    }
    assert!(!environment.lines().any(|line| line.ends_with("=private")));
}

#[tokio::test]
async fn the_first_executable_on_the_path_wins() {
    let fixture = Fixture::new(r#"case "$0" in */first/gh) echo '[]' ;; *) exit 1 ;; esac"#);
    fixture.unavailable("resolver-unavailable").await;
    let first = fixture.home.path().join("first");
    fs::remove_file(first.join("gh")).unwrap();
    install(&first);
    fixture.unavailable("not-found").await;
}

#[tokio::test]
async fn neither_failed_output_nor_diagnostics_reach_the_page_or_log() {
    let fixture = Fixture::new("echo private-output; echo private-error >&2; exit 1");
    fixture.unavailable("resolver-unavailable").await;
    assert!(!json!(fixture.told.take()).to_string().contains("private-"));
    fs::write(fixture.home.path().join("behaviour"), r"printf '\377[]'").unwrap();
    fixture.unavailable("resolver-unavailable").await;
    fs::remove_file(fixture.home.path().join("gh")).unwrap();
    fixture.unavailable("resolver-unavailable").await;
}

// The intermediate process spawns a grandchild, leaving both pipes open.
const FAMILY: &str = r#"
    /bin/sh -c 'sleep 120 & echo "$$ $!" >> "$HOME/pids"; wait' &
    wait"#;

async fn gone(processes: &[Owner]) {
    timeout(PATIENCE, async {
        while processes.iter().any(Owner::is_live) {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn the_deadline_stops_the_whole_group() {
    let fixture = Fixture::new(FAMILY);
    // The clock stands still until the whole group is there, then it leaps to the deadline.
    tokio::time::pause();
    let (began, asked) = (Instant::now(), tokio::time::Instant::now());
    let ((status, body), descendants) = tokio::join!(fixture.answer(&fixture.question), fixture.started(1));
    // The deadline is all that was waited for: the group gets no time after it, and nobody waited for it to end by itself.
    assert!((DEADLINE..DEADLINE + PATIENCE).contains(&asked.elapsed()));
    assert!(began.elapsed() < PATIENCE);
    tokio::time::resume();
    let expected = &golden()["timedOut"];
    assert_eq!(status.as_u16(), expected["status"]);
    assert_eq!(body, expected["answer"]);
    assert_eq!(body["reason"], "timed-out");
    assert_eq!(descendants.len(), 2);
    gone(&descendants).await;
}

#[tokio::test]
async fn a_child_that_ends_with_the_output_still_open_leaves_no_descendants() {
    let script = r#"/bin/sh -c 'sleep 120 & echo "$!" >> "$HOME/pids"'
        echo '[]'"#;
    let fixture = Fixture::new(script);
    fixture.unavailable("resolver-unavailable").await;
    gone(&fixture.started(1).await).await;
}

/// Let Axum observe the page closing its HTTP connection while it waits for an answer.
pub(super) struct OnePage(Option<DuplexStream>);

impl OnePage {
    /// A page that asks this server and leaves when what this gives back is gone.
    pub(super) async fn asking(router: &Router, path: &str, question: &str) -> DuplexStream {
        let (mut client, stream) = duplex(4096);
        let service = router.clone().into_make_service();
        tokio::spawn(axum::serve(Self(Some(stream)), service).into_future());
        let request = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:3000\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{question}",
            question.len()
        );
        client.write_all(request.as_bytes()).await.unwrap();
        client
    }
}

impl axum::serve::Listener for OnePage {
    type Io = DuplexStream;
    type Addr = ();

    async fn accept(&mut self) -> (Self::Io, ()) {
        match self.0.take() {
            Some(stream) => (stream, ()),
            None => std::future::pending().await,
        }
    }

    fn local_addr(&self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn leaving_the_page_stops_the_group_and_gives_its_place_to_a_page_that_waits() {
    let fixture = Fixture::new(FAMILY);
    let mut pages = Vec::new();
    for _ in 0..4 {
        pages.push(OnePage::asking(&fixture.router, VCS, &fixture.question).await);
    }
    let descendants = fixture.started(4).await;
    assert_eq!(descendants.len(), 8);
    // A shell reads its script as it goes, so the four that run keep theirs.
    let next = fixture.home.path().join("next");
    fs::write(&next, r#"echo called >> "$HOME/called"; echo '[]'"#).unwrap();
    fs::rename(&next, fixture.home.path().join("behaviour")).unwrap();
    let called = fixture.home.path().join("called");
    let mut fifth = Box::pin(fixture.unavailable("not-found"));
    assert!(timeout(Duration::from_millis(100), &mut fifth).await.is_err());
    assert!(!called.exists());
    drop(pages.pop());
    fifth.await;
    assert_eq!(fs::read_to_string(called).unwrap(), "called\n");
    drop(pages);
    gone(&descendants).await;
}

#[tokio::test]
async fn a_server_that_stops_ends_the_group() {
    let fixture = Fixture::new(FAMILY);
    let stop = async {
        let descendants = fixture.started(1).await;
        fixture.stopping.cancel();
        gone(&descendants).await;
    };
    tokio::join!(fixture.unavailable("resolver-unavailable"), stop);
}

#[tokio::test]
async fn the_same_row_stops_authorizing_a_lookup_when_its_revision_expires() {
    let fixture = Fixture::new(r#"echo called > "$HOME/called"; echo '[]'"#);
    fixture.change("DELETE FROM served_report_current");
    fixture.unavailable("not-found").await;
    let called = fixture.home.path().join("called");
    fs::remove_file(&called).unwrap();
    fixture.change("UPDATE served_report_revisions SET expires_at = published_at");
    fixture.unavailable("provenance-unavailable").await;
    assert!(!called.exists());
}

#[tokio::test]
async fn a_successful_exit_also_ends_a_descendant_that_closed_its_pipes() {
    let fixture = Fixture::new(
        r#"{ : > "$HOME/closed"; exec sleep 120; } >/dev/null 2>&1 &
        echo "$!" > "$HOME/pids"
        while ! [ -e "$HOME/closed" ]; do sleep 0.01; done
        echo '[]'"#,
    );
    fixture.unavailable("not-found").await;
    gone(&fixture.started(1).await).await;
}
