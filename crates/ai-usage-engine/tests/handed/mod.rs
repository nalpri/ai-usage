//! Files of other machines, and an engine that gets them as from the web server.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::fs::Permissions;
use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;

use ai_usage_control::command::{Command, FileInput};
use ai_usage_control::execution::Execution;
use ai_usage_control::identity::{ConfirmationToken, DocumentDigest, HandoffId};
use ai_usage_control::output::{MergePreview, Output};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::support::Machine;

/// The files that `merges.js` of the store wrote, each with the reason why the TypeScript application refuses it, if it
/// does.
pub fn files() -> Vec<(String, Option<String>)> {
    let sequences = include_str!("../../../ai-usage-store-writer/tests/golden/merges.jsonl").lines();
    let steps = sequences.flat_map(|line| serde_json::from_str::<Vec<Value>>(line).unwrap());
    let previews = steps.filter(|done| done["step"]["kind"] == "preview");
    let text = |value: &Value| value.as_str().map(str::to_owned);
    previews
        .map(|done| (text(&done["step"]["file"]).unwrap(), text(&done["answer"]["reason"])))
        .collect()
}

/// Makes the machine the one that the files do not come from.
pub fn is_called(machine: &Machine, id: &str) {
    let configuration = machine.path("home/.config/ai-usage");
    std::fs::create_dir_all(&configuration).unwrap();
    let identity = serde_json::json!({ "id": id, "label": "Desk" });
    std::fs::write(configuration.join("machine.json"), identity.to_string()).unwrap();
}

pub fn inbox(machine: &Machine, id: &str) -> PathBuf {
    machine.path(&format!("state/inbox/{id}.upload"))
}

/// Leaves a file in the inbox, as the web server does.
pub fn hand(machine: &Machine, id: &str, bytes: impl AsRef<[u8]>) -> FileInput {
    let path = inbox(machine, id);
    std::fs::write(&path, bytes).unwrap();
    std::fs::set_permissions(path, Permissions::from_mode(0o600)).unwrap();
    named(id)
}

pub fn named(id: &str) -> FileInput {
    FileInput::InboxHandoff {
        handoff_id: HandoffId::parse(id).unwrap(),
    }
}

/// What a client is told: the code and the words.
type Refused = (String, String);

pub async fn ask(machine: &Machine, command: Command) -> Result<Output, Refused> {
    let run = Execution::new(command, 5);
    let ended = machine.client().complete(&run, &CancellationToken::new()).await;
    ended
        .map(|ended| ended.output)
        .map_err(|error| (error.code().as_str().to_owned(), error.to_string()))
}

pub async fn preview(machine: &Machine, input: FileInput) -> Result<MergePreview, Refused> {
    let output = ask(machine, Command::PreviewMerge { input }).await?;
    let Output::MergePreview(preview) = output else {
        unreachable!("a preview answers with one");
    };
    Ok(preview)
}

pub async fn confirm(
    machine: &Machine,
    input: FileInput,
    confirmation_token: &ConfirmationToken,
    document_digest: &DocumentDigest,
) -> Result<Output, Refused> {
    let command = Command::ConfirmMerge {
        confirmation_token: confirmation_token.clone(),
        document_digest: document_digest.clone(),
        input,
    };
    ask(machine, command).await
}
