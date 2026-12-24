//! What travels around a command: the request, the answers to it, and what a program run for one command prints.

use serde::ser::SerializeMap as _;
use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::PROTOCOL_VERSION;
use crate::bounds;
use crate::command::Command;
use crate::completion::Completion;
use crate::document::{Document, refuse_another_version};
use crate::error::{ContractError, ErrorPayload};
use crate::identity::{CommandId, InstanceId};
use crate::reading::{Field, flag, read, shaped, within_size, word};
use crate::status::Status;
use crate::vocabulary::vocabulary;

vocabulary! {
    /// What became of a command the engine took.
    pub enum Admission {
        Accepted = "accepted",
        /// It ends together with a command of the same kind that was already waiting.
        Coalesced = "coalesced",
    }
}

vocabulary! {
    /// What became of a command that was asked to stop.
    pub enum Cancellation {
        AlreadyCompleted = "already-completed",
        Cancelled = "cancelled",
        Cancelling = "cancelling",
        /// It is past the point where it can be stopped.
        Finishing = "finishing",
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CommandRequest {
    pub command: Command,
    pub command_id: CommandId,
}

impl Document for CommandRequest {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::COMMAND, "Usage engine command request")?;
        refuse_another_version(value)?;
        let (command, command_id) = read(value, "Usage engine command request is invalid", |field| {
            let members = field.members(&["command", "commandId", "protocolVersion"])?;
            members.required("protocolVersion", |_| Ok(()))?;
            Ok((
                members.required("command", |field| Ok(field.value()))?,
                members.required("commandId", shaped)?,
            ))
        })?;
        Ok(Self {
            command: Command::read(command)?,
            command_id,
        })
    }
}

impl Serialize for CommandRequest {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(3))?;
        map.serialize_entry("command", &self.command)?;
        map.serialize_entry("commandId", &self.command_id)?;
        map.serialize_entry("protocolVersion", &PROTOCOL_VERSION)?;
        map.end()
    }
}

/// Whether the engine takes a command. How it ends comes with an event.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommandResult {
    pub admission: Result<Admission, ErrorPayload>,
    pub command_id: CommandId,
    pub instance_id: InstanceId,
}

impl Document for CommandResult {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::COMMAND_RESULT, "Usage engine command result")?;
        refuse_another_version(value)?;
        read(value, "Usage engine command result is invalid", |field| {
            let is_taken = field.any_members()?.required("ok", flag)?;
            let result = if is_taken { "admission" } else { "error" };
            let members = field.members(&["commandId", "instanceId", "ok", "protocolVersion", result])?;
            members.required("protocolVersion", |_| Ok(()))?;
            Ok(Self {
                admission: if is_taken {
                    Ok(members.required(result, word)?)
                } else {
                    Err(members.required(result, ErrorPayload::read)?)
                },
                command_id: members.required("commandId", shaped)?,
                instance_id: members.required("instanceId", shaped)?,
            })
        })
    }
}

impl Serialize for CommandResult {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(5))?;
        match &self.admission {
            Ok(admission) => map.serialize_entry("admission", admission)?,
            Err(error) => map.serialize_entry("error", error)?,
        }
        map.serialize_entry("commandId", &self.command_id)?;
        map.serialize_entry("instanceId", &self.instance_id)?;
        map.serialize_entry("ok", &self.admission.is_ok())?;
        map.serialize_entry("protocolVersion", &PROTOCOL_VERSION)?;
        map.end()
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CancellationResult {
    pub command_id: CommandId,
    pub disposition: Cancellation,
    pub instance_id: InstanceId,
}

impl Document for CancellationResult {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::COMMAND_RESULT, "Usage engine cancellation result")?;
        refuse_another_version(value)?;
        read(value, "Usage engine cancellation result is invalid", |field| {
            let members = field.members(&["commandId", "disposition", "instanceId", "protocolVersion"])?;
            members.required("protocolVersion", |_| Ok(()))?;
            Ok(Self {
                command_id: members.required("commandId", shaped)?,
                disposition: members.required("disposition", word)?,
                instance_id: members.required("instanceId", shaped)?,
            })
        })
    }
}

impl Serialize for CancellationResult {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(4))?;
        map.serialize_entry("commandId", &self.command_id)?;
        map.serialize_entry("disposition", &self.disposition)?;
        map.serialize_entry("instanceId", &self.instance_id)?;
        map.serialize_entry("protocolVersion", &PROTOCOL_VERSION)?;
        map.end()
    }
}

/// The body of a response that is an error.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ErrorResponse {
    pub error: ErrorPayload,
    /// An engine names itself only to whoever has its token.
    pub instance_id: Option<InstanceId>,
}

impl Document for ErrorResponse {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::ERROR_RESPONSE, "Usage engine error response")?;
        refuse_another_version(value)?;
        read(value, "Usage engine error response is invalid", |field| {
            let members = field.members(&["error", "instanceId", "ok", "protocolVersion"])?;
            members.required("protocolVersion", |_| Ok(()))?;
            if members.required("ok", flag)? {
                return members.refused("ok", "Expected false");
            }
            Ok(Self {
                error: members.required("error", ErrorPayload::read)?,
                instance_id: members.optional("instanceId", shaped)?,
            })
        })
    }
}

impl Serialize for ErrorResponse {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("error", &self.error)?;
        if let Some(instance_id) = &self.instance_id {
            map.serialize_entry("instanceId", instance_id)?;
        }
        map.serialize_entry("ok", &false)?;
        map.serialize_entry("protocolVersion", &PROTOCOL_VERSION)?;
        map.end()
    }
}

/// What an engine started for one command prints when it is done.
#[derive(Clone, Debug, PartialEq)]
pub enum ForegroundOutcome {
    AdmissionRejected {
        command_id: CommandId,
        error: ErrorPayload,
        instance_id: InstanceId,
    },
    CommandCompleted {
        completion: Box<Completion>,
        /// The engine after the command.
        status: Box<Status>,
    },
}

impl ForegroundOutcome {
    fn read_completed(value: &Value) -> Result<Self, ContractError> {
        let subject = "Usage engine completed foreground outcome is invalid";
        let (completion, instance_id, status) = read(value, subject, |field| {
            let members = field.members(&["completion", "instanceId", "kind", "protocolVersion", "status"])?;
            members.required("protocolVersion", |_| Ok(()))?;
            Ok((
                members.required("completion", |field| Ok(field.value()))?,
                members.required("instanceId", shaped::<InstanceId>)?,
                members.required("status", |field| Ok(field.value()))?,
            ))
        })?;
        let status = Status::read(status)?;
        if *status.instance_id() != instance_id {
            return Err(ContractError::invalid(
                "Usage engine foreground outcome has inconsistent instance identities.",
            ));
        }
        Ok(Self::CommandCompleted {
            completion: Box::new(Completion::read(completion)?),
            status: Box::new(status),
        })
    }

    fn read_rejected(value: &Value) -> Result<Self, ContractError> {
        let subject = "Usage engine rejected foreground outcome is invalid";
        let result = read(value, subject, |field| {
            let members = field.members(&["kind", "result"])?;
            members.required("result", |field| Ok(field.value()))
        })?;
        let result = CommandResult::read(result)?;
        match result.admission {
            Ok(_) => Err(ContractError::invalid(
                "Usage engine rejected foreground outcome must contain a rejected admission.",
            )),
            Err(error) => Ok(Self::AdmissionRejected {
                command_id: result.command_id,
                error,
                instance_id: result.instance_id,
            }),
        }
    }
}

impl Document for ForegroundOutcome {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::FOREGROUND_OUTCOME, "Usage engine foreground outcome")?;
        refuse_another_version(value)?;
        let kind = read(value, "Usage engine foreground outcome is invalid", |field| {
            field.any_members()?.required("kind", Field::text)
        })?;
        match kind {
            "command-completed" => Self::read_completed(value),
            "admission-rejected" => Self::read_rejected(value),
            _ => Err(ContractError::invalid(
                "Usage engine foreground outcome kind is unknown.",
            )),
        }
    }
}

impl Serialize for ForegroundOutcome {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        match self {
            Self::AdmissionRejected {
                command_id,
                error,
                instance_id,
            } => {
                let result = CommandResult {
                    admission: Err(error.clone()),
                    command_id: command_id.clone(),
                    instance_id: instance_id.clone(),
                };
                map.serialize_entry("kind", "admission-rejected")?;
                map.serialize_entry("result", &result)?;
            }
            Self::CommandCompleted { completion, status } => {
                map.serialize_entry("completion", completion)?;
                map.serialize_entry("instanceId", status.instance_id())?;
                map.serialize_entry("kind", "command-completed")?;
                map.serialize_entry("protocolVersion", &PROTOCOL_VERSION)?;
                map.serialize_entry("status", status)?;
            }
        }
        map.end()
    }
}
