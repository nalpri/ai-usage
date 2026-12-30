//! Commands against the same home and jobs as the TypeScript service.

#[path = "../../tests/delegated/mod.rs"]
mod delegated;
mod jobs;
mod reference;

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use ai_usage_config::files::ConfigFiles;
use ai_usage_control::command::Command;
use ai_usage_control::completion::Completion;
use ai_usage_control::document::Document;
use ai_usage_control::envelope::{Cancellation, CommandRequest};
use ai_usage_control::error::ErrorCode;
use ai_usage_control::identity::{CommandId, InstanceId};
use ai_usage_control::status::Readiness;
use ai_usage_domain::json_input;
use ai_usage_platform::event_log::{Cause, EventLog};
use ai_usage_platform::process::environment::Environment;
use rusqlite::Connection;
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::commands::tests::{board, clock};
use crate::commands::{Commands, Queue};
use crate::executor::Executor;
use crate::handed_files::tests::no_files;
use crate::kept_exports::KeptExports;
use crate::merges::Merges;
use crate::own_machine::OwnMachine;
use crate::publication::demand::Publications;
use crate::reviews::Reviews;
use crate::runs::Runs;
use crate::schedule::state::State;
use crate::schedule::{Collecting, Schedule, Setup};

const MINUTE: Duration = Duration::from_secs(60);

struct Home {
    _place: tempfile::TempDir,
    files: ConfigFiles,
    store: Store,
    writer: ConfigurationWriter,
}

impl Home {
    async fn new() -> Self {
        let place = tempfile::tempdir().unwrap();
        let files = ConfigFiles::new(place.path(), place.path());
        fs::create_dir_all(files.home_config().parent().unwrap()).unwrap();
        let store = Store::open(place.path().join("store/usage.sqlite"), clock())
            .await
            .unwrap();
        // The age of a lock is measured against the file system's clock.
        let writer = ConfigurationWriter::new(Clock::from_environment().unwrap(), files.clone());
        Self {
            _place: place,
            files,
            store,
            writer,
        }
    }

    fn revision(&self) -> String {
        policy_revision(self.files.read_home().unwrap().document())
    }

    async fn send(&self, command: &Command, log: &mut Vec<String>) -> Outcome {
        let report = |line| log.push(line);
        if let Command::RecordDelegationEvaluation {
            author,
            author_label,
            evaluation,
            job_id,
        } = command
        {
            let judgment = Judgment {
                author: *author,
                author_label: author_label.as_deref(),
                evaluation,
                job_id,
            };
            return evaluate(judgment, &self.store, clock(), report).await;
        }
        let Command::UpdateDelegationConfig {
            delegation,
            executors,
            expected_revision,
            review_targets,
        } = command.clone()
        else {
            panic!("the reference sends no other command");
        };
        let change = Change {
            delegation: delegation.map(Value::Object),
            executors,
            expected_revision,
            review_targets,
        };
        change_rules(change, &self.store, &self.writer, "engine-machine".to_owned(), report).await
    }

    fn update(&self) -> Command {
        Command::read(&json!({
            "command": "update-delegation-config", "expectedRevision": self.revision(), "reviewTargets": []
        }))
        .unwrap()
    }
}

fn reference() -> Value {
    // Read names in commands and issues as the Rust page sees them. The file texts keep their escapes.
    json_input::from_str_apart(include_str!("../../tests/golden/delegation-settings.json")).unwrap()
}

fn rows(db: &Connection, ids: &[String]) -> Vec<Value> {
    let mut statement = db
        .prepare("SELECT * FROM delegation_evaluations ORDER BY rowid")
        .unwrap();
    let mut read = statement.query([]).unwrap();
    let mut rows = Vec::new();
    while let Some(row) = read.next().unwrap() {
        let mut value = json!({});
        for name in row.as_ref().column_names() {
            value[name] = json!(row.get::<_, Option<String>>(name).unwrap());
        }
        let index = ids.iter().position(|id| value["evaluation_id"] == *id).unwrap();
        value["evaluation_id"] = json!(index + 1);
        rows.push(value);
    }
    rows
}

#[tokio::test]
async fn the_service_answers_writes_and_reports_as_in_typescript() {
    let home = Home::new().await;
    let suite = reference();
    let db = Connection::open(home.store.database()).unwrap();
    for job in suite["jobs"].as_array().unwrap() {
        db.execute(suite["seed"].as_str().unwrap(), [job.as_str().unwrap()])
            .unwrap();
    }
    let mut ids = Vec::new();
    for (index, step) in suite["steps"].as_array().unwrap().iter().enumerate() {
        let before = step["before"].as_str().unwrap();
        fs::write(home.files.home_config(), before).unwrap();
        let mut expected = step["completion"].clone();
        let mut lines = step["log"].clone();
        let mut input = step["command"].clone();
        if let Some(section) = step["edited"].as_str() {
            let config = home.files.read_home().unwrap();
            let document = config.document();
            let mut value = if section == "delegation" {
                document[section].clone()
            } else {
                document["routing"][section].clone()
            };
            let entries = if section == "delegation" {
                &mut value["routes"]
            } else {
                &mut value
            };
            let field = if section == "executors" {
                "accountScope"
            } else {
                "label"
            };
            entries[1][field] = json!("Changed");
            assert_eq!(input[section], value);
            input[section] = value;
        }
        let cut = has_cut_name(before);
        if cut && expected["output"]["result"] != "revision-conflict" {
            input["expectedRevision"] = json!(home.revision());
        }
        let command = Command::read(&input).unwrap();
        let mut log = Vec::new();
        let outcome = home.send(&command, &mut log).await;
        assert_eq!(
            fs::read_to_string(home.files.home_config()).unwrap(),
            step["after"],
            "step {index}"
        );
        if step["completion"].is_null() {
            let Err(CommandFailure::ConfigurationRefused(cause)) = outcome else {
                panic!("expected a configuration failure at step {index}");
            };
            assert_eq!(json!(cause)["operation"], step["operation"]);
        } else {
            let completion = Completion {
                command: command.name(),
                command_id: CommandId::parse(&format!("command-{index}")).unwrap(),
                completed_at: ai_usage_control::identity::Instant::now(&clock()),
                outcome: Ok(outcome.unwrap()),
            };
            let mut answer: Value = serde_json::from_str(&completion.to_json().unwrap()).unwrap();
            let output = &mut answer["output"];
            if let Some(id) = output["evaluationId"].as_str() {
                uuid::Uuid::try_parse(id).unwrap();
                ids.push(id.to_owned());
                output["evaluationId"] = json!(ids.len());
            }
            if let Some(revision) = output["revision"].as_str() {
                assert_eq!(revision, home.revision());
                if cut {
                    let original = &mut expected["output"]["revision"];
                    for line in lines.as_array_mut().unwrap() {
                        *line = json!(line.as_str().unwrap().replace(original.as_str().unwrap(), revision));
                    }
                    *original = json!(revision);
                }
            }
            assert_eq!(answer, expected, "step {index}");
        }
        assert_eq!(json!(log), lines, "step {index}");
        let kept = rows(&db, &ids);
        assert_eq!(json!(kept.len()), step["count"]);
        assert_eq!(kept, suite["rows"].as_array().unwrap()[..kept.len()], "step {index}");
    }
    drop(db);
    home.store.close().await.unwrap();
}

/// Only these names affect the revision. A half elsewhere in the file changes no expectation.
fn has_cut_name(text: &str) -> bool {
    if !json_input::has_half(text) {
        return false;
    }
    let stored: Value = json_input::from_str(text).unwrap();
    let apart: Value = json_input::from_str_apart(text).unwrap();
    ["routing", "delegation"]
        .iter()
        .any(|name| stored[*name] != apart[*name])
}

#[test]
fn the_file_writer_keeps_a_cut_member_name_in_a_list_sent_back_by_the_page() {
    let place = tempfile::tempdir().unwrap();
    let files = ConfigFiles::new(place.path(), place.path());
    let path = files.home_config();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let draft = &reference()["draft"];
    fs::write(&path, draft["before"].as_str().unwrap()).unwrap();
    let mut entries = files.read_home().unwrap().routing.unwrap().executors;
    entries[1]["accountScope"] = json!("Changed");
    files
        .update_home(&clock(), |home| {
            home.set_routing(Some(entries), None);
            Ok::<_, ()>(())
        })
        .unwrap();
    assert_eq!(fs::read_to_string(path).unwrap(), draft["after"]);
}

#[tokio::test]
async fn two_pages_saving_together_get_the_same_new_revision() {
    let home = Home::new().await;
    let first = home.update();
    let second = Command::read(&json!({
        "command": "update-delegation-config", "expectedRevision": home.revision(), "delegation": {}
    }))
    .unwrap();
    let (mut one, mut two) = (Vec::new(), Vec::new());
    let answers = tokio::join!(home.send(&first, &mut one), home.send(&second, &mut two));
    let current = home.revision();
    let results = [answers.0, answers.1].map(|answer| {
        let Output::DelegationConfig { revision, result, .. } = answer.unwrap() else {
            panic!()
        };
        assert_eq!(revision, current);
        result
    });
    assert!(results.contains(&ConfigurationWrite::Written));
    assert!(results.contains(&ConfigurationWrite::RevisionConflict));
    home.store.close().await.unwrap();
}

#[tokio::test]
async fn the_revision_is_read_after_another_program_releases_the_file() {
    let home = Home::new().await;
    let command = home.update();
    let path = home.files.home_config();
    let lock = path.with_extension("json.lock");
    fs::write(&lock, "held").unwrap();
    let mut log = Vec::new();
    let saving = home.send(&command, &mut log);
    let release = async {
        // Each waiting writer prepares the lock under its own name before it can take it.
        while !fs::read_dir(path.parent().unwrap())
            .unwrap()
            .any(|entry| entry.unwrap().path().extension().is_some_and(|ext| ext == "tmp"))
        {
            tokio::task::yield_now().await;
        }
        fs::write(&path, r#"{"delegation":{"rules":[]}}"#).unwrap();
        fs::remove_file(lock).unwrap();
    };
    let (answer, ()) = tokio::time::timeout(MINUTE, async { tokio::join!(saving, release) })
        .await
        .unwrap();
    assert!(
        matches!(answer, Ok(Output::DelegationConfig { result: ConfigurationWrite::RevisionConflict, revision, .. }) if revision == home.revision())
    );
    assert_eq!(fs::read_to_string(path).unwrap(), r#"{"delegation":{"rules":[]}}"#);
    home.store.close().await.unwrap();
}

async fn fails_without_telling_the_file(home: &Home, command: &Command, operation: &'static str) {
    let mut log = Vec::new();
    let answer = tokio::time::timeout(MINUTE, home.send(command, &mut log))
        .await
        .unwrap();
    let cause = Cause::new("LocalHistoryError").with_operation(operation);
    assert_eq!(answer, Err(CommandFailure::ConfigurationRefused(cause)));
    assert!(log.is_empty());
}

#[tokio::test]
async fn an_unreadable_file_and_an_unwritable_home_fail_without_a_report() {
    let home = Home::new().await;
    let command = home.update();
    let path = home.files.home_config();
    let private = b"private\xff";
    fs::write(&path, private).unwrap();
    fails_without_telling_the_file(&home, &command, "readText").await;
    assert_eq!(fs::read(&path).unwrap(), private);
    fs::remove_file(&path).unwrap();
    let directory = path.parent().unwrap();
    fs::remove_dir(directory).unwrap();
    fs::write(directory, private).unwrap();
    fails_without_telling_the_file(&home, &command, "updateAiUsageConfig").await;
    assert_eq!(fs::read(directory).unwrap(), private);
    home.store.close().await.unwrap();
}

#[tokio::test]
async fn a_valid_change_can_still_fail_when_the_file_is_replaced() {
    let home = Home::new().await;
    let path = home.files.home_config();
    fs::write(&path, "{}").unwrap();
    let change = Change {
        delegation: Some(json!({})),
        executors: None,
        expected_revision: home.revision(),
        review_targets: None,
    };
    let file = path.clone();
    let answer = home
        .writer
        .update_delegation(&home.store, move |draft| {
            change.apply(draft, "engine-machine")?;
            // The file had one name when read. Now it cannot be replaced safely.
            fs::hard_link(&file, file.with_extension("other")).unwrap();
            Ok::<_, (String, Vec<ConfigurationIssue>)>(())
        })
        .await;
    assert!(matches!(
        answer,
        Err(crate::configuration::ConfigurationError::NotChanged(_))
    ));
    assert_eq!(fs::read_to_string(path).unwrap(), "{}");
    home.store.close().await.unwrap();
}

#[tokio::test]
async fn a_lock_that_stays_with_another_writer_is_left_alone() {
    let home = Home::new().await;
    let command = home.update();
    let path = home.files.home_config();
    let lock = path.with_extension("json.lock");
    fs::write(&lock, "held").unwrap();
    fails_without_telling_the_file(&home, &command, "updateAiUsageConfig").await;
    assert!(!path.exists());
    assert_eq!(fs::read_to_string(lock).unwrap(), "held");
    home.store.close().await.unwrap();
}

async fn executor(home: &Home, commands: &Commands) -> Executor {
    let clock = clock();
    let state = State::new(
        InstanceId::parse("engine-one").unwrap(),
        &Default::default(),
        Publications::after_a_start(),
        clock.now(),
    );
    let halting = CancellationToken::new();
    let (schedule, _task) = Schedule::start(Setup {
        clock,
        closing: commands.closing(),
        collecting: Collecting::OnDemand,
        log: EventLog::none(),
        publish: Box::new(|_| panic!("neither command publishes")),
        slept: Box::new(|| Duration::ZERO),
        sources: Vec::new(),
        state,
        stopping: halting.clone(),
        tell: Box::new(|_| ()),
    })
    .await;
    fs::write(home.files.machine_file(), reference()["machine"].to_string()).unwrap();
    let machine = OwnMachine::new(home.files.read_machine().unwrap().unwrap());
    let files = no_files();
    let store = home.store.clone();
    // Neither command starts a client, and there is none to find.
    let host = Arc::new(Host {
        clock,
        environment: Environment::default(),
        files: home.files.clone(),
        jobs: Runs::default(),
        machine: machine.clone(),
        report: Box::new(|_| ()),
        store: store.clone(),
    });
    Executor {
        board: board(),
        clock,
        configuration: ConfigurationWriter::new(clock, home.files.clone()),
        delegations: Arc::new(Delegations::new(Arc::clone(&host), home.files.installation())),
        exports: KeptExports::of(home.files.installation()),
        merges: Merges {
            clock,
            database: store.database().to_owned(),
            files: Arc::clone(&files),
            machine: machine.clone(),
            store: store.clone(),
        },
        files,
        machine,
        store,
        log: EventLog::none(),
        reviews: Arc::new(Reviews::new(host)),
        schedule,
        halting,
    }
}

fn verification() -> Command {
    Command::read(&json!({
        "command": "record-delegation-evaluation", "author":"calling-model", "authorLabel":null,
        "jobId":"finished", "evaluation":{"kind":"verification","verdict":"confirmed"}
    }))
    .unwrap()
}

#[tokio::test]
async fn a_store_that_cannot_keep_the_evaluation_reports_no_success() {
    let home = Home::new().await;
    let db = Connection::open(home.store.database()).unwrap();
    db.execute(reference()["seed"].as_str().unwrap(), ["finished"]).unwrap();
    db.execute_batch(
        "CREATE TRIGGER refused BEFORE INSERT ON delegation_evaluations
         BEGIN SELECT RAISE(ABORT, 'private'); END",
    )
    .unwrap();
    let mut log = Vec::new();
    let answer = home.send(&verification(), &mut log).await;
    assert!(matches!(answer, Err(CommandFailure::NotStored(_))));
    assert!(log.is_empty());
    assert!(rows(&db, &[]).is_empty());
    drop(db);
    home.store.close().await.unwrap();
}

/// Hold an earlier write while the engine takes the command, cancels the next one and begins shutdown.
#[tokio::test]
async fn both_commands_wait_their_turn_and_finish_even_during_shutdown() {
    for evaluate in [false, true] {
        let home = Home::new().await;
        let db = Connection::open(home.store.database()).unwrap();
        db.execute(reference()["seed"].as_str().unwrap(), ["finished"]).unwrap();
        let board = board();
        let commands = Arc::new(Commands::new(Arc::clone(&board), clock(), no_files()));
        let executor = Arc::new(executor(&home, &commands).await);
        let mut pair = [verification(), home.update()];
        if !evaluate {
            pair.reverse();
        }
        let [first, second] = pair;
        let id = CommandId::parse("first").unwrap();
        let request = CommandRequest {
            command_id: id.clone(),
            command: first,
        };
        for readiness in [Readiness::Starting, Readiness::Stopping] {
            board.is_now(readiness);
            assert_eq!(commands.admit(request.clone()).unwrap_err().code, ErrorCode::EngineBusy);
        }
        board.is_now(Readiness::Ready);
        let (release, held) = std::sync::mpsc::channel();
        let mut earlier = std::pin::pin!(home.store.write(move |_| {
            held.recv_timeout(MINUTE).unwrap();
            Ok(())
        }));
        assert!(futures_util::poll!(&mut earlier).is_pending());
        let mut running = std::pin::pin!(commands.run(request));
        assert!(futures_util::poll!(&mut running).is_pending());
        let queued = CommandRequest {
            command_id: CommandId::parse("next").unwrap(),
            command: second,
        };
        let mut waiting = std::pin::pin!(commands.run(queued));
        assert!(futures_util::poll!(&mut waiting).is_pending());
        let mut serving = std::pin::pin!(Arc::clone(&executor).serve(Arc::clone(&commands), Queue::Ordinary));
        assert!(futures_util::poll!(&mut serving).is_pending());
        assert_eq!(commands.cancel(&id), Cancellation::Finishing);
        commands.close();
        assert_eq!(waiting.await.unwrap().outcome.unwrap_err().code, ErrorCode::Aborted);
        assert!(futures_util::poll!(&mut running).is_pending());
        assert!(futures_util::poll!(std::pin::pin!(commands.settled())).is_pending());
        assert!(!home.files.home_config().exists());
        release.send(()).unwrap();
        tokio::time::timeout(MINUTE, serving).await.unwrap();
        earlier.await.unwrap();
        let answer = running.await.unwrap().outcome.unwrap();
        if evaluate {
            assert!(matches!(
                answer,
                Output::DelegationEvaluation {
                    evaluation_id: Some(_),
                    ..
                }
            ));
        } else {
            assert!(matches!(
                answer,
                Output::DelegationConfig {
                    result: ConfigurationWrite::Written,
                    ..
                }
            ));
        }
        assert_eq!(home.files.home_config().exists(), !evaluate);
        let count: usize = db
            .query_row("SELECT COUNT(*) FROM delegation_evaluations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, usize::from(evaluate));
        executor.halting.cancel();
        drop(db);
        home.store.close().await.unwrap();
    }
}
