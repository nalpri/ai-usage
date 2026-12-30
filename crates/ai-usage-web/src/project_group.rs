//! `projectGroup.save`.

use std::error::Error;

use ai_usage_contract::project_group as contract;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_control::client::Client;
use ai_usage_control::command::Command;
use ai_usage_control::error::ErrorCode;
use ai_usage_control::execution::{CompletionError, Execution};
use ai_usage_control::output::Output;
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

pub(crate) type Cause = Box<dyn Error + Send + Sync>;

impl Answer<contract::Save> for Services {
    /// The engine knows the places that the page only has references to, and whether the groups are still the ones it read.
    async fn answer(&self, request: contract::ProjectGroupsRequest) -> Result<Encoded<contract::Save>, Failure> {
        complete(&self.engine, &request).await.map_err(not_saved)?;
        Encoded::of(&contract::SavedProjectGroups::default())
    }
}

/// Has the engine do something for a page, and gives what it answers. Who leaves takes the command back, which does nothing
/// once the engine has begun. A command that is past the bounds of the engine is not sent: its error is a
/// [`ContractError`](ai_usage_control::error::ContractError), and after any other one it may have been done.
pub(crate) async fn complete(engine: &Client, command: &impl Serialize) -> Result<Output, Cause> {
    let command = Command::read_from_web(&serde_json::to_value(command)?)?;
    let execution = Execution::new(command, USAGE_STORE_SCHEMA_VERSION.unsigned_abs());
    let engine = engine.clone();
    // A dropped wait alone would leave it running.
    let is_left = CancellationToken::new();
    let _leaves = is_left.clone().drop_guard();
    let completed = tokio::spawn(async move { engine.complete(&execution, &is_left).await }).await??;
    Ok(completed.output)
}

fn not_saved(cause: Cause) -> Failure {
    let is_stale = cause
        .downcast_ref::<CompletionError>()
        .is_some_and(|error| error.code() == ErrorCode::ProjectGroupsStale);
    let (family, message, reason) = if is_stale {
        (
            Family::Conflict,
            "Project groups changed since this report was read. Save again once it shows the new data.",
            Some("project-groups-stale"),
        )
    } else {
        (
            Family::EngineUnavailable,
            "Project groups are temporarily unavailable.",
            None,
        )
    };
    Failure::new(Refusal::of_operation::<contract::Save>(family, message, reason), cause)
}
