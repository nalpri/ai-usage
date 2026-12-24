//! The campaigns, beside the reports they are in.

use serde::Serialize;
use utoipa::ToSchema;

use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::EmptyRequest;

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
