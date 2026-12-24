//! How a command ended.

use serde::ser::SerializeMap as _;
use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::bounds;
use crate::command::CommandName;
use crate::document::Document;
use crate::error::{ContractError, ErrorPayload};
use crate::identity::{CommandId, Instant};
use crate::output::Output;
use crate::reading::{Field, read, shaped, within_size, word};

#[derive(Clone, Debug, PartialEq)]
pub struct Completion {
    pub command: CommandName,
    pub command_id: CommandId,
    pub completed_at: Instant,
    /// The output is the one of `command`.
    pub outcome: Result<Output, ErrorPayload>,
}

impl Document for Completion {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::COMPLETION, "Usage engine command completion")?;
        read(value, "Usage engine command completion is invalid", |field| {
            let states = field.any_members()?;
            let (is_done, result) = match states.required("state", Field::text)? {
                "succeeded" => (true, "output"),
                "failed" => (false, "error"),
                _ => return states.refused("state", "Expected failed or succeeded"),
            };
            let members = field.members(&["command", "commandId", "completedAt", "state", result])?;
            let command = members.required("command", word)?;
            Ok(Self {
                command,
                command_id: members.required("commandId", shaped)?,
                completed_at: members.required("completedAt", shaped)?,
                outcome: if is_done {
                    Ok(members.required(result, |field| Output::read(command, field))?)
                } else {
                    Err(members.required(result, ErrorPayload::read)?)
                },
            })
        })
    }
}

impl Serialize for Completion {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(5))?;
        map.serialize_entry("command", &self.command)?;
        map.serialize_entry("commandId", &self.command_id)?;
        map.serialize_entry("completedAt", &self.completed_at)?;
        match &self.outcome {
            Ok(output) => {
                map.serialize_entry("output", output)?;
                map.serialize_entry("state", "succeeded")?;
            }
            Err(error) => {
                map.serialize_entry("error", error)?;
                map.serialize_entry("state", "failed")?;
            }
        }
        map.end()
    }
}
