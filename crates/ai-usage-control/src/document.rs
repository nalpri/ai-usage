//! What every document of the protocol can do.

use ai_usage_domain::{json_input, json_output};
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
        Ok(json_output::stringify(&value))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bounds;
    use crate::command::Command;
    use crate::envelope::CommandRequest;

    fn request(member: &str) -> String {
        format!(
            r#"{{"command":{{"command":"qualify-delegation","purpose":"simulation","request":{{{member}}}}},"commandId":"command-1","protocolVersion":5}}"#
        )
    }

    /// The expected texts are what `JSON.stringify` makes of the request the TypeScript parser returns.
    #[test]
    fn what_is_only_carried_is_written_as_javascript_writes_it() {
        for (read, written) in [
            (r#""x":1e400,"y":[-1e400]"#, r#""x":null,"y":[null]"#),
            (r#""x":9007199254740993"#, r#""x":9007199254740992"#),
            (r#""x":[1.0,1e3,1e-6,-0]"#, r#""x":[1,1000,0.000001,0]"#),
            (r#""b":1,"2":2,"1":3"#, r#""1":3,"2":2,"b":1"#),
        ] {
            let document = CommandRequest::from_json(&request(read)).unwrap();
            assert_eq!(document.to_json().unwrap(), request(written));
        }
        let from_web =
            r#"{"command":"update-delegation-config","delegation":{"reserve":1e400},"expectedRevision":"r"}"#;
        let command = Command::read_from_web(&json_input::from_str(from_web).unwrap()).unwrap();
        assert_eq!(command.to_json().unwrap(), from_web.replace("1e400", "null"));
    }

    #[test]
    fn a_limit_counts_the_bytes_javascript_would_write() {
        // The spelling that is read is longer here than the one that is written, and shorter there.
        for (spelling, bytes) in [("1.000", 1), ("1e3", 4), ("1e-6", 8), ("1e400", 4)] {
            let padded = |padding: usize| request(&format!(r#""x":{spelling},"y":"{}""#, "y".repeat(padding)));
            let room = bounds::COMMAND - (padded(0).len() - spelling.len() + bytes);
            assert!(CommandRequest::from_json(&padded(room)).is_ok(), "{spelling}");
            let refused = CommandRequest::from_json(&padded(room + 1)).unwrap_err();
            assert!(refused.to_string().ends_with("exceeds its byte limit."), "{refused}");
        }
    }
}
