//! The machines whose Sessions are in the store, and the name of this one.

use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{EmptyRequest, Issue, Request};
use crate::text::{Instant, trimmed};

/// No answer names more machines than this. It counts the others.
pub const MAX_MACHINES: usize = 100;
const MAX_MACHINE_TEXT_UNITS: usize = 512;
/// The engine takes no longer name, and counts its bytes too.
const MAX_LABEL_BYTES: usize = 240;

/// The machines that have Sessions here, and which one this is.
#[derive(Clone, Copy, Debug)]
pub struct Fleet;

impl Operation for Fleet {
    const ID: &'static str = "sync.fleet";
    const SUMMARY: &'static str = "The machines whose Sessions are in the store, and which of them this one is.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::ForbiddenDemo, 500),
        (Family::IncompatibleStore, 500),
        (Family::Unavailable, 500),
    ];

    type Request = EmptyRequest;
    type Answer = MachineFleet;
}

/// Names this machine. The engine does it, for the Sessions it has collected too.
#[derive(Clone, Copy, Debug)]
pub struct SetMachineLabel;

impl Operation for SetMachineLabel {
    const ID: &'static str = "sync.setMachineLabel";
    const SUMMARY: &'static str = "Gives this machine another name, and answers with the name it has then.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::EngineUnavailable, 500),
        (Family::Forbidden, 500),
        (Family::ForbiddenDemo, 500),
        (Family::InvalidInput, 500),
    ];

    type Request = MachineLabelRequest;
    type Answer = RenamedMachine;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MachineFleet {
    /// The machine that this store is of. It is among the others only once it has a Session.
    pub current_machine: UsageMachine,
    /// The one with the latest Session first, then by name. Each is there once.
    #[schema(max_items = 100)]
    pub machines: Vec<FleetMachine>,
    /// How many more there are.
    pub omitted_machines: Count,
    /// Stored Sessions that name no machine that can be read, and count for none.
    pub skipped: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UsageMachine {
    pub id: MachineId,
    pub label: MachineLabel,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FleetMachine {
    /// It has Sessions that were read on this machine.
    pub has_local_observed_rows: bool,
    /// It has Sessions that came in a file from another machine.
    pub has_portable_rows: bool,
    pub id: MachineId,
    /// The name it had when it was heard of last, or its identity when it had none.
    pub label: MachineLabel,
    pub last_seen_at: Instant,
    /// When its latest Session was active. Null when it has none left that counts.
    #[schema(required)]
    pub newest_session_at: Option<Instant>,
    /// The Sessions that count. One that its machine does not have any more is not among them.
    pub session_count: Count,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RenamedMachine {
    pub machine: UsageMachine,
}

/// Which machine it is. It does not change with the name.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct MachineId(String);

impl MachineId {
    pub fn new(text: String) -> Option<Self> {
        (!text.is_empty() && is_short(&text)).then_some(Self(text))
    }
}

impl PartialSchema for MachineId {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .min_length(Some(1))
            .max_length(Some(MAX_MACHINE_TEXT_UNITS))
            .into()
    }
}

impl ToSchema for MachineId {}

/// The name of a machine. It may be empty.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct MachineLabel(String);

impl MachineLabel {
    pub fn new(text: String) -> Option<Self> {
        is_short(&text).then_some(Self(text))
    }
}

impl PartialSchema for MachineLabel {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .max_length(Some(MAX_MACHINE_TEXT_UNITS))
            .into()
    }
}

impl ToSchema for MachineLabel {}

fn is_short(text: &str) -> bool {
    text.encode_utf16().count() <= MAX_MACHINE_TEXT_UNITS
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MachineLabelRequest {
    pub label: NewMachineLabel,
}

impl Request for MachineLabelRequest {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["label"]);
        let label = reader.member(&mut members, "label", |reader, value| {
            let text = reader.text(value)?;
            let label = trimmed(&text);
            if label.is_empty() {
                return reader.reject("A machine label cannot be blank.");
            }
            if label.len() > MAX_LABEL_BYTES {
                return reader.reject("A machine label exceeds its byte limit.");
            }
            Some(NewMachineLabel(label.to_owned()))
        });
        reader.finish(label.map(|label| Self { label }))
    }
}

/// A name to give, without the spaces that were around it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct NewMachineLabel(String);

impl NewMachineLabel {
    pub fn into_text(self) -> String {
        self.0
    }
}

impl PartialSchema for NewMachineLabel {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some(r"\S"))
            .description(Some(
                "A text that is not blank. The spaces around it do not count, and at most 240 bytes of UTF-8 are left \
                 without them.",
            ))
            .into()
    }
}

impl ToSchema for NewMachineLabel {}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_name_is_given_without_the_spaces_around_it() {
        let longest = "é".repeat(120);
        for (label, given) in [
            (" Study desk\u{a0}\n".to_owned(), "Study desk"),
            // `trim` keeps this one.
            ("\u{85}".to_owned(), "\u{85}"),
            ("a   b\u{0}".to_owned(), "a   b\u{0}"),
            (format!("  {longest}\u{feff}"), &longest),
        ] {
            let request = MachineLabelRequest::decode(json!({ "label": label })).unwrap();
            assert_eq!(request.label.into_text(), given);
        }
    }

    /// The words are those of `syncMachineLabelInputSchema` for the same requests.
    #[test]
    fn what_is_no_name_is_told_in_the_words_of_the_typescript_application() {
        let of_label = |message: &str| json!([{ "path": ["label"], "message": message }]);
        let blank = of_label("A machine label cannot be blank.");
        let too_long = of_label("A machine label exceeds its byte limit.");
        for (request, issues) in [
            (json!(null), json!([{ "path": [], "message": "Expected object" }])),
            (
                json!(["Study desk"]),
                json!([{ "path": [], "message": "Expected object" }]),
            ),
            (json!({}), of_label("Missing key")),
            (json!({ "label": null }), of_label("Expected string")),
            (json!({ "label": 7 }), of_label("Expected string")),
            (json!({ "label": "" }), blank.clone()),
            (json!({ "label": " \u{a0}\u{feff}\n" }), blank),
            (json!({ "label": "a".repeat(241) }), too_long.clone()),
            (json!({ "label": format!("{}a", "é".repeat(120)) }), too_long),
            (
                json!({ "other": 1, "label": "", "more": 2 }),
                json!([
                    { "path": ["other"], "message": "Expected no excess property" },
                    { "path": ["more"], "message": "Expected no excess property" },
                    { "path": ["label"], "message": "A machine label cannot be blank." },
                ]),
            ),
        ] {
            let refused = MachineLabelRequest::decode(request.clone()).unwrap_err();
            assert_eq!(serde_json::to_value(refused).unwrap(), issues, "{request}");
        }
    }

    #[test]
    fn a_machine_is_named_as_the_contract_allows() {
        let longest = "é".repeat(512);
        assert_eq!(MachineId::new(String::new()), None);
        assert_eq!(MachineLabel::new(String::new()), Some(MachineLabel(String::new())));
        assert!(MachineId::new(longest.clone()).is_some() && MachineLabel::new(longest).is_some());
        // Two units of a JavaScript text each.
        assert_eq!(MachineLabel::new("🖥".repeat(257)), None);
        assert_eq!(MachineId::new("a".repeat(513)), None);
    }
}
