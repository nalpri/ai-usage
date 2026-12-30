//! The steps of `tests/golden/delegation-jobs.json`, as the services of the TypeScript engine have taken them, each scene
//! on a machine of its own: what is answered, what is told, what is stored, whose private directories are left, and what
//! the clients are given to do. `delegation-digests.json` has the digests of requests that cannot be read, which no path
//! makes another one on each machine.

use std::os::unix::fs::symlink;
use std::path::PathBuf;

use ai_usage_control::source_control::SourceEntry;
use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::json_input::ExactJson;
use ai_usage_store_writer::executors::record_observations;
use ai_usage_store_writer::quota::{QuotaBatch, QuotaItem, import_batch};

use super::delegated::{Names, TABLES, rows};
use super::*;
use crate::reviews::tests::reviewed::git;
use crate::reviews::tests::{CLIENTS, Fixture, NOW, has_gone_by, is_patient, within};

struct Stage {
    /// The last one is there now. Those before it have died, but what they had started is still followed.
    engines: Vec<Arc<Delegations>>,
    fixture: Fixture,
    /// Each row as it was found last.
    kept: [Vec<Map<String, Value>>; TABLES.len()],
    names: Names,
    root: PathBuf,
}

impl Stage {
    async fn new() -> Self {
        let fixture = Fixture::unseen(ExecutorHarness::ClaudeCode).await;
        let root = fixture.home.parent().unwrap().to_owned();
        // One script stands for both clients, and the scenes bring their own session.
        let codex = root.join("bin/codex");
        fs::remove_file(&codex).unwrap();
        symlink(format!("{CLIENTS}/client"), codex).unwrap();
        fixture.change_rows("DELETE FROM claude_desktop_sessions");
        fs::create_dir(root.join("state")).unwrap();
        let mut stage = Self {
            engines: Vec::new(),
            fixture,
            kept: Default::default(),
            names: Names::new(&root),
            root,
        };
        stage.begins(&json!({}));
        stage
    }

    fn begins(&mut self, limits: &Value) {
        let host = Arc::new(self.fixture.host());
        let mut engine = Delegations::new(host, &self.root.join("state"));
        is_patient(&mut engine.limits);
        if let Some(timeout) = limits["timeoutMs"].as_u64() {
            engine.limits.timeout = Duration::from_millis(timeout);
        }
        self.engines.push(Arc::new(engine));
    }

    fn engine(&self) -> &Arc<Delegations> {
        self.engines.last().unwrap()
    }

    /// Does what the step says. Gives what it was answered, if it was, or that it failed.
    async fn takes(&mut self, step: &Value) -> Result<Option<Output>, CommandFailure> {
        let text = |name: &str| step[name].as_str().map(|text| self.names.real(text));
        if let Some(file) = text("lets") {
            self.fixture.lets(&file);
        }
        if step["command"].is_object() {
            let answer = self.command(step).await;
            if step["untilTheEnd"] == true {
                self.settles().await;
            }
            return answer.map(Some);
        }
        if step["begins"].is_object() {
            self.begins(&step["begins"]);
        } else if step["recovers"] == true {
            self.engine().recover().await?;
        } else if step["stops"] == true {
            self.engine().shut_down().await?;
        } else if let Some(state) = text("awaits") {
            within(&state, async || {
                let jobs = rows(self.fixture.store.database(), TABLES[0]);
                jobs.iter().any(|job| job["state"] == *state).then_some(())
            })
            .await;
        } else if step["ends"] == true {
            self.settles().await;
        } else if let Some(statement) = text("sql") {
            self.fixture.change_rows(&statement);
        } else if let Some(name) = text("removes") {
            fs::remove_file(self.root.join(name)).unwrap();
        } else if let Some(arguments) = step["git"].as_array() {
            let arguments: Vec<&str> = arguments.iter().map(|argument| argument.as_str().unwrap()).collect();
            git(&self.fixture.checkout, &arguments);
        } else if let Some(files) = step["places"].as_object() {
            for (name, text) in files {
                let text = self.names.real(text.as_str().unwrap()).replace("<clients>", CLIENTS);
                fs::write(self.root.join(name), text).unwrap();
            }
        } else if step["sees"].is_object() {
            let seen = observation(&step["sees"]);
            let import = move |writer: &mut StoreWriter| {
                assert_eq!(record_observations(writer, &[seen]).unwrap(), 1);
            };
            self.fixture.write(import).await;
        } else {
            let batch = QuotaBatch {
                items: vec![QuotaItem {
                    observation: ExactJson::read(&step["reads"].to_string()).unwrap(),
                    source_event_key: Some(text("sourceEventKey").unwrap()),
                }],
                cursors: Vec::new(),
                imported_at: NOW.parse().unwrap(),
            };
            let import = move |writer: &mut StoreWriter| {
                let stored = import_batch(writer, &batch).unwrap();
                assert_eq!((stored.inserted + stored.coalesced, stored.unchanged), (1, 0));
            };
            self.fixture.write(import).await;
        }
        Ok(None)
    }

    /// Waits for the end of every client, also of an engine that has died.
    async fn settles(&self) {
        within("the end of the clients", async || {
            let mut engines = self.engines.iter();
            engines.all(|engine| engine.host.jobs.is_empty()).then_some(())
        })
        .await;
    }

    async fn command(&self, step: &Value) -> Outcome {
        let command = Command::read(&self.names.really(&step["command"])).unwrap();
        let source = step.get("source").map(|source| SourceEntry::read(source).unwrap());
        let (engine, source) = (self.engine(), source.as_ref());
        if let Command::QualifyDelegation { purpose, request } = &command {
            return engine.qualify(*purpose, request, source).await;
        }
        if let Command::QualifyReviewRouting { target } = &command {
            return engine.recommend(target, source, engine.host.now()).await;
        }
        if let Command::CancelDelegation { job_id } = &command {
            return engine.cancel(job_id).await;
        }
        let Command::StartDelegation {
            idempotency_key,
            request,
            selection,
        } = &command
        else {
            panic!("the reference sends no other command");
        };
        engine.start(idempotency_key, request, selection).await
    }

    /// The columns of each row that are other ones since this was asked last.
    fn wrote(&mut self) -> Value {
        let mut wrote = Vec::new();
        for (place, table) in TABLES.into_iter().enumerate() {
            let rows = rows(self.fixture.store.database(), table);
            for (row, mut columns) in rows.into_iter().enumerate() {
                if let Some(pid) = columns.get_mut("pid").filter(|pid| !pid.is_null()) {
                    *pid = json!("<pid>");
                }
                let found = self.names.plainly(&Value::Object(columns));
                let found = found.as_object().unwrap().clone();
                let before = self.kept[place].get(row).cloned().unwrap_or_default();
                let is_other = |(name, value): &(&String, &Value)| before.get(*name).unwrap_or(&Value::Null) != *value;
                let others = found.iter().filter(is_other);
                let others: Map<_, _> = others.map(|(name, value)| (name.clone(), value.clone())).collect();
                if !others.is_empty() {
                    wrote.push(json!({ "columns": others, "row": row, "table": table }));
                }
                if let Some(kept) = self.kept[place].get_mut(row) {
                    *kept = found;
                } else {
                    self.kept[place].push(found);
                }
            }
        }
        Value::Array(wrote)
    }

    /// What was given to the last client, once it has ended.
    fn given(&mut self) -> Option<Value> {
        if !self.engines.iter().all(|engine| engine.host.jobs.is_empty()) {
            return None;
        }
        let mut got = Map::new();
        for name in ["launched", "prompt"] {
            let file = self.fixture.home.join(name);
            if let Ok(text) = fs::read_to_string(&file) {
                got.insert(name.to_owned(), json!(self.names.plain(&text)));
                fs::remove_file(file).unwrap();
            }
        }
        (!got.is_empty()).then_some(Value::Object(got))
    }

    /// The jobs that have a private directory.
    fn directories(&mut self) -> Value {
        let entries = fs::read_dir(self.root.join("state/delegation"));
        let names = entries.into_iter().flatten().map(|entry| entry.unwrap().file_name());
        let mut names: Vec<String> = names.map(|name| self.names.plain(name.to_str().unwrap())).collect();
        names.sort();
        json!(names)
    }
}

fn observation(document: &Value) -> ExecutorObservation {
    let text = |name: &str| document[name].as_str().map(str::to_owned);
    ExecutorObservation {
        account_fingerprint: text("accountFingerprint"),
        auth_evidence: text("authEvidence").unwrap(),
        auth_method: text("authMethod"),
        auth_state: AuthState::parse(&text("authState").unwrap()).unwrap(),
        binary_path: text("binaryPath"),
        harness: ExecutorHarness::parse(&text("harness").unwrap()).unwrap(),
        machine_id: text("machineId").unwrap(),
        observed_at: Instant::parse(&text("observedAt").unwrap()).unwrap(),
        outcome: ObservationOutcome::parse(&text("outcome").unwrap()).unwrap(),
        version: text("version"),
    }
}

/// As a client gets it.
fn answered(command: &Value, output: Output) -> Value {
    let completion = Completion {
        command: Command::read(command).unwrap().name(),
        command_id: CommandId::parse("command").unwrap(),
        completed_at: ai_usage_control::identity::Instant::now(&clock()),
        outcome: Ok(output),
    };
    let told: Value = serde_json::from_str(&completion.to_json().unwrap()).unwrap();
    told["output"].clone()
}

fn reference() -> Value {
    json_input::from_str(include_str!("../../../tests/golden/delegation-jobs.json")).unwrap()
}

async fn plays(scene: &str) {
    let reference = reference();
    let steps = reference[scene].as_array().unwrap();
    let mut stage = Stage::new().await;
    for (index, step) in steps.iter().enumerate() {
        has_gone_by(step["gone"].as_i64().unwrap());
        let taken = stage.takes(step).await;
        let place = format!("step {index} of {scene}");
        assert_eq!(taken.is_err(), step["fails"] == true, "{place}: {taken:?}");
        let answer = taken.ok().flatten().map(|output| {
            let command = stage.names.really(&step["command"]);
            stage.names.plainly(&answered(&command, output))
        });
        assert_eq!(answer.as_ref(), step.get("answer"), "the answer to {place}");
        let said = stage.fixture.said();
        let said: Vec<String> = said.iter().map(|line| stage.names.plain(line)).collect();
        assert_eq!(json!(said), step["said"], "what is told at {place}");
        assert!(!said.iter().any(|line| line.contains("private")), "{place}: {said:?}");
        assert_eq!(stage.wrote(), step["wrote"], "what is stored at {place}");
        assert_eq!(stage.directories(), step["directories"], "the directories at {place}");
        assert_eq!(stage.given().as_ref(), step.get("got"), "what a client got at {place}");
    }
}

macro_rules! scenes {
    ($($test:ident: $scene:literal,)*) => {
        $(#[tokio::test]
        async fn $test() {
            plays($scene).await;
        })*

        /// One that is only in the reference would hold for nothing.
        #[test]
        fn every_scene_of_the_reference_is_played() {
            let reference = reference();
            let scenes: Vec<&String> = reference.as_object().unwrap().keys().collect();
            assert_eq!(scenes, [$($scene),*]);
        }
    };
}

#[tokio::test]
async fn a_request_that_cannot_be_read_has_the_digest_of_the_reference() {
    let digests = include_str!("../../../tests/golden/delegation-digests.json");
    let digests: Map<String, Value> = json_input::from_str(digests).unwrap();
    let stage = Stage::new().await;
    for (request, expected) in &digests {
        let command = format!(r#"{{"command":"qualify-delegation","purpose":"delegation","request":{request}}}"#);
        let command = Command::read(&json_input::from_str(&command).unwrap()).unwrap();
        let Command::QualifyDelegation { purpose, request: read } = command else {
            panic!("{command:?}");
        };
        let answer = stage.engine().qualify(purpose, &read, None).await;
        let Ok(Output::DelegationQualification { qualification }) = answer else {
            panic!("{request}: {answer:?}");
        };
        assert_eq!(qualification.document()["request"]["digest"], *expected, "{request}");
    }
    assert!(digests.len() > 20);
}

scenes! {
    what_nobody_can_do_is_refused_as_by_the_reference: "what nobody can do",
    a_choice_that_does_not_hold_is_refused_as_by_the_reference: "a choice that does not hold",
    a_job_runs_as_in_the_reference_and_holds_its_place_meanwhile: "a job and those that come after it",
    a_job_ends_as_in_the_reference: "how a job ends",
    a_job_without_a_client_fails_as_in_the_reference: "a job without a client",
    a_job_is_cancelled_as_by_the_reference: "a job that is cancelled",
    a_job_of_codex_starts_as_in_the_reference: "a job of Codex",
    only_the_pinned_account_pays_as_in_the_reference: "a job of a pinned account",
    jobs_that_were_left_behind_are_lost_as_in_the_reference: "jobs that were left behind",
    jobs_end_with_the_engine_as_in_the_reference: "jobs that end with the engine",
    a_route_is_recommended_as_by_the_reference: "the review of a session",
}
