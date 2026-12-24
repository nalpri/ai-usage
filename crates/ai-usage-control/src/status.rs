//! Whether the engine can be used, and what it is doing.

use serde::{Serialize, Serializer};
use serde_json::Value;

use crate::PROTOCOL_VERSION;
use crate::bounds::{self, LARGEST_INTEGER};
use crate::document::{Document, refuse_another_version};
use crate::error::ContractError;
use crate::identity::{Instant, InstanceId, begins_plain};
use crate::output::Publication;
use crate::reading::{Field, Members, Read, count, hold, read, shaped, text, within_size};
use crate::source_control::Snapshot;

const MEMBERS: [&str; 9] = [
    "currentPublication",
    "degradedReason",
    "generatedAt",
    "generation",
    "instanceId",
    "protocolVersion",
    "readiness",
    "sourceControl",
    "storeSchemaVersion",
];

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Readiness {
    Starting,
    Ready,
    Degraded(DegradedReason),
    Stopping,
}

/// What the engine cannot do.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct DegradedReason {
    /// Up to 64 ASCII letters, digits, dots, underscores and dashes.
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    pub generated_at: Instant,
    pub generation: u64,
    pub readiness: Readiness,
    pub source_control: Snapshot,
    /// The schema of the open store. An engine that is ready has one.
    pub store_schema_version: Option<u64>,
}

impl Status {
    pub fn instance_id(&self) -> &InstanceId {
        &self.source_control.instance_id
    }

    /// The report that is served now.
    pub fn current_publication(&self) -> Option<Publication> {
        let publication = &self.source_control.publication;
        Some(Publication {
            published_at: publication.last_published_at.clone()?,
            revision: publication.revision.clone()?,
        })
    }
}

impl Readiness {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Ready => "ready",
            Self::Degraded(_) => "degraded",
            Self::Stopping => "stopping",
        }
    }

    fn read(members: &Members<'_>) -> Read<Self> {
        let reason = members.nullable("degradedReason", DegradedReason::read)?;
        match (members.required("readiness", Field::text)?, reason) {
            ("starting", None) => Ok(Self::Starting),
            ("ready", None) => Ok(Self::Ready),
            ("stopping", None) => Ok(Self::Stopping),
            ("degraded", Some(reason)) => Ok(Self::Degraded(reason)),
            ("starting" | "ready" | "stopping" | "degraded", _) => members.refused(
                "degradedReason",
                "Expected a reason exactly when the engine is degraded",
            ),
            _ => members.refused("readiness", "Expected a known word"),
        }
    }
}

impl DegradedReason {
    fn read(field: &Field<'_>) -> Read<Self> {
        let members = field.members(&["code", "message"])?;
        let code = members.required("code", Field::text)?;
        let is_code = begins_plain(code, 64, |byte| matches!(byte, b'.' | b'_' | b'-'));
        hold(&members, "code", is_code, "Expected the code of a reason")?;
        Ok(Self {
            code: code.to_owned(),
            message: members.optional("message", text(bounds::MESSAGE))?,
        })
    }
}

/// A status whose snapshot was not read yet: a snapshot has refusals of its own.
struct Head<'a> {
    current_publication: Option<Publication>,
    generated_at: Instant,
    generation: u64,
    instance_id: InstanceId,
    readiness: Readiness,
    source_control: &'a Value,
    store_schema_version: Option<u64>,
}

impl<'a> Head<'a> {
    fn read(field: &Field<'a>) -> Read<Self> {
        let members = field.members(&MEMBERS)?;
        members.required("protocolVersion", |_| Ok(()))?;
        let head = Self {
            current_publication: members.nullable("currentPublication", Publication::read)?,
            generated_at: members.required("generatedAt", shaped)?,
            generation: members.required("generation", count(0, LARGEST_INTEGER))?,
            instance_id: members.required("instanceId", shaped)?,
            readiness: Readiness::read(&members)?,
            source_control: members.required("sourceControl", |field| Ok(field.value()))?,
            store_schema_version: members.nullable("storeSchemaVersion", count(0, LARGEST_INTEGER))?,
        };
        hold(
            &members,
            "storeSchemaVersion",
            head.readiness != Readiness::Ready || head.store_schema_version.is_some_and(|version| version > 0),
            "Expected the schema of the store, since the engine is ready",
        )?;
        Ok(head)
    }
}

impl Document for Status {
    fn read(value: &Value) -> Result<Self, ContractError> {
        within_size(value, bounds::STATUS, "Usage engine status")?;
        refuse_another_version(value)?;
        let head = read(value, "Usage engine status is invalid", Head::read)?;
        let status = Self {
            generated_at: head.generated_at,
            generation: head.generation,
            readiness: head.readiness,
            source_control: Snapshot::read(head.source_control)?,
            store_schema_version: head.store_schema_version,
        };
        let is_dated = status.source_control.publication.revision.is_none() || status.current_publication().is_some();
        for (is_coherent, message) in [
            (
                *status.instance_id() == head.instance_id,
                "Usage engine status is inconsistent: sourceControl.instanceId Expected the snapshot of this engine",
            ),
            (
                is_dated && status.current_publication() == head.current_publication,
                "Usage engine status is inconsistent: currentPublication Expected the publication of the snapshot",
            ),
        ] {
            if !is_coherent {
                return Err(ContractError::invalid(message));
            }
        }
        Ok(status)
    }
}

impl Serialize for Status {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Written<'a> {
            current_publication: Option<Publication>,
            degraded_reason: Option<&'a DegradedReason>,
            generated_at: &'a Instant,
            generation: u64,
            instance_id: &'a InstanceId,
            protocol_version: u64,
            readiness: &'static str,
            source_control: &'a Snapshot,
            store_schema_version: Option<u64>,
        }

        Written {
            current_publication: self.current_publication(),
            degraded_reason: match &self.readiness {
                Readiness::Degraded(reason) => Some(reason),
                Readiness::Starting | Readiness::Ready | Readiness::Stopping => None,
            },
            generated_at: &self.generated_at,
            generation: self.generation,
            instance_id: self.instance_id(),
            protocol_version: PROTOCOL_VERSION,
            readiness: self.readiness.as_str(),
            source_control: &self.source_control,
            store_schema_version: self.store_schema_version,
        }
        .serialize(serializer)
    }
}
