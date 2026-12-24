//! The Sessions of a published revision: the campaigns of a page, the Sessions of a campaign, the ones before and after a
//! Session, and one alone. The Rust counterpart of `packages/usage-store/src/session-query-sqlite.ts`.
//!
//! SQLite filters, sums and sorts. Only the rows that are shown are read whole.

use std::collections::HashMap;
use std::fmt::Display;

use ai_usage_domain::campaigns::CampaignChronology;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::from_str;
use ai_usage_domain::provenance::{ApiPrice, ApiPriceState};
use ai_usage_domain::served_row::SortField;
use ai_usage_domain::usage_row::ModelSegment;
use rusqlite::types::{Value as Binding, ValueRef};
use rusqlite::{Row, RowIndex};
use serde_json::{Map, Value};

use crate::StoreFailure;
use crate::served::{ServedRevision, number, optional_number, optional_text, text};
use crate::session_filter::{Condition, SessionFilter, SessionSort, order, placeholders, text as text_binding};
use crate::session_row::{SessionRow, price_value};
use crate::text_order::TextOrder;

mod sql;

/// How many campaigns and how many Sessions pass a filter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SessionTotals {
    pub campaigns: u64,
    pub sessions: u64,
}

/// A campaign in its place in a list, with the sums of its Sessions that pass the filter.
#[derive(Clone, Debug, PartialEq)]
pub struct CampaignItem {
    key: String,
    root_ordinal: i64,
    latest_active_date: Option<String>,
    counters: [f64; COUNTERS.len()],
    measures: [Option<f64>; MEASURES.len()],
    flags: [bool; FLAGS.len()],
}

/// The sums that every campaign has: the member of its row and the column.
const COUNTERS: [(&str, &str); 17] = [
    ("calls", "calls"),
    ("campaignClassifierCount", "classifier_count"),
    ("campaignClassifierFreshTokens", "classifier_fresh_tokens"),
    ("campaignVisibleCount", "visible_count"),
    ("freshTokens", "fresh_tokens"),
    ("rtkCommandCount", "rtk_command_count"),
    ("rtkInputTokens", "rtk_input_tokens"),
    ("rtkOutputTokens", "rtk_output_tokens"),
    ("rtkSavedTokens", "rtk_saved_tokens"),
    ("sortDate", "sort_date"),
    ("tokCr", "tok_cr"),
    ("tokCw", "tok_cw"),
    ("tokIn", "tok_in"),
    ("tokOut", "tok_out"),
    ("tokenTotal", "token_total"),
    ("tools", "tools"),
    ("turns", "turns"),
];

/// What may not be known.
const MEASURES: [(&str, &str); 6] = [
    ("activeTime", "latest_active_time"),
    ("campaignTotalCount", "total_count"),
    ("durationMs", "duration_ms"),
    ("lineDelta", "line_delta"),
    ("linesAdded", "lines_added"),
    ("linesDeleted", "lines_deleted"),
];

const FLAGS: [(&str, &str); 3] = [
    ("ambiguous", "ambiguous"),
    ("partial", "partial"),
    ("usageUnavailable", "usage_unavailable"),
];

/// A campaign as a page shows it.
#[derive(Clone, Debug, PartialEq)]
pub struct ServedCampaign {
    pub key: String,
    /// Of every Session of the campaign, whether it passes the filter or not.
    pub chronology: CampaignChronology,
    /// The root, with the sums of the campaign in place of its own.
    pub row: SessionRow,
}

impl ServedCampaign {
    /// Whether its rows say how many Sessions it has, and it has as many.
    pub fn is_whole(&self) -> bool {
        let counted = u32::try_from(self.chronology.session_count).ok().map(f64::from);
        let named = self.row.members().get("campaignTotalCount").and_then(Value::as_f64);
        named.is_some() && named == counted
    }
}

/// Some Sessions of a campaign, other than its root.
#[derive(Clone, Debug, PartialEq)]
pub struct CampaignChildren {
    /// The Sessions that pass the filter, and every automated review.
    pub shown: u64,
    /// Only the ones that pass the filter.
    pub matched: u64,
    pub rows: Vec<SessionRow>,
    /// Whether more Sessions follow.
    pub has_more: bool,
    pub root: Option<SessionRow>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SessionNeighbors {
    pub previous: Option<SessionRow>,
    pub next: Option<SessionRow>,
}

/// What names a Session outside the store.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SessionSource<'a> {
    /// The name that is shown, not the key of the collector.
    pub harness: &'a str,
    pub machine_id: &'a str,
    pub source_session_id: &'a str,
}

pub fn session_totals(revision: &ServedRevision<'_>, filter: &SessionFilter) -> Result<SessionTotals, StoreFailure> {
    let Condition { sql, bindings } = filter.condition();
    let sql = format!(
        "SELECT COUNT(*), COUNT(DISTINCT campaign_key)
        FROM session_rows
        WHERE {sql}"
    );
    let totals = revision.query(&sql, bindings, |row| {
        Ok(SessionTotals {
            sessions: whole(row, 0)?,
            campaigns: whole(row, 1)?,
        })
    })?;
    one_of(totals)
}

/// Every campaign with a Session that passes the filter, in order.
pub fn campaign_items(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
    sort: &[SessionSort],
) -> Result<Vec<CampaignItem>, StoreFailure> {
    let condition = filter.condition();
    let has_exact_costs = sort
        .iter()
        .any(|sort| matches!(sort.field, SortField::Actual | SortField::Cost | SortField::Quota));
    let columns: Vec<&str> = COUNTERS
        .iter()
        .chain(&MEASURES)
        .chain(&FLAGS)
        .map(|(_, column)| *column)
        .collect();
    let sql = format!(
        "{} SELECT campaign_key, root_ordinal, latest_active_date, {} FROM campaign_items ORDER BY {}",
        sql::campaigns(&condition, has_exact_costs),
        columns.join(", "),
        order(sort, "item_identity_rank", "item_ordinal"),
    );
    revision.query(&sql, condition.bindings, CampaignItem::of_row)
}

impl CampaignItem {
    fn of_row(row: &Row<'_>) -> Result<Self, StoreFailure> {
        const FIRST_COUNTER: usize = 3;
        const FIRST_MEASURE: usize = FIRST_COUNTER + COUNTERS.len();
        const FIRST_FLAG: usize = FIRST_MEASURE + MEASURES.len();
        let mut item = Self {
            key: text(row, 0)?.into_owned(),
            root_ordinal: row.get(1)?,
            latest_active_date: optional_text(row, 2)?.map(String::from),
            counters: [0.0; COUNTERS.len()],
            measures: [None; MEASURES.len()],
            flags: [false; FLAGS.len()],
        };
        for (index, counter) in item.counters.iter_mut().enumerate() {
            *counter = number(row, FIRST_COUNTER + index)?;
        }
        for (index, measure) in item.measures.iter_mut().enumerate() {
            *measure = optional_number(row, FIRST_MEASURE + index)?;
        }
        for (index, flag) in item.flags.iter_mut().enumerate() {
            *flag = number(row, FIRST_FLAG + index)? == 1.0;
        }
        Ok(item)
    }

    /// The row of the root, with the members of the campaign.
    fn shown(&self, root: SessionRow, summary: &Summary, order: &TextOrder) -> Result<SessionRow, StoreFailure> {
        let mut row = root.into_members();
        // The campaign says of itself what it cost, never its root.
        row.shift_remove("modelSegments");
        row.shift_remove("costQuota");
        row.insert("activeDate".to_owned(), Value::from(self.latest_active_date.clone()));
        row.insert("campaignKey".to_owned(), Value::from(self.key.clone()));
        for ((name, _), counter) in COUNTERS.iter().zip(self.counters) {
            row.insert((*name).to_owned(), Value::from(counter));
        }
        for ((name, _), measure) in MEASURES.iter().zip(self.measures) {
            row.insert((*name).to_owned(), amount(measure)?);
        }
        for ((name, _), flag) in FLAGS.iter().zip(self.flags) {
            row.insert((*name).to_owned(), Value::from(flag));
        }
        summary.write_costs(&mut row)?;
        SessionRow::of_members(row, order)
    }
}

/// The rows of these campaigns, in their order. `filter` is the one they were found with.
pub fn campaign_rows(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
    items: &[CampaignItem],
    order: &TextOrder,
) -> Result<Vec<ServedCampaign>, StoreFailure> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "SELECT ordinal, row_json FROM session_rows WHERE ordinal IN ({})",
        placeholders(items.len())
    );
    let ordinals = items.iter().map(|item| Binding::Integer(item.root_ordinal)).collect();
    let roots = revision.query(&sql, ordinals, |row| Ok((row.get(0)?, text(row, 1)?.into_owned())))?;
    let roots: HashMap<i64, String> = roots.into_iter().collect();
    let summaries = Summary::of_campaigns(revision, filter, items)?;
    items
        .iter()
        .map(|item| {
            let (Some(root), Some(summary)) = (roots.get(&item.root_ordinal), summaries.get(&item.key)) else {
                return Err(StoreFailure::corrupt("Session query database omitted a paged campaign"));
            };
            let row = item.shown(SessionRow::parse(root, order)?, summary, order)?;
            Ok(ServedCampaign {
                key: item.key.clone(),
                chronology: summary.chronology,
                row,
            })
        })
        .collect()
}

/// A sum as JSON has it. Numbers that are valid one by one can add up to none, which JSON would call unknown.
fn amount(sum: Option<f64>) -> Result<Value, StoreFailure> {
    if sum.is_some_and(|sum| !sum.is_finite()) {
        return Err(StoreFailure::corrupt("A sum of a campaign is no finite number"));
    }
    Ok(Value::from(sum))
}

/// What a campaign cost, and when it took place. Its costs are those of the Sessions that pass the filter and of every
/// automated review, its times are those of all.
struct Summary {
    chronology: CampaignChronology,
    actual: PartlyKnown,
    quota: PartlyKnown,
    /// Whether any Session says what it cost of a subscription, known or not.
    is_quota_declared: bool,
    price: ApiPrice,
}

/// A sum of the amounts that are known, and how many are not.
#[derive(Clone, Copy, Default)]
struct PartlyKnown {
    sum: Option<f64>,
    unknown: u32,
}

impl PartlyKnown {
    fn add(&mut self, amount: Option<f64>) {
        match amount {
            Some(amount) => self.sum = Some(self.sum.unwrap_or_default() + amount),
            None => self.unknown += 1,
        }
    }

    /// How many amounts are missing from the sum. No sum at all says it already.
    fn missing(self) -> Option<u32> {
        (self.sum.is_some() && self.unknown > 0).then_some(self.unknown)
    }
}

impl Summary {
    fn of_campaigns(
        revision: &ServedRevision<'_>,
        filter: &SessionFilter,
        items: &[CampaignItem],
    ) -> Result<HashMap<String, Self>, StoreFailure> {
        let Condition { sql, mut bindings } = filter.condition();
        bindings.extend(items.iter().map(|item| text_binding(&item.key)));
        // Each member is read from its columns and from the parts of its row that no column holds, never whole.
        let sql = format!(
            "SELECT campaign_key, cost_actual, cost_approx, cost_known, cost_quota, tok_cr, tok_cw, tok_in, tok_out,
              json_extract(row_json, '$.date') AS member_date, json_extract(row_json, '$.endDate') AS member_end_date,
              json_extract(row_json, '$.modelSegments') AS model_segments_json,
              json_type(row_json, '$.costQuota') IS NOT NULL AS quota_declared,
              (({sql}) OR origin = 'classifier') AS contributes_to_totals
            FROM session_rows
            WHERE campaign_key IN ({})
            ORDER BY campaign_key, campaign_root DESC, ordinal",
            placeholders(items.len())
        );
        let mut summaries: HashMap<String, Self> = HashMap::new();
        revision.query(&sql, bindings, |row| {
            let key = text(row, "campaign_key")?;
            if !summaries.contains_key(key.as_ref()) {
                summaries.insert(key.clone().into_owned(), Self::empty()?);
            }
            match summaries.get_mut(key.as_ref()) {
                Some(summary) => summary.add(row),
                None => Ok(()),
            }
        })?;
        Ok(summaries)
    }

    fn empty() -> Result<Self, StoreFailure> {
        Ok(Self {
            chronology: CampaignChronology::default(),
            actual: PartlyKnown::default(),
            quota: PartlyKnown::default(),
            is_quota_declared: false,
            price: combined([])?,
        })
    }

    fn add(&mut self, row: &Row<'_>) -> Result<(), StoreFailure> {
        let date = |column: &str| {
            Ok::<_, StoreFailure>(match row.get_ref(column)? {
                ValueRef::Null => None,
                ValueRef::Text(date) => Some(str::from_utf8(date).ok().and_then(Instant::parse)),
                ValueRef::Integer(_) | ValueRef::Real(_) | ValueRef::Blob(_) => Some(None),
            })
        };
        match (date("member_date")?, date("member_end_date")?) {
            // With one date that is no instant, the other says nothing either. The Session still counts.
            (Some(None), _) | (_, Some(None)) => self.chronology.add(None, None),
            (start, end) => self.chronology.add(start.flatten(), end.flatten()),
        }
        if optional_number(row, "contributes_to_totals")? != Some(1.0) {
            return Ok(());
        }
        self.actual.add(optional_number(row, "cost_actual")?);
        self.quota.add(optional_number(row, "cost_quota")?);
        self.is_quota_declared |= number(row, "quota_declared")? == 1.0;
        self.price = combined([self.price, price_of(row)?])?;
        Ok(())
    }

    fn write_costs(&self, row: &mut Map<String, Value>) -> Result<(), StoreFailure> {
        let mut write = |name: &str, value: Value| row.insert(name.to_owned(), value);
        write("costActual", amount(self.actual.sum)?);
        if let Some(missing) = self.actual.missing() {
            write("campaignActualUnknownCount", Value::from(missing));
        }
        if self.is_quota_declared {
            write("costQuota", amount(self.quota.sum)?);
        }
        if let Some(missing) = self.quota.missing() {
            write("campaignQuotaUnknownCount", Value::from(missing));
        }
        write("costApprox", Value::from(self.price.known_cost));
        write(
            "costKnown",
            Value::from(self.price.state != ApiPriceState::PartiallyMeasured),
        );
        write("priceMeasurement", price_value(self.price)?);
        Ok(())
    }
}

/// The price of one Session: of each of its models, or of all of it when it does not tell them apart.
fn price_of(row: &Row<'_>) -> Result<ApiPrice, StoreFailure> {
    let mut segments = match optional_text(row, "model_segments_json")? {
        Some(json) => from_str::<Vec<ModelSegment>>(&json).map_err(|error| StoreFailure::corrupt(error.to_string()))?,
        None => Vec::new(),
    };
    if segments.is_empty() {
        segments.push(ModelSegment {
            cost_approx: number(row, "cost_approx")?,
            cost_known: number(row, "cost_known")? == 1.0,
            model: String::new(),
            tok_cr: whole(row, "tok_cr")?,
            tok_cw: whole(row, "tok_cw")?,
            tok_in: whole(row, "tok_in")?,
            tok_out: whole(row, "tok_out")?,
        });
    }
    let prices: Result<Vec<ApiPrice>, _> = segments.iter().map(ModelSegment::api_price).collect();
    combined(prices.map_err(|error| StoreFailure::corrupt(error.to_string()))?)
}

fn combined(prices: impl IntoIterator<Item = ApiPrice>) -> Result<ApiPrice, StoreFailure> {
    ApiPrice::combine(prices).map_err(|error| StoreFailure::corrupt(error.to_string()))
}

/// A counter, which SQLite holds as a double.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a whole number within the exact doubles"
)]
pub(crate) fn whole(row: &Row<'_>, column: impl RowIndex + Display) -> Result<u64, StoreFailure> {
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
    let value = number(row, column)?;
    if value.fract() != 0.0 || !(0.0..=MAX_SAFE_INTEGER).contains(&value) {
        return Err(StoreFailure::corrupt(format!(
            "Served report revision holds no usable {column}"
        )));
    }
    Ok(value as u64)
}

/// The Sessions of a campaign after the first `offset` ones, in order, and at most `page_size`.
pub fn campaign_children(
    revision: &ServedRevision<'_>,
    campaign_key: &str,
    filter: &SessionFilter,
    sort: &[SessionSort],
    (page_size, offset): (u32, u64),
    text_order: &TextOrder,
) -> Result<CampaignChildren, StoreFailure> {
    let Condition { sql: matches, bindings } = filter.condition();
    let key = || text_binding(campaign_key);
    let is_shown = format!(
        "session_rows.campaign_key = ? AND session_rows.campaign_root = 0
          AND (({matches}) OR session_rows.origin = 'classifier')"
    );
    let count = format!(
        "SELECT
          (SELECT COUNT(*) FROM session_rows WHERE {is_shown}),
          (SELECT COUNT(*) FROM session_rows
            WHERE ({matches}) AND session_rows.campaign_key = ? AND session_rows.campaign_root = 0)"
    );
    let mut count_bindings = vec![key()];
    count_bindings.extend(bindings.iter().cloned());
    count_bindings.extend(bindings.iter().cloned());
    count_bindings.push(key());
    let (shown, matched) = one_of(revision.query(&count, count_bindings, |row| Ok((whole(row, 0)?, whole(row, 1)?)))?)?;

    let rows = format!(
        "SELECT row_json FROM session_rows WHERE {is_shown} ORDER BY {} LIMIT ? OFFSET ?",
        order(sort, "row_identity_rank", "ordinal")
    );
    let mut row_bindings = vec![key()];
    row_bindings.extend(bindings);
    // One more than the page holds says whether there is another.
    row_bindings.push(Binding::Integer(i64::from(page_size) + 1));
    row_bindings.push(Binding::Integer(i64::try_from(offset).unwrap_or(i64::MAX)));
    let mut has_more = false;
    let mut place = 0;
    let rows = revision.query(&rows, row_bindings, |row| {
        place += 1;
        if place > page_size {
            // Only the page that holds it judges it.
            has_more = true;
            return Ok(None);
        }
        SessionRow::parse(&text(row, 0)?, text_order).map(Some)
    })?;
    let root = revision.query(
        "SELECT row_json FROM session_rows WHERE campaign_key = ? AND campaign_root = 1 LIMIT 1",
        vec![key()],
        |row| SessionRow::parse(&text(row, 0)?, text_order),
    )?;
    Ok(CampaignChildren {
        shown,
        matched,
        rows: rows.into_iter().flatten().collect(),
        has_more,
        root: root.into_iter().next(),
    })
}

/// The Sessions around one in the order of a list, or `None` when the list does not have it. The order is the one of the
/// Sessions, not of their campaigns.
pub fn session_neighbors(
    revision: &ServedRevision<'_>,
    row_id: &str,
    filter: &SessionFilter,
    sort: &[SessionSort],
    text_order: &TextOrder,
) -> Result<Option<SessionNeighbors>, StoreFailure> {
    let Condition { sql, mut bindings } = filter.condition();
    let order = order(sort, "row_identity_rank", "ordinal");
    // The rows are named by their ordinals until the end: sorting their texts would take tens of megabytes.
    let sql = format!(
        "WITH filtered AS (SELECT * FROM session_rows WHERE {sql}),
        ordered AS (
          SELECT
            row_id,
            ordinal,
            ROW_NUMBER() OVER (ORDER BY {order}) AS sequence_position,
            LAG(ordinal) OVER (ORDER BY {order}) AS previous_ordinal,
            LEAD(ordinal) OVER (ORDER BY {order}) AS next_ordinal
          FROM filtered
        ),
        anchor AS (
          SELECT previous_ordinal, next_ordinal
          FROM ordered
          WHERE row_id = ?
          ORDER BY sequence_position
          LIMIT 1
        )
        SELECT
          (SELECT row_json FROM session_rows WHERE ordinal = anchor.previous_ordinal),
          (SELECT row_json FROM session_rows WHERE ordinal = anchor.next_ordinal)
        FROM anchor"
    );
    bindings.push(text_binding(row_id));
    let neighbors = revision.query(&sql, bindings, |row| {
        let neighbor = |column: usize| {
            optional_text(row, column)?
                .map(|json| SessionRow::parse(&json, text_order))
                .transpose()
        };
        Ok(SessionNeighbors {
            previous: neighbor(0)?,
            next: neighbor(1)?,
        })
    })?;
    Ok(neighbors.into_iter().next())
}

/// The Session with this identity. `None` when the revision has none.
pub fn session_by_id(
    revision: &ServedRevision<'_>,
    row_id: &str,
    text_order: &TextOrder,
) -> Result<Option<SessionRow>, StoreFailure> {
    let rows = revision.query(
        "SELECT row_json FROM session_rows WHERE row_id = ? ORDER BY ordinal LIMIT 2",
        vec![text_binding(row_id)],
        |row| Ok(text(row, 0)?.into_owned()),
    )?;
    match rows.as_slice() {
        [] => Ok(None),
        [json] => SessionRow::parse(json, text_order).map(Some),
        _ => Err(StoreFailure::corrupt(
            "Report revision session row identity is not unique",
        )),
    }
}

/// The only Session that this source names. Several, as none, are `None`: which one was meant is not known.
pub fn session_of_source(
    revision: &ServedRevision<'_>,
    source: SessionSource<'_>,
    text_order: &TextOrder,
) -> Result<Option<SessionRow>, StoreFailure> {
    let rows = revision.query(
        "SELECT row_json
        FROM session_rows
        WHERE harness = ?
          AND machine_id = ?
          AND json_extract(row_json, '$.source.sourceSessionId') = ?
          AND COALESCE(json_extract(row_json, '$.campaignTotalCount'), 1) <= 1
        LIMIT 2",
        [source.harness, source.machine_id, source.source_session_id]
            .map(text_binding)
            .to_vec(),
        |row| Ok(text(row, 0)?.into_owned()),
    )?;
    match rows.as_slice() {
        [json] => SessionRow::parse(json, text_order).map(Some),
        _ => Ok(None),
    }
}

fn one_of<T>(rows: Vec<T>) -> Result<T, StoreFailure> {
    rows.into_iter()
        .next()
        .ok_or_else(|| StoreFailure::corrupt("Served revision query answered nothing"))
}
