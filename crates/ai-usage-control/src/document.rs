//! What every document of the protocol can do.

use ai_usage_domain::json_input;
use serde::Serialize;
use serde_json::Value;

use crate::PROTOCOL_VERSION;
use crate::error::ContractError;

/// A document one side writes and the other one reads.
pub trait Document: Serialize + Sized {
    /// Reads a document, and refuses one with too much in it, with an unknown member or that contradicts itself.
    fn read(value: &Value) -> Result<Self, ContractError>;

    fn from_json(text: &str) -> Result<Self, ContractError> {
        // The error of the parser quotes the text, so it goes no further.
        let value = json_input::from_str(text).map_err(|_| ContractError::invalid("Expected a JSON document."))?;
        Self::read(&value)
    }

    /// The JSON of this document. It fails where the other side would refuse to read it, so that what is wrong is found
    /// by who wrote it.
    fn to_json(&self) -> Result<String, ContractError> {
        let value = serde_json::to_value(self).map_err(|_| ContractError::invalid("A document has no JSON."))?;
        Self::read(&value)?;
        Ok(value.to_string())
    }
}

/// Says that a document is of another version before anything else that is wrong with it. One that states no version is
/// left to the reader of its members.
pub(crate) fn refuse_another_version(value: &Value) -> Result<(), ContractError> {
    match value.get("protocolVersion") {
        Some(version) if !is_current(version) => Err(ContractError::another_version()),
        _ => Ok(()),
    }
}

pub(crate) fn is_current(version: &Value) -> bool {
    version.as_number().and_then(crate::javascript::whole) == Some(PROTOCOL_VERSION)
}
