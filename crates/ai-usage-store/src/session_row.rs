//! A Session as a published revision holds it: a usage row with what a list shows, searches and sorts of it.
//!
//! A row is judged again each time it is read. One that breaks a rule fails the whole read: a page without it would say
//! less than what was used. The Rust counterpart of `SessionPresentationRowSchema` of `packages/report-core`.

use ai_usage_domain::json_input::{from_str, is_out_of_range};
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::text::trimmed;
use serde_json::{Map, Value};

use crate::StoreFailure;
use crate::text_order::TextOrder;
use crate::usage_row::{has_valid_totals, is_count, is_valid_member, number};

const MAX_CAMPAIGN_KEY_UNITS: usize = 4096;

/// The members of every row. The others may be absent.
const REQUIRED: [&str; 40] = [
    "activeDate",
    "activeTime",
    "calls",
    "costActual",
    "costApprox",
    "costKnown",
    "date",
    "durationMs",
    "endDate",
    "freshTokens",
    "harness",
    "lineDelta",
    "linesAdded",
    "linesDeleted",
    "model",
    "modelKey",
    "modelLabel",
    "name",
    "project",
    "projectKey",
    "projectLabel",
    "provider",
    "providerDisplay",
    "rowId",
    "searchText",
    "sessionLabel",
    "sortDate",
    "sortHarness",
    "sortMachine",
    "sortModel",
    "sortProject",
    "sortProvider",
    "sortSession",
    "tokCr",
    "tokCw",
    "tokIn",
    "tokOut",
    "tokenTotal",
    "tools",
    "turns",
];

/// The members that belong to the store and not to a report.
const OF_THE_STORE: [&str; 4] = ["contentHash", "rowKey", "sourceFingerprint", "status"];

/// A row of a revision that keeps every rule, or the row that stands for a whole campaign.
#[derive(Clone, Debug, PartialEq)]
pub struct SessionRow(Map<String, Value>);

impl SessionRow {
    /// Reads the text of `row_json`.
    pub fn parse(json: &str, order: &TextOrder) -> Result<Self, StoreFailure> {
        match from_str(json) {
            Ok(Value::Object(members)) => Self::of_members(members, order),
            Ok(_) => Err(Self::invalid()),
            Err(error) => Err(StoreFailure::corrupt(format!(
                "Report revision contains an invalid session presentation row: {error}"
            ))),
        }
    }

    pub(crate) fn of_members(members: Map<String, Value>, order: &TextOrder) -> Result<Self, StoreFailure> {
        if is_valid(&members, order) {
            return Ok(Self(members));
        }
        Err(Self::invalid())
    }

    pub const fn members(&self) -> &Map<String, Value> {
        &self.0
    }

    pub fn into_members(self) -> Map<String, Value> {
        self.0
    }

    pub fn text(&self, name: &str) -> Option<&str> {
        self.0.get(name).and_then(Value::as_str)
    }

    /// A text of its source, unless it says nothing of it.
    pub fn source_text(&self, name: &str) -> Option<&str> {
        self.0.get("source")?.get(name)?.as_str()
    }

    /// The campaign that the row names itself a part of.
    pub fn campaign_key(&self) -> String {
        let machine_id = self.source_text("machineId").unwrap_or("local");
        let harness = self
            .source_text("harnessKey")
            .or(self.text("harness"))
            .unwrap_or_default();
        let root = self
            .source_text("rootSourceSessionId")
            .or(self.source_text("sourceSessionId"))
            .or(self.text("rowId"))
            .unwrap_or_default();
        [machine_id, harness, root].join(":")
    }

    fn invalid() -> StoreFailure {
        StoreFailure::corrupt("Report revision contains an invalid session presentation row")
    }
}

fn is_valid(row: &Map<String, Value>, order: &TextOrder) -> bool {
    REQUIRED.iter().all(|name| row.contains_key(*name))
        && row.iter().all(|(name, value)| is_member(name, value, order))
        // An origin that is missing is explained, one that is there is not.
        && !(row.contains_key("origin") && row.contains_key("originProvenance"))
        // The sums of a campaign are not those of the row it is shown as.
        && (row.contains_key("campaignKey") || has_valid_totals(row))
        && has_known_subtotal(row, "campaignActualUnknownCount", "costActual")
        && has_known_subtotal(row, "campaignQuotaUnknownCount", "costQuota")
        && has_matching_price(row)
}

pub(crate) fn is_member(name: &str, value: &Value, order: &TextOrder) -> bool {
    match name {
        "activeTime" => value.is_null() || value.is_number(),
        "campaignActualUnknownCount" | "campaignQuotaUnknownCount" => is_count(value) && number(Some(value)) >= 1.0,
        "campaignClassifierCount" | "campaignClassifierFreshTokens" | "campaignTotalCount" | "campaignVisibleCount" => {
            is_count(value)
        }
        "campaignKey" => value.as_str().is_some_and(is_campaign_key),
        "modelKey" | "modelLabel" | "projectKey" | "projectLabel" | "providerDisplay" | "searchText"
        | "sortHarness" | "sortMachine" | "sortModel" | "sortProject" | "sortProvider" | "sortSession" => {
            value.is_string()
        }
        "priceMeasurement" => is_price(value),
        "rowId" => value.as_str().is_some_and(|id| !id.is_empty()),
        "sortDate" => value.is_number(),
        _ => !OF_THE_STORE.contains(&name) && is_valid_member(name, value, order),
    }
}

fn is_campaign_key(key: &str) -> bool {
    !key.is_empty() && key.encode_utf16().count() <= MAX_CAMPAIGN_KEY_UNITS && trimmed(key) == key
}

/// Members that said nothing of a cost are only counted beside the sum of the others.
fn has_known_subtotal(row: &Map<String, Value>, count: &str, sum: &str) -> bool {
    !row.contains_key(count) || row.get(sum).is_some_and(|sum| !sum.is_null())
}

fn has_matching_price(row: &Map<String, Value>) -> bool {
    let Some(price) = row.get("priceMeasurement") else {
        return !row.contains_key("campaignVisibleCount");
    };
    let is_partial = price.get("state").and_then(Value::as_str) == Some("partially measured");
    price.get("knownCost").and_then(Value::as_f64) == row.get("costApprox").and_then(Value::as_f64)
        && row.get("costKnown") == Some(&Value::Bool(!is_partial))
}

fn is_price(value: &Value) -> bool {
    let of = |name: &str| value.get(name).and_then(Value::as_f64);
    let (Some(cost), Some(tokens), Some(state)) = (
        of("knownCost"),
        of("unpricedFreshTokens"),
        value.get("state").and_then(Value::as_str),
    ) else {
        return false;
    };
    let is_consistent = match state {
        "measured" => cost > 0.0 && tokens == 0.0,
        "partially measured" => cost >= 0.0,
        "zero" => cost == 0.0 && tokens == 0.0,
        _ => false,
    };
    is_consistent
        && value.get("unpricedFreshTokens").is_some_and(is_count)
        && value
            .as_object()
            .is_some_and(|members| members.len() == 3 && !is_out_of_range(value))
}

/// The members that a price is written as.
pub(crate) fn price_value(price: ApiPrice) -> Result<Value, StoreFailure> {
    serde_json::to_value(price).map_err(|error| StoreFailure::corrupt(error.to_string()))
}
