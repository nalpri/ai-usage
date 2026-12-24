//! Both sides of the protocol against their TypeScript counterparts. They need `bun` and the installed packages, so they
//! only run when they are asked for:
//!
//! ```text
//! bun install --frozen-lockfile --ignore-scripts
//! cargo test -p ai-usage-control --test live -- --ignored
//! ```
#![allow(
    clippy::panic,
    clippy::unwrap_used,
    reason = "a fixture that cannot be made and an answer nobody expects fail the test"
)]

mod support;

use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt as _;
use std::path::{Path, PathBuf};
use std::process::{Child, Command as Process, Stdio};
use std::time::Duration;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::paths::{Environment, RuntimePaths};
use ai_usage_control::client::Client;
use ai_usage_control::command::{Command, CommandName};
use ai_usage_control::completion::Completion;
use ai_usage_control::document::Document;
use ai_usage_control::envelope::{Admission, Cancellation, CancellationResult, CommandResult, ErrorResponse};
use ai_usage_control::error::{ErrorCode, ErrorPayload};
use ai_usage_control::event::{Event, Payload};
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::{self, CommandId, EventId, InstanceId};
use ai_usage_control::output::{MachineIdentity, Output};
use ai_usage_control::status::{Readiness, Status};
use serde_json::{Value, json};
use support::{Answer, Engine, GENERATED_AT, INSTANCE, frame, private_directory, respond, status, target};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

/// Longer than either side should ever need, so that an engine that does not start fails the test.
const LONGEST: Duration = Duration::from_secs(90);

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .canonicalize()
        .unwrap()
}

fn bun() -> PathBuf {
    let path = std::env::var_os("PATH").unwrap();
    std::env::split_paths(&path)
        .map(|directory| directory.join("bun"))
        .find(|program| program.is_file())
        .unwrap_or_else(|| panic!("bun is not on the PATH"))
}

/// A home, a store and an installation that nothing else uses, and no other program on the path.
struct Machine {
    root: TempDir,
}

impl Machine {
    fn new() -> Self {
        let root = private_directory();
        for directory in ["home", "installation", "programs", "temporary"] {
            DirBuilder::new()
                .mode(0o700)
                .create(root.path().join(directory))
                .unwrap();
        }
        std::os::unix::fs::symlink(bun(), root.path().join("programs/bun")).unwrap();
        Self { root }
    }

    fn environment(&self) -> Vec<(&'static str, PathBuf)> {
        [
            ("AI_USAGE_DATABASE_PATH", "store/usage.sqlite"),
            ("AI_USAGE_ENGINE_STATE_DIR", "state"),
            ("AI_USAGE_HOME", "home"),
            ("AI_USAGE_LOG_DIR", "logs"),
            ("AI_USAGE_ROOT_DIR", "installation"),
            ("AI_USAGE_TEMP_ROOT", "temporary"),
            ("CODEX_HOME", "home/.codex"),
            ("HOME", "home"),
            ("PATH", "programs"),
            ("TMPDIR", "temporary"),
            ("XDG_CACHE_HOME", "home/.cache"),
            ("XDG_CONFIG_HOME", "home/.config"),
            ("XDG_DATA_HOME", "home/.local/share"),
            ("XDG_STATE_HOME", "home/.local/state"),
        ]
        .map(|(name, place)| (name, self.root.path().join(place)))
        .to_vec()
    }

    fn paths(&self) -> RuntimePaths {
        let variables = self.environment();
        let variable = |name: &str| {
            let found = variables.iter().find(|(known, _)| *known == name);
            found.map(|(_, value)| value.clone().into_os_string())
        };
        let environment = Environment {
            variable: &variable,
            system_home: None,
            working_directory: Some(self.root.path().to_path_buf()),
        };
        RuntimePaths::resolve(&environment, None).unwrap()
    }

    fn serve(&self) -> Serving {
        let engine = Process::new(bun())
            .args([
                "--no-env-file".as_ref(),
                repository().join("apps/usage-engine/src/main.ts").as_os_str(),
            ])
            .args(["serve", "--port", "0"])
            .env_clear()
            .envs(self.environment())
            .env("NODE_ENV", "test")
            .current_dir(self.root.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        Serving(engine)
    }
}

/// An engine that does not outlive its test.
struct Serving(Child);

impl Drop for Serving {
    fn drop(&mut self) {
        drop(self.0.kill());
        drop(self.0.wait());
    }
}

/// The status once the engine is ready, which it is some time after it began to listen.
async fn ready(client: &Client) -> Status {
    loop {
        if let Ok(status) = client.status().await
            && status.readiness == Readiness::Ready
        {
            return status;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test]
#[ignore = "starts the TypeScript engine, which needs bun and the installed packages"]
async fn the_client_drives_the_typescript_engine() {
    tokio::time::timeout(LONGEST, drive_the_typescript_engine())
        .await
        .unwrap();
}

async fn drive_the_typescript_engine() {
    let machine = Machine::new();
    let client = Client::of(&machine.paths()).unwrap();
    assert_eq!(client.status().await.unwrap_err().code(), ErrorCode::EngineUnavailable);

    let engine = machine.serve();
    let mut changes = client.changes();
    let first = changes.next().await.unwrap();
    assert!(matches!(first.payload, Payload::Status(_)), "{first:?}");
    let status = ready(&client).await;
    assert_eq!(*status.instance_id(), first.instance_id);
    let schema = status.store_schema_version.unwrap();

    let nobody_cancels = CancellationToken::new();
    let label = Command::SetMachineLabel {
        label: "Desk é😀".to_owned(),
    };
    let labelled = client
        .complete(&Execution::new(label, schema), &nobody_cancels)
        .await
        .unwrap();
    let Output::Machine { machine: named } = labelled.output else {
        panic!("{labelled:?}");
    };
    assert_eq!(named.label, "Desk é😀");

    let run = Command::RunSource {
        source_id: SourceId::ClaudeSessions,
    };
    let ran = client.complete(&Execution::new(run, schema), &nobody_cancels).await;
    // Nothing is installed on that machine, so the source may be refused. Either way the engine says how it ended.
    assert!(
        matches!(&ran, Ok(completed) if completed.output == Output::None)
            || matches!(&ran, Err(error) if error.code() == ErrorCode::CommandFailed),
        "{ran:?}"
    );

    let published = client
        .complete(&Execution::new(Command::Publish, schema), &nobody_cancels)
        .await
        .unwrap();
    assert!(matches!(published.output, Output::Publication { .. }), "{published:?}");
    // The changes that were followed all along tell the same end.
    loop {
        let event = changes.next().await.unwrap();
        if matches!(&event.payload, Payload::CommandCompleted(completion) if completion.command_id == published.command_id)
        {
            break;
        }
    }

    let sent = CommandId::random();
    let admitted = client.execute(&Command::DetectAll, &sent).await.unwrap();
    assert_eq!(admitted.admission, Ok(Admission::Accepted));
    assert_eq!(client.cancel(&sent).await.unwrap().command_id, sent);
    let ended = client.cancel(&published.command_id).await.unwrap();
    assert_eq!(ended.disposition, Cancellation::AlreadyCompleted);

    // Another engine takes over, and the same changes follow it.
    drop(engine);
    let _engine = machine.serve();
    loop {
        let event = changes.next().await.unwrap();
        if event.instance_id != first.instance_id {
            assert!(matches!(event.payload, Payload::Status(_)), "{event:?}");
            break;
        }
    }
    let restarted = ready(&client).await;
    assert_ne!(restarted.instance_id(), status.instance_id());
}

fn answered(status: u16, document: &impl Document) -> Answer {
    respond(status, "application/json", document.to_json().unwrap()).into()
}

#[tokio::test]
#[ignore = "runs the TypeScript client, which needs bun and the installed packages"]
async fn the_typescript_client_reads_what_is_written_here() {
    let instance_id = InstanceId::parse(INSTANCE).unwrap();
    let command_id = |text| CommandId::parse(text).unwrap();
    let status = Status::read(&status()).unwrap();
    let event = |event_id: &str, sequence, payload| {
        let event = Event {
            event_id: EventId::parse(event_id).unwrap(),
            instance_id: instance_id.clone(),
            payload,
            sequence,
        };
        frame(&serde_json::from_str(&event.to_json().unwrap()).unwrap())
    };
    let completion = Completion {
        command: CommandName::SetMachineLabel,
        command_id: command_id("command-1"),
        completed_at: identity::Instant::parse(GENERATED_AT).unwrap(),
        outcome: Ok(Output::Machine {
            machine: MachineIdentity {
                id: "machine-1".to_owned(),
                label: "Desk é😀".to_owned(),
            },
        }),
    };
    let told = [
        event("status-1", 0, Payload::Status(Box::new(status.clone()))),
        event("engine:1", 1, Payload::CommandCompleted(Box::new(completion))),
    ]
    .concat();
    let engine = Engine::start([
        answered(200, &status),
        answered(200, &status),
        respond(200, "text/event-stream", told).into(),
        answered(
            202,
            &CommandResult {
                admission: Ok(Admission::Accepted),
                command_id: command_id("command-1"),
                instance_id: instance_id.clone(),
            },
        ),
        answered(
            200,
            &CancellationResult {
                command_id: command_id("command-1"),
                disposition: Cancellation::Finishing,
                instance_id: instance_id.clone(),
            },
        ),
        answered(
            200,
            &CommandResult {
                admission: Err(ErrorPayload::from(ErrorCode::EngineBusy)),
                command_id: command_id("command-2"),
                instance_id: instance_id.clone(),
            },
        ),
        answered(
            500,
            &ErrorResponse {
                error: ErrorPayload::from(ErrorCode::CommandFailed),
                instance_id: Some(instance_id),
            },
        ),
    ])
    .await;
    let machine = Machine::new();
    let client = tokio::process::Command::new(bun())
        .args([
            "--no-env-file".as_ref(),
            repository()
                .join("crates/ai-usage-control/tests/live/client.js")
                .as_os_str(),
        ])
        .args([engine.rendezvous().as_os_str(), target().as_str().as_ref()])
        .env_clear()
        .envs(machine.environment())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(LONGEST, client).await.unwrap().unwrap();
    assert!(output.status.success(), "{output:?}");
    let understood: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(understood["status"], support::status());
    assert_eq!(
        understood["completion"]["output"]["machine"],
        json!({ "id": "machine-1", "label": "Desk é😀" })
    );
    assert_eq!(understood["cancellation"]["disposition"], "finishing");
    assert_eq!(understood["rejected"]["error"]["code"], "engine-busy");
    assert_eq!(understood["failure"]["code"], "command-failed");
    let expected = [
        "GET /v1/status",
        "GET /v1/status",
        "GET /v1/events",
        "POST /v1/commands",
        "DELETE /v1/commands/command-1",
        "POST /v1/commands",
        "GET /v1/status",
    ];
    assert_eq!(engine.requests(), expected);
}
