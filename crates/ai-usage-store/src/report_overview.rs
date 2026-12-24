//! What the overview of a report is made from. The Rust counterpart of the overview reads of
//! `packages/usage-store/src/focused-report-query-sqlite.ts`.
//!
//! The Overview page looks at each Session in several ways at once, so [`overview_rows`] gives every row of a revision,
//! with only what these need of it. The other pages ask for less, which SQLite sums itself: see [`sums`].

pub mod sums;

use ai_usage_domain::campaigns::CampaignFact;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::from_str;
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_domain::usage_row::{
    ModelContribution, ModelSegment, OriginProvenance, SessionOrigin, contributions_of, unsegmented_model,
};
use rusqlite::types::Value as Binding;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::StoreFailure;
use crate::served::{ServedRevision, text};
use crate::session_filter::{LocalTimeCell, SessionFilter, placeholders};
use crate::session_row::{SessionRow, is_member};
use crate::text_order::TextOrder;
use crate::usage_row::{has_source_identity, has_valid_totals, is_source_member, number};

/// What a report holds at most.
const MAX_ROWS: usize = 50_000;

/// Every Session of a revision, in order, and which campaign each belongs to.
#[derive(Debug, Default)]
pub struct OverviewRows {
    pub rows: Vec<OverviewRow>,
    pub facts: Vec<CampaignFact>,
}

/// A Session with what an overview counts of it. Tokens are summed as doubles, as the TypeScript application does.
#[derive(Clone, Debug)]
pub struct OverviewRow {
    pub ordinal: i64,
    /// Whether it passes the filter, whose period is left out.
    pub is_kept: bool,
    pub harness: String,
    pub label: String,
    /// `None` when nothing says which machine it is.
    pub machine_id: Option<String>,
    pub machine_label: String,
    pub model_key: String,
    /// As it is shown.
    pub provider: String,
    pub project_key: String,
    pub project_label: String,
    pub origin: Option<SessionOrigin>,
    /// Why there is no origin.
    pub origin_cause: Option<Result<OriginProvenance, UnknownCause>>,
    /// The member as it is stored.
    pub active_date: Value,
    /// Milliseconds since 1970.
    pub active_time: Option<f64>,
    pub sort_date: f64,
    pub cost_actual: Option<f64>,
    pub cost_approx: f64,
    pub is_cost_known: bool,
    /// The outer `None` is a harness that has no such thing.
    pub cost_quota: Option<Option<f64>>,
    /// Of all its models together.
    pub price: ApiPrice,
    /// The fresh tokens that the row itself says have no price, or else those of its price.
    pub unpriced_fresh_tokens: f64,
    pub models: Vec<ModelContribution>,
    pub duration_ms: Option<f64>,
    pub lines: LineCounts,
    pub counters: Counters,
    pub is_ambiguous: bool,
    pub is_partial: bool,
    pub is_usage_unavailable: bool,
    /// Whether it has the shape of a Codex Session that counts as a part of the one it was forked from.
    pub is_owned_by_root: bool,
}

/// A stored cause that is none of those known. It only matters to an answer that names it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct UnknownCause;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LineCounts {
    pub delta: Option<f64>,
    pub added: Option<f64>,
    pub deleted: Option<f64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Counters {
    pub calls: f64,
    pub turns: f64,
    pub tools: f64,
    pub tok_in: f64,
    pub tok_out: f64,
    pub tok_cr: f64,
    pub tok_cw: f64,
    pub fresh_tokens: f64,
    pub token_total: f64,
    pub rtk_command_count: f64,
    pub rtk_input_tokens: f64,
    pub rtk_output_tokens: f64,
    pub rtk_saved_tokens: f64,
}

/// Reads every row of the revision. `zone` is the time zone of the report.
pub fn overview_rows(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
    zone: &ReportTimeZone,
    order: &TextOrder,
) -> Result<OverviewRows, StoreFailure> {
    let sql = format!(
        "SELECT ordinal, row_json FROM session_rows ORDER BY ordinal LIMIT {}",
        MAX_ROWS + 1
    );
    let mut overview = OverviewRows::default();
    revision.query(&sql, Vec::new(), |row| {
        if overview.rows.len() == MAX_ROWS {
            return Err(StoreFailure::corrupt(format!(
                "Advanced Overview exceeds the {MAX_ROWS}-row snapshot ceiling"
            )));
        }
        let members = members_of(&text(row, "row_json")?, order)?;
        let read = OverviewRow::of_members(row.get("ordinal")?, &members)?;
        let fact = fact_of(&members, &read)?;
        let is_kept = filter.keeps(&members, &read, &fact, zone)?;
        overview.rows.push(OverviewRow { is_kept, ..read });
        overview.facts.push(fact);
        Ok(())
    })?;
    Ok(overview)
}

/// The rows of these Sessions as campaigns: each with the members that are given in place of its own, and without those
/// that a campaign does not take from its root.
pub fn campaign_rows(
    revision: &ServedRevision<'_>,
    campaigns: Vec<(i64, Map<String, Value>)>,
    order: &TextOrder,
) -> Result<Vec<SessionRow>, StoreFailure> {
    if campaigns.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "SELECT ordinal, row_json FROM session_rows WHERE ordinal IN ({})",
        placeholders(campaigns.len())
    );
    let ordinals = campaigns
        .iter()
        .map(|(ordinal, _)| Binding::Integer(*ordinal))
        .collect();
    let mut roots = std::collections::HashMap::with_capacity(campaigns.len());
    revision.query(&sql, ordinals, |row| {
        let ordinal: i64 = row.get(0)?;
        roots.insert(ordinal, SessionRow::parse(&text(row, 1)?, order)?);
        Ok(())
    })?;
    campaigns
        .into_iter()
        .map(|(ordinal, members)| {
            let root = roots
                .get(&ordinal)
                .ok_or_else(|| StoreFailure::corrupt("Report revision omitted the root of a campaign"))?;
            let mut row = root.members().clone();
            row.shift_remove("modelSegments");
            row.shift_remove("costQuota");
            row.extend(members);
            SessionRow::of_members(row, order)
        })
        .collect()
}

/// The members of a stored row. One that breaks a rule fails the whole read, unless the rule is of a member that an
/// overview does not count: that one is judged when the row is shown. The TypeScript application skips the same rules, for
/// the time that they take.
fn members_of(json: &str, order: &TextOrder) -> Result<Map<String, Value>, StoreFailure> {
    match from_str(json) {
        Ok(Value::Object(members)) if has_valid_counts(&members, order) => Ok(members),
        Ok(Value::Object(members)) => SessionRow::of_members(members, order).map(SessionRow::into_members),
        // The reader of rows knows how to say what is wrong.
        Ok(_) | Err(_) => SessionRow::parse(json, order).map(SessionRow::into_members),
    }
}

/// The members of every row that an overview counts, or names a Session or a group by.
const COUNTED: [&str; 28] = [
    "activeTime",
    "calls",
    "costActual",
    "costApprox",
    "costKnown",
    "durationMs",
    "freshTokens",
    "harness",
    "lineDelta",
    "linesAdded",
    "linesDeleted",
    "model",
    "modelKey",
    "name",
    "projectKey",
    "projectLabel",
    "providerDisplay",
    "rowId",
    "searchText",
    "sessionLabel",
    "sortDate",
    "tokCr",
    "tokCw",
    "tokIn",
    "tokOut",
    "tokenTotal",
    "tools",
    "turns",
];

fn has_valid_counts(row: &Map<String, Value>, order: &TextOrder) -> bool {
    COUNTED.iter().all(|name| row.contains_key(*name))
        && row.iter().all(|(name, value)| match name.as_str() {
            "modelLabel" | "originProvenance" | "project" | "projectGroupId" | "projectSourceId" | "provider"
            | "rawProject" | "sortHarness" | "sortMachine" | "sortModel" | "sortProject" | "sortProvider"
            | "sortSession" | "subagent" | "titleSource" => true,
            // Two of these are compared below, and no two objects are the same to JavaScript.
            "activeDate" | "date" | "endDate" => !(value.is_object() || value.is_array()),
            "source" => value
                .as_object()
                .is_some_and(|source| has_valid_identity(source, order)),
            // What only the row of a campaign has is checked with the rest of it.
            "priceMeasurement" => false,
            name => !name.starts_with("campaign") && is_member(name, value, order),
        })
        && has_valid_totals(row)
}

fn has_valid_identity(source: &Map<String, Value>, order: &TextOrder) -> bool {
    has_source_identity(source)
        && source.iter().all(|(name, value)| match name.as_str() {
            "artifactPath" | "delegatedSessions" | "launchMode" | "sourcePath" | "vcs" => true,
            name => is_source_member(name, value, order),
        })
}

fn text_of(members: &Map<String, Value>, name: &str) -> String {
    members.get(name).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn flag_of(members: &Map<String, Value>, name: &str) -> bool {
    members.get(name) == Some(&Value::Bool(true))
}

fn number_of(members: &Map<String, Value>, name: &str) -> f64 {
    number(members.get(name))
}

fn known_number(members: &Map<String, Value>, name: &str) -> Option<f64> {
    members.get(name).and_then(Value::as_f64)
}

/// A member that was judged already, in the shape of this program.
fn read_as<T: DeserializeOwned>(value: &Value) -> Result<T, StoreFailure> {
    T::deserialize(value).map_err(|error| StoreFailure::corrupt(error.to_string()))
}

fn segments_of(row: &Map<String, Value>) -> Result<Vec<ModelSegment>, StoreFailure> {
    let segments: Vec<ModelSegment> = row.get("modelSegments").map(read_as).transpose()?.unwrap_or_default();
    if !segments.is_empty() {
        return Ok(segments);
    }
    let named: Vec<String> = row.get("models").map(read_as).transpose()?.unwrap_or_default();
    let model = text_of(row, "model");
    let count = |name: &str| row.get(name).map_or(Ok(0), whole);
    Ok(vec![ModelSegment {
        cost_approx: number_of(row, "costApprox"),
        cost_known: flag_of(row, "costKnown"),
        model: unsegmented_model(&model, &named).to_owned(),
        tok_cr: count("tokCr")?,
        tok_cw: count("tokCw")?,
        tok_in: count("tokIn")?,
        tok_out: count("tokOut")?,
    }])
}

/// A counter that was judged already, however JSON spells it.
fn whole(value: &Value) -> Result<u64, StoreFailure> {
    if !crate::usage_row::is_count(value) {
        return Err(StoreFailure::corrupt("Report revision contains no usable counter"));
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number within the exact doubles"
    )]
    Ok(number(Some(value)) as u64)
}

impl OverviewRow {
    fn of_members(ordinal: i64, row: &Map<String, Value>) -> Result<Self, StoreFailure> {
        let source = row.get("source").and_then(Value::as_object);
        let of_source = |name: &str| source.and_then(|source| source.get(name)).and_then(Value::as_str);
        let priced = |error: ai_usage_domain::provenance::InvalidPrice| StoreFailure::corrupt(error.to_string());
        let segments = segments_of(row)?;
        let prices: Result<Vec<ApiPrice>, _> = segments.iter().map(ModelSegment::api_price).collect();
        let price = ApiPrice::combine(prices.map_err(priced)?).map_err(priced)?;
        let is_cost_known = flag_of(row, "costKnown");
        let is_usage_unavailable = flag_of(row, "usageUnavailable");
        #[expect(
            clippy::cast_precision_loss,
            reason = "a price holds no number past the exact doubles"
        )]
        let unpriced = price.unpriced_fresh_tokens as f64;
        Ok(Self {
            ordinal,
            is_kept: false,
            harness: text_of(row, "harness"),
            label: text_of(row, "sessionLabel"),
            machine_id: of_source("machineId").map(str::to_owned),
            machine_label: of_source("machineLabel").unwrap_or_default().to_owned(),
            model_key: text_of(row, "modelKey"),
            provider: text_of(row, "providerDisplay"),
            project_key: text_of(row, "projectKey"),
            project_label: text_of(row, "projectLabel"),
            origin: row.get("origin").map(read_as).transpose()?,
            origin_cause: row
                .get("originProvenance")
                .map(|cause| OriginProvenance::deserialize(cause).map_err(|_| UnknownCause)),
            active_date: row.get("activeDate").cloned().unwrap_or_default(),
            active_time: known_number(row, "activeTime"),
            sort_date: number_of(row, "sortDate"),
            cost_actual: known_number(row, "costActual"),
            cost_approx: number_of(row, "costApprox"),
            is_cost_known,
            cost_quota: row.get("costQuota").map(Value::as_f64),
            price,
            unpriced_fresh_tokens: row
                .get("priceMeasurement")
                .and_then(|price| price.get("unpricedFreshTokens"))
                .and_then(Value::as_f64)
                .unwrap_or(unpriced),
            models: contributions_of(&segments).map_err(priced)?,
            duration_ms: known_number(row, "durationMs"),
            lines: LineCounts {
                delta: known_number(row, "lineDelta"),
                added: known_number(row, "linesAdded"),
                deleted: known_number(row, "linesDeleted"),
            },
            counters: Counters::of_members(row),
            is_ambiguous: flag_of(row, "ambiguous"),
            is_partial: flag_of(row, "partial"),
            is_usage_unavailable,
            is_owned_by_root: of_source("harnessKey") == Some("codex")
                && is_usage_unavailable
                && is_cost_known
                && of_source("parentSourceSessionId").is_some()
                && !row.contains_key("modelSegments"),
        })
    }
}

impl Counters {
    fn of_members(row: &Map<String, Value>) -> Self {
        Self {
            calls: number_of(row, "calls"),
            turns: number_of(row, "turns"),
            tools: number_of(row, "tools"),
            tok_in: number_of(row, "tokIn"),
            tok_out: number_of(row, "tokOut"),
            tok_cr: number_of(row, "tokCr"),
            tok_cw: number_of(row, "tokCw"),
            fresh_tokens: number_of(row, "freshTokens"),
            token_total: number_of(row, "tokenTotal"),
            rtk_command_count: number_of(row, "rtkCommandCount"),
            rtk_input_tokens: number_of(row, "rtkInputTokens"),
            rtk_output_tokens: number_of(row, "rtkOutputTokens"),
            rtk_saved_tokens: number_of(row, "rtkSavedTokens"),
        }
    }
}

fn fact_of(row: &Map<String, Value>, read: &OverviewRow) -> Result<CampaignFact, StoreFailure> {
    let source = row.get("source").and_then(Value::as_object);
    let of_source = |name: &str| Some(source?.get(name)?.as_str()?.to_owned());
    Ok(CampaignFact {
        machine_id: read.machine_id.clone(),
        harness_key: of_source("harnessKey").unwrap_or_else(|| read.harness.clone()),
        source_session_id: of_source("sourceSessionId"),
        root_source_session_id: of_source("rootSourceSessionId"),
        row_id: text_of(row, "rowId"),
        is_classifier: read.origin == Some(SessionOrigin::Classifier),
    })
}

impl SessionFilter {
    /// Whether a row passes, by its own members and not by the columns made from them. The period is left out.
    fn keeps(
        &self,
        members: &Map<String, Value>,
        row: &OverviewRow,
        fact: &CampaignFact,
        zone: &ReportTimeZone,
    ) -> Result<bool, StoreFailure> {
        let is_any_of = |values: &[String], value: &str| values.is_empty() || values.iter().any(|each| each == value);
        let text = members.get("searchText").and_then(Value::as_str).unwrap_or_default();
        if !text.contains(&self.text)
            || !is_any_of(&self.harnesses, &row.harness)
            || !is_any_of(&self.machine_ids, row.machine_id.as_deref().unwrap_or_default())
        {
            return Ok(false);
        }
        if let Some(cell) = self.local_time {
            let Some(time) = row.active_time else {
                return Ok(false);
            };
            let at = instant_of(time)?;
            let is_then = zone.weekday_and_hour(at);
            if (LocalTimeCell {
                hour: is_then.hour,
                weekday: is_then.weekday,
            }) != cell
            {
                return Ok(false);
            }
        }
        let is_model = || {
            let named = members
                .get("models")
                .and_then(Value::as_array)
                .filter(|named| !named.is_empty());
            let named: Vec<&str> = match named {
                Some(named) => named.iter().filter_map(Value::as_str).collect(),
                None => members.get("model").and_then(Value::as_str).into_iter().collect(),
            };
            row.models.iter().any(|model| self.model_keys.contains(&model.key))
                || named.into_iter().any(|name| {
                    self.model_keys
                        .contains(&ai_usage_domain::model_identity::group_key(name))
                })
        };
        Ok(row
            .origin
            .is_none_or(|origin| self.origins.is_empty() || self.origins.contains(&origin))
            && (self.campaign_keys.is_empty() || self.campaign_keys.contains(&fact.campaign_key()))
            && is_any_of(&self.providers, &row.provider)
            && (self.model_keys.is_empty() || is_model())
            && is_any_of(&self.project_keys, &row.project_key))
    }
}

/// A stored number as the moment that a JavaScript date makes of it.
pub fn instant_of(ms: f64) -> Result<Instant, StoreFailure> {
    const MAX_MS: f64 = 8_640_000_000_000_000.0;
    #[expect(clippy::cast_possible_truncation, reason = "within the range of dates")]
    let whole = (ms.abs() <= MAX_MS).then_some(ms as i64);
    whole
        .and_then(Instant::from_ms)
        .ok_or_else(|| StoreFailure::corrupt("Served report revision holds no usable date"))
}
