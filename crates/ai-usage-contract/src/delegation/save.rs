//! Writing the settings of the accounts, of the checkouts and of the delegations.

use ai_usage_domain::json_input::is_out_of_range;
use ai_usage_domain::json_output::stringify;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::openapi::schema::{AdditionalProperties, ArrayBuilder, ObjectBuilder, OneOfBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{SettingIssue, WRITE_FAMILIES};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};

const MAX_BYTES: usize = 48 * 1024;
const MAX_EXECUTORS: usize = 64;
const MAX_REVIEW_TARGETS: usize = 32;
const MAX_REVISION_UNITS: usize = 64;

/// Writes sections of the settings.
#[derive(Clone, Copy, Debug)]
pub struct SaveSettings;

impl Operation for SaveSettings {
    const ID: &'static str = "delegation.saveSettings";
    const SUMMARY: &'static str =
        "Writes sections of the settings, all of them or none. Another change since they were read is a conflict.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = WRITE_FAMILIES;

    type Request = SettingsChange;
    type Answer = SavedSettings;
}

/// At least one section, and at most 48 KiB of JSON. A section that is left out stays as it is.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsChange {
    /// The section `delegation`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub delegation: Option<SettingsPart>,
    /// The list `routing.executors`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 64)]
    pub executors: Option<Vec<SettingsPart>>,
    /// The `revision` of `delegation.settings` that the change was made from.
    #[schema(min_length = 1, max_length = 64)]
    pub expected_revision: String,
    /// The list `routing.reviewTargets`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 32)]
    pub review_targets: Option<Vec<SettingsPart>>,
}

/// An object of the settings, as it is in their file. The engine reads it, and says what is wrong with it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct SettingsPart(Map<String, Value>);

impl SettingsPart {
    /// Any object of JSON. What is no JSON at all, for a number that no double holds, is told first.
    fn read(reader: &mut Reader, value: Value) -> Option<Self> {
        if holds_no_json(&value) {
            return reader
                .refuse("a finite, acyclic JSON value without files, streams, dates, class instances, or accessors.");
        }
        match value {
            Value::Object(members) => Some(Self(members)),
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Array(_) => {
                reader.refuse("object")
            }
        }
    }

    /// Whether a text or a name in it has U+FFFD, which is also what half of a character reads as.
    pub fn has_lost_text(&self) -> bool {
        self.0.iter().any(has_lost_member)
    }
}

fn holds_no_json(value: &Value) -> bool {
    is_out_of_range(value)
        || match value {
            Value::Array(items) => items.iter().any(holds_no_json),
            Value::Object(members) => members.values().any(holds_no_json),
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => false,
        }
}

fn has_lost_member((name, member): (&String, &Value)) -> bool {
    name.contains(char::REPLACEMENT_CHARACTER) || is_lost(member)
}

fn is_lost(value: &Value) -> bool {
    match value {
        Value::String(text) => text.contains(char::REPLACEMENT_CHARACTER),
        Value::Array(items) => items.iter().any(is_lost),
        Value::Object(members) => members.iter().any(has_lost_member),
        Value::Null | Value::Bool(_) | Value::Number(_) => false,
    }
}

/// The client that is made from the description has no value of any form, so this one is told as deep as the settings go:
/// `delegation.rules[].routes.accountScopes[]` is the deepest. The server takes any object.
impl PartialSchema for SettingsPart {
    fn schema() -> RefOr<Schema> {
        let scalars = || list(json([]));
        let leaves = || table(json([scalars()])).into();
        let entry = table(json([scalars(), leaves()])).into();
        table(json([list(json([entry])), leaves()]))
            .description(Some(
                "An object of the settings, as it is in their file. The engine reads it, and says what is wrong with it.",
            ))
            .into()
    }
}

impl ToSchema for SettingsPart {}

/// A text, a number, a boolean, a null, or one of the others.
fn json<const OTHERS: usize>(others: [RefOr<Schema>; OTHERS]) -> RefOr<Schema> {
    let scalars = [Type::String, Type::Number, Type::Boolean, Type::Null];
    let scalars = scalars.map(|of| ObjectBuilder::new().schema_type(of).into());
    let choices = scalars.into_iter().chain(others);
    choices.fold(OneOfBuilder::new(), OneOfBuilder::item).into()
}

fn list(item: RefOr<Schema>) -> RefOr<Schema> {
    ArrayBuilder::new().items(item).into()
}

fn table(member: RefOr<Schema>) -> ObjectBuilder {
    ObjectBuilder::new().additional_properties(Some(AdditionalProperties::RefOr(member)))
}

impl Request for SettingsChange {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(
            &members,
            &["delegation", "executors", "expectedRevision", "reviewTargets"],
        );
        let delegation = reader.optional_member(&mut members, "delegation", SettingsPart::read);
        let executors = reader.optional_member(&mut members, "executors", parts(MAX_EXECUTORS));
        let expected_revision = reader.member(&mut members, "expectedRevision", |reader, value| {
            reader.bounded_text(value, 1, MAX_REVISION_UNITS)
        });
        let review_targets = reader.optional_member(&mut members, "reviewTargets", parts(MAX_REVIEW_TARGETS));
        let change = || {
            Some(Self {
                delegation: delegation?,
                executors: executors?,
                expected_revision: expected_revision?,
                review_targets: review_targets?,
            })
        };
        let change = reader.finish(change())?;
        match change.broken_rule() {
            Some(rule) => Err(vec![Issue::of_whole(rule)]),
            None => Ok(change),
        }
    }
}

fn parts(maximum: usize) -> impl FnOnce(&mut Reader, Value) -> Option<Vec<SettingsPart>> {
    move |reader, value| {
        if value.is_array() {
            return reader.list(value, maximum, SettingsPart::read);
        }
        reader.refuse("array | undefined")
    }
}

impl SettingsChange {
    /// What the change has to be as a whole, once each member is right by itself.
    fn broken_rule(&self) -> Option<&'static str> {
        if self.delegation.is_none() && self.executors.is_none() && self.review_targets.is_none() {
            return Some("A save names at least one section.");
        }
        let bytes = serde_json::to_value(self).map_or(usize::MAX, |change| stringify(&change).len());
        (bytes > MAX_BYTES).then_some("The settings exceed their byte bound.")
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SavedSettings {
    /// None. What is wrong is told by a refusal, and then nothing is written.
    #[schema(max_items = 256)]
    pub issues: Vec<SettingIssue>,
    #[schema(inline)]
    pub result: SavedSettingsResult,
    /// Of the settings as they are now.
    #[schema(min_length = 1, max_length = 64)]
    pub revision: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SavedSettingsResult {
    Written,
}
