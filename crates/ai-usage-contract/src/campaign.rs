//! The campaigns, beside the reports they are in.

use serde::Serialize;
use serde_json::{Map, Value};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::{EmptyRequest, Issue, Request};
use crate::text::trimmed;

const MAX_KEY_BYTES: usize = 64 * 1024;
const MAX_LABEL_UNITS: usize = 256;

/// The names that the user gave to campaigns. They are in the configuration of the home, and in no report.
#[derive(Clone, Copy, Debug)]
pub struct LabelOverrides;

impl Operation for LabelOverrides {
    const ID: &'static str = "campaign.labelOverrides";
    const SUMMARY: &'static str = "The names that the user gave to campaigns.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[(Family::ForbiddenDemo, 500), (Family::Unavailable, 500)];
    const MAXIMUM_ANSWER_BYTES: usize = 512 * 1024;

    type Request = EmptyRequest;
    type Answer = CampaignLabelOverrides;
}

/// Gives a campaign a name, or takes it back. The engine does it, in the configuration of the home.
#[derive(Clone, Copy, Debug)]
pub struct SetLabelOverride;

impl Operation for SetLabelOverride {
    const ID: &'static str = "campaign.setLabelOverride";
    const SUMMARY: &'static str =
        "Gives a campaign a name, or takes it back, and tells the names that campaigns have then.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = &[
        (Family::Conflict, 500),
        (Family::Forbidden, 500),
        (Family::ForbiddenDemo, 500),
        (Family::InvalidInput, 500),
    ];
    const MAXIMUM_ANSWER_BYTES: usize = LabelOverrides::MAXIMUM_ANSWER_BYTES;

    type Request = CampaignLabelRequest;
    type Answer = CampaignLabelOverrides;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CampaignLabelOverrides {
    /// In the order they were given. Each campaign is there once.
    #[schema(max_items = 5000)]
    pub campaign_label_overrides: Vec<CampaignLabelOverride>,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CampaignLabelOverride {
    #[schema(min_length = 1)]
    pub campaign_key: String,
    /// Without spaces around it.
    #[schema(min_length = 1, max_length = 256)]
    pub label: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CampaignLabelRequest {
    /// At most 64 KiB of UTF-8.
    #[schema(min_length = 1)]
    pub campaign_key: String,
    /// Null takes back the one that the campaign has.
    #[schema(required)]
    pub label: Option<NewCampaignLabel>,
}

impl Request for CampaignLabelRequest {
    const NO_OBJECT: &'static str = "Invalid campaign label mutation: expected exactly campaignKey and label";

    /// Tells the first thing that is wrong, in words that say where it is.
    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let has_others = members.len() > 2;
        let (Some(campaign_key), Some(label), false) =
            (members.remove("campaignKey"), members.remove("label"), has_others)
        else {
            return Err(vec![Issue::of_whole(Self::NO_OBJECT)]);
        };
        let read = campaign_key_of(campaign_key).and_then(|campaign_key| {
            Ok(Self {
                campaign_key,
                label: NewCampaignLabel::read(label)?,
            })
        });
        read.map_err(|defect| vec![Issue::of_whole(&format!("Invalid campaign label override: {defect}"))])
    }
}

fn campaign_key_of(value: Value) -> Result<String, String> {
    match value {
        Value::String(key) if key.len() > MAX_KEY_BYTES => Err(format!("campaignKey exceeds {MAX_KEY_BYTES} bytes")),
        Value::String(key) if !key.is_empty() => Ok(key),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Array(_) | Value::Object(_) => {
            Err("campaignKey must be a non-empty string".to_owned())
        }
    }
}

/// A name to give, without the spaces that were around it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct NewCampaignLabel(String);

impl NewCampaignLabel {
    fn read(value: Value) -> Result<Option<Self>, String> {
        let text = match value {
            Value::Null => return Ok(None),
            Value::String(text) => text,
            Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_) => {
                return Err("label must be a string".to_owned());
            }
        };
        let label = trimmed(&text);
        if label.is_empty() {
            return Err("label must not be empty".to_owned());
        }
        if label.encode_utf16().count() > MAX_LABEL_UNITS {
            return Err(format!("label exceeds {MAX_LABEL_UNITS} characters"));
        }
        Ok(Some(Self(label.to_owned())))
    }
}

impl PartialSchema for NewCampaignLabel {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .pattern(Some(r"\S"))
            .description(Some(
                "A text that is not blank. The spaces around it do not count, and at most 256 UTF-16 units are left \
                 without them.",
            ))
            .into()
    }
}

impl ToSchema for NewCampaignLabel {}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_name_is_given_without_the_spaces_around_it() {
        let longest = "🚀".repeat(128);
        for (label, given) in [
            (json!(null), None),
            (json!(" The garden\u{a0}\n"), Some("The garden")),
            // `trim` keeps this one.
            (json!("\u{85}"), Some("\u{85}")),
            (json!(format!("  {longest}\u{feff}")), Some(longest.as_str())),
        ] {
            let request = CampaignLabelRequest::decode(json!({ "campaignKey": " one ", "label": label })).unwrap();
            let expected = json!({ "campaignKey": " one ", "label": given });
            assert_eq!(serde_json::to_value(request).unwrap(), expected);
        }
    }

    /// The words are those of `parseCampaignLabelOverrideMutation` for the same requests.
    #[test]
    fn what_is_no_name_is_told_in_the_words_of_the_typescript_application() {
        const NO_MUTATION: &str = "mutation: expected exactly campaignKey and label";
        const NO_KEY: &str = "override: campaignKey must be a non-empty string";
        let of = |campaign_key: Value, label: Value| json!({ "campaignKey": campaign_key, "label": label });
        for (request, told) in [
            (json!(null), NO_MUTATION),
            (json!(["one", "One"]), NO_MUTATION),
            (json!({ "campaignKey": 7 }), NO_MUTATION),
            (json!({ "campaignKey": 7, "label": 7, "more": 1 }), NO_MUTATION),
            (of(json!(7), json!(7)), NO_KEY),
            (of(json!(""), json!("One")), NO_KEY),
            (
                of(json!("é".repeat(32_769)), json!(7)),
                "override: campaignKey exceeds 65536 bytes",
            ),
            (of(json!("one"), json!(7)), "override: label must be a string"),
            (
                of(json!("one"), json!(" \u{a0}\u{feff}\n")),
                "override: label must not be empty",
            ),
            (
                of(json!("one"), json!("a".repeat(257))),
                "override: label exceeds 256 characters",
            ),
        ] {
            let refused = CampaignLabelRequest::decode(request.clone()).unwrap_err();
            let told = Issue::of_whole(&format!("Invalid campaign label {told}"));
            assert_eq!(refused, [told], "{request}");
        }
    }
}
