//! The source beside the one of the TypeScript engine, which `golden/jira-issues.jsonl` of the store tells of: what a run
//! asks `acli`, what it says of itself, and what it leaves in the store.

#[path = "../../../../ai-usage-store-writer/tests/older_stores/mod.rs"]
mod older_stores;
#[path = "../../../../ai-usage-store-writer/tests/work_cases/mod.rs"]
mod work_cases;

use std::fs::{self, Permissions};
use std::os::unix::fs::{PermissionsExt as _, symlink};
use std::path::Path;
use std::sync::Arc;

use ai_usage_config::files::ConfigFiles;
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_sources::quota::QuotaHost;
use ai_usage_store_writer::StoreWriter;
use jiff::Timestamp;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::runtime::Builder;

use super::{JiraIssues, SOURCE};
use crate::own_machine::OwnMachine;
use crate::sources::desktop_targets::LookedAt;
use crate::sources::fixture::run_of;
use crate::sources::{Host, RunFailure, RunResult, Source as _};
use crate::store::Store;
use older_stores::contents_of;
use work_cases::{agree, agree_at_random_on};

#[derive(Deserialize)]
struct Facts {
    /// What the other source asked `acli`, in this order, and what it heard.
    heard: Vec<Heard>,
    now: Timestamp,
}

#[derive(Deserialize)]
struct Heard {
    question: String,
    code: i32,
    text: String,
}

impl Heard {
    /// The file with this answer. The questions about changes are each about other issues, and the first one names it.
    fn file(&self) -> String {
        match self.question.split_once(" key IN (") {
            Some((name, issues)) => format!("{name}.{}", issues.split([',', ')']).next().unwrap()),
            None => self.question.clone(),
        }
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
    fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
}

/// Runs the source on the store of a case. A program in the place of `acli` gives the answers that the other one heard.
fn follow_up(_: &mut StoreWriter, path: &Path, facts: &Facts) -> Value {
    let place = tempfile::tempdir().unwrap();
    let programs = place.path().join("programs");
    fs::create_dir(&programs).unwrap();
    let acli = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/programs/acli");
    symlink(acli, programs.join("acli")).unwrap();
    for heard in &facts.heard {
        let file = heard.file();
        write(&programs.join(&file), &format!("{}\n", heard.text));
        write(&programs.join(format!("{file}.code")), &format!("{}\n", heard.code));
    }
    let files = ConfigFiles::new(place.path(), place.path());
    write(&files.machine_file(), r#"{ "id": "desk", "label": "Desk" }"#);
    write(
        &files.home_config(),
        r#"{ "jira": { "handedOffStatuses": ["In review"] } }"#,
    );
    let clock = Clock::frozen(facts.now);
    let running = async {
        let host = Host {
            clock,
            home: place.path().to_owned(),
            machine: OwnMachine::new(files.ensure_machine(&clock).unwrap()),
            files,
            quota: QuotaHost {
                environment: Environment::from_iter([("PATH", programs.clone())]),
                empty_directory: place.path().to_owned(),
            },
            store: Store::open(path.to_owned(), clock).await.unwrap(),
        };
        let (run, _progress) = run_of(SOURCE);
        let source = Arc::new(JiraIssues::new(Arc::new(host), LookedAt::default()));
        source.run(run).await
    };
    let ran = Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(running);

    // Several are asked at once.
    let asked = fs::read_to_string(programs.join("asked")).unwrap_or_default();
    let mut asked: Vec<&str> = asked.lines().collect();
    let mut expected: Vec<&str> = facts.heard.iter().map(|heard| &*heard.question).collect();
    asked.sort_unstable();
    expected.sort_unstable();
    assert_eq!(asked, expected);

    let mut answer = said(ran);
    answer["record"] = json!(contents_of(path).rows.remove("work_fact_run_state").unwrap_or_default());
    let store = Connection::open(path).unwrap();
    store.execute("DELETE FROM work_fact_run_state", []).unwrap();
    answer
}

/// What a run says of itself, as the other source says it.
fn said(ran: RunResult) -> Value {
    let report = match ran {
        Ok(report) => report,
        Err(RunFailure::Failed(cause)) => {
            let cause = serde_json::to_value(cause).unwrap();
            return json!({ "failure": cause["code"], "operation": cause["operation"] });
        }
        Err(failure) => unreachable!("{failure:?}"),
    };
    let mut said = json!({
        "changed": report.has_changed,
        "inputCount": report.input_count,
        "outputCount": report.output_count,
        "warnings": report.warnings,
    });
    if report.continues_soon {
        said["continueSoon"] = json!(true);
    }
    said
}

/// Whether a program can answer that. It would take minutes to be too late for one, and it does nothing else meanwhile.
fn is_told_by_a_program(case: &str) -> bool {
    !case.contains(r#""fails":"#) && !case.contains(r#""meanwhile":""#)
}

#[test]
fn a_run_does_what_the_typescript_source_does() {
    let cases = include_str!("../../../../ai-usage-store-writer/tests/golden/jira-issues.jsonl").lines();
    let cases = cases.filter(|case| is_told_by_a_program(case)).map(str::to_owned);
    let met = agree(cases, follow_up);
    assert!(met["cases"] > 20, "{met:?}");
}

#[test]
#[ignore = "needs the dependencies of the TypeScript application"]
fn other_runs_do_what_the_typescript_source_does() {
    let told = |case: String| is_told_by_a_program(&case).then_some(case);
    agree_at_random_on("jira-issues.js", told, follow_up);
}
