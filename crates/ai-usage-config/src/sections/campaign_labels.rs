//! The names people gave to campaigns.

use std::collections::HashSet;

use serde::Serialize;

use crate::field::{Field, Parsed};
use crate::vocabulary::{trimmed, units};

const MAXIMUM_ENTRIES: usize = 5000;
const MAXIMUM_KEY_BYTES: usize = 64 * 1024;
const MAXIMUM_LABEL_UNITS: usize = 256;
const MAXIMUM_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CampaignLabel {
    pub campaign_key: String,
    pub label: String,
}

/// Exactly a key and a label in each entry, each key once, every label already trimmed.
pub(crate) fn parse(field: &Field<'_>) -> Parsed<Vec<CampaignLabel>> {
    let mut keys = HashSet::new();
    let mut labels = Vec::new();
    for entry in field.items_up_to(MAXIMUM_ENTRIES)? {
        let members = entry.members()?;
        members.only(&["campaignKey", "label"])?;
        let key = members.required("campaignKey")?;
        let campaign_key = key.text_that(|key| !key.is_empty() && key.len() <= MAXIMUM_KEY_BYTES)?;
        if !keys.insert(campaign_key.clone()) {
            return key.refused();
        }
        let label = members.required("label")?.text_that(is_stored_label)?;
        labels.push(CampaignLabel { campaign_key, label });
    }
    if serde_json::to_string(&labels).is_ok_and(|text| text.len() <= MAXIMUM_BYTES) {
        Ok(labels)
    } else {
        field.refused()
    }
}

fn is_stored_label(label: &str) -> bool {
    !label.is_empty() && trimmed(label) == label && units(label) <= MAXIMUM_LABEL_UNITS
}
