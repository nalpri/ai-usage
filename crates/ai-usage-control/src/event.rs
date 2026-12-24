//! What the engine tells whoever listens.

use serde::ser::SerializeMap as _;
use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::bounds::{self, LARGEST_INTEGER};
use crate::completion::Completion;
use crate::document::Document;
use crate::error::ContractError;
use crate::identity::{EventId, InstanceId};
use crate::reading::{count, read, shaped, within_size};
use crate::source_control::{ReportPublished, Snapshot};
use crate::status::Status;

#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    /// What a client gives back to be told what it missed. [`crate::identity::ReplayCursor::event_id`] writes one.
    pub event_id: EventId,
    pub instance_id: InstanceId,
    pub payload: Payload,
    pub sequence: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Payload {
    CommandCompleted(Box<Completion>),
    ReportPublished(ReportPublished),
    SourceControl(Box<Snapshot>),
    Status(Box<Status>),
}

impl Payload {
    /// The word for the kind of event, and the member that carries it.
    const fn names(&self) -> (&'static str, &'static str) {
        match self {
            Self::CommandCompleted(_) => ("command-completed", "completion"),
            Self::ReportPublished(_) => ("report-published", "publication"),
            Self::SourceControl(_) => ("source-control", "snapshot"),
            Self::Status(_) => ("status", "status"),
        }
    }

    /// The engine a payload speaks of. A completion names none.
    fn instance_id(&self) -> Option<&InstanceId> {
        match self {
            Self::CommandCompleted(_) => None,
            Self::ReportPublished(publication) => Some(&publication.instance_id),
            Self::SourceControl(snapshot) => Some(&snapshot.instance_id),
            Self::Status(status) => Some(status.instance_id()),
        }
    }
}

impl Document for Event {
    fn read(value: &Value) -> Result<Self, ContractError> {
        let Some(kind) = value.get("event").and_then(Value::as_str) else {
            return Err(ContractError::invalid(
                "Usage engine event is invalid: event Expected a text",
            ));
        };
        let (carried, largest) = match kind {
            "command-completed" => ("completion", bounds::COMPLETION),
            "report-published" => ("publication", bounds::PUBLICATION_EVENT),
            "source-control" => ("snapshot", bounds::SNAPSHOT_EVENT),
            "status" => ("status", bounds::STATUS_EVENT),
            _ => return Err(ContractError::invalid("Usage engine event kind is unknown.")),
        };
        within_size(value, largest, "Usage engine event")?;
        let subject = format!("Usage engine {kind} event is invalid");
        let (event_id, instance_id, sequence, payload) = read(value, &subject, |field| {
            let members = field.members(&["event", "eventId", "instanceId", "sequence", carried])?;
            Ok((
                members.required("eventId", shaped)?,
                members.required("instanceId", shaped::<InstanceId>)?,
                members.required("sequence", count(0, LARGEST_INTEGER))?,
                members.required(carried, |field| Ok(field.value()))?,
            ))
        })?;
        let payload = match kind {
            "command-completed" => Payload::CommandCompleted(Box::new(Completion::read(payload)?)),
            "report-published" => Payload::ReportPublished(ReportPublished::read(payload)?),
            "source-control" => Payload::SourceControl(Box::new(Snapshot::read(payload)?)),
            _ => Payload::Status(Box::new(Status::read(payload)?)),
        };
        if payload.instance_id().is_some_and(|carried| *carried != instance_id) {
            return Err(ContractError::invalid(format!(
                "Usage engine {kind} event has inconsistent instance identities."
            )));
        }
        Ok(Self {
            event_id,
            instance_id,
            payload,
            sequence,
        })
    }
}

impl Serialize for Event {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let (kind, carried) = self.payload.names();
        let mut map = serializer.serialize_map(Some(5))?;
        map.serialize_entry("event", kind)?;
        map.serialize_entry("eventId", &self.event_id)?;
        map.serialize_entry("instanceId", &self.instance_id)?;
        match &self.payload {
            Payload::CommandCompleted(completion) => map.serialize_entry(carried, completion)?,
            Payload::ReportPublished(publication) => map.serialize_entry(carried, publication)?,
            Payload::SourceControl(snapshot) => map.serialize_entry(carried, snapshot)?,
            Payload::Status(status) => map.serialize_entry(carried, status)?,
        }
        map.serialize_entry("sequence", &self.sequence)?;
        map.end()
    }
}
