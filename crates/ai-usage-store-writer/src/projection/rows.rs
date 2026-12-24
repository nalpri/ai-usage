//! The rows of a revision, with everything that a query filters, sorts and sums by in columns of their own.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use ai_usage_domain::campaigns::{self, Campaign, CampaignFact};
use ai_usage_domain::provider::{harness_provider_key, scope_key, status_key};
use ai_usage_domain::served_row::{PresentedRow, SortField, SortValue};
use ai_usage_domain::text::utf16_order;
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_domain::usage_row::{ModelContribution, OriginProvenance, SessionOrigin};
use ai_usage_store::StoreFailure;
use ai_usage_store::text_order::TextOrder;
use rusqlite::types::ValueRef;
use rusqlite::{CachedStatement, Connection, params, params_from_iter};

use super::capture::Authority;
use super::ranks::Ranks;
use super::{Report, invalid_price};

/// What was written, and what it takes in the store.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct ProjectedRows {
    pub(crate) segment_count: u64,
    pub(crate) filter_key_count: u64,
    pub(crate) bytes: u64,
}

impl ProjectedRows {
    fn add_text(&mut self, text: &str) {
        self.bytes = self.bytes.saturating_add(u64::try_from(text.len()).unwrap_or(u64::MAX));
    }
}

/// About what the numbers of a model, and the key of a filter, take beside the name of the model.
const SEGMENT_BYTES: u64 = 72;
const FILTER_KEY_BYTES: u64 = 16;

impl Report {
    /// Writes the rows of `revision`.
    pub(crate) fn write_rows(&self, store: &Connection, revision: &str) -> Result<ProjectedRows, StoreFailure> {
        let places = Places::of(self, store)?;
        let mut written = ProjectedRows::default();
        let mut ordinal = 0_usize;
        self.read_rows(store, |served, authority| {
            let row = served.present();
            let no_json = |_| StoreFailure::corrupt("A row of the served report is no JSON");
            let texts = RowTexts {
                row: row.to_json().map_err(no_json)?,
                source: served.to_json().map_err(no_json)?,
                authority: authority.as_str(),
                active_date: row.active_at().map(|at| at.to_string()),
                harness_provider_key: harness_provider_key(&served.row.harness, row.provider_display()),
                provider_scope_key: scope_key(
                    &status_key(&served.row.harness, &served.row.provider),
                    machine_id_of(&row),
                ),
            };
            let mut cells = Cells::default();
            cells.add("revision", text(revision));
            cells.add("ordinal", number(ordinal)?);
            describe(&mut cells, &row, &texts, &self.zone)?;
            places.add_to(&mut cells, ordinal, &row)?;
            cells.insert(store)?;
            for text in [&texts.row, &texts.source, texts.authority] {
                written.add_text(text);
            }
            write_models(store, revision, ordinal, &row, &mut written)?;
            ordinal += 1;
            Ok(())
        })?;
        Ok(written)
    }
}

/// The texts that are made for the store alone.
struct RowTexts {
    row: String,
    source: String,
    authority: &'static str,
    active_date: Option<String>,
    harness_provider_key: String,
    provider_scope_key: String,
}

fn machine_id_of<'a>(row: &'a PresentedRow<'_>) -> &'a str {
    row.served().row.source.machine_id.as_deref().unwrap_or_default()
}

/// The columns of a row, each beside its value.
#[derive(Default)]
struct Cells<'a> {
    names: Vec<Cow<'static, str>>,
    values: Vec<ValueRef<'a>>,
}

impl<'a> Cells<'a> {
    fn add(&mut self, name: impl Into<Cow<'static, str>>, value: ValueRef<'a>) {
        self.names.push(name.into());
        self.values.push(value);
    }

    fn insert(&self, store: &Connection) -> Result<(), StoreFailure> {
        let marks = vec!["?"; self.names.len()].join(", ");
        let names = self.names.join(", ");
        // Every row has the same columns, so this is prepared once.
        let mut insert: CachedStatement<'_> =
            store.prepare_cached(&format!("INSERT INTO served_report_rows ({names}) VALUES ({marks})"))?;
        insert.execute(params_from_iter(&self.values))?;
        Ok(())
    }
}

fn text(text: &str) -> ValueRef<'_> {
    ValueRef::Text(text.as_bytes())
}

fn real(number: f64) -> ValueRef<'static> {
    ValueRef::Real(number)
}

fn number(number: usize) -> Result<ValueRef<'static>, StoreFailure> {
    let number = i64::try_from(number).map_err(|_| StoreFailure::corrupt("A report has too many rows"))?;
    Ok(ValueRef::Integer(number))
}

fn flag(flag: bool) -> ValueRef<'static> {
    ValueRef::Integer(flag.into())
}

fn or_null<T>(value: Option<T>, cell: impl FnOnce(T) -> ValueRef<'static>) -> ValueRef<'static> {
    value.map_or(ValueRef::Null, cell)
}

#[expect(clippy::cast_precision_loss, reason = "a stored counter is an exact double")]
fn count(count: u64) -> f64 {
    count as f64
}

/// Everything that one row says by itself.
fn describe<'a>(
    cells: &mut Cells<'a>,
    presented: &'a PresentedRow<'a>,
    texts: &'a RowTexts,
    zone: &ReportTimeZone,
) -> Result<(), StoreFailure> {
    let row = &presented.served().row;
    let active_at = presented.active_at();
    let local_time = active_at.map(|at| zone.weekday_and_hour(at));
    let price = row.api_price().map_err(invalid_price)?;

    cells.add("row_id", text(presented.row_id()));
    cells.add("row_json", text(&texts.row));
    cells.add("source_row_json", text(&texts.source));
    cells.add("source_authority", text(texts.authority));
    cells.add("active_date", texts.active_date.as_deref().map_or(ValueRef::Null, text));
    cells.add("active_time", or_null(active_at, |at| ValueRef::Integer(at.ms())));
    cells.add(
        "local_time_weekday",
        or_null(local_time, |local| ValueRef::Integer(local.weekday.into())),
    );
    cells.add(
        "local_time_hour",
        or_null(local_time, |local| ValueRef::Integer(local.hour.into())),
    );
    cells.add("search_text", text(presented.search_text()));
    cells.add("harness", text(&row.harness));
    cells.add("machine_id", text(machine_id_of(presented)));
    cells.add(
        "machine_label",
        text(row.source.machine_label.as_deref().unwrap_or_default()),
    );
    cells.add("provider_scope_key", text(&texts.provider_scope_key));
    cells.add("provider", text(&row.provider));
    cells.add("provider_display", text(presented.provider_display()));
    cells.add("harness_provider_key", text(&texts.harness_provider_key));
    cells.add("model_key", text(presented.model_key()));
    cells.add("project_key", text(presented.project_key()));
    cells.add("project_label", text(presented.project_label()));
    cells.add("origin", or_null(row.origin, |known| text(origin(known))));
    cells.add(
        "origin_provenance",
        or_null(row.origin_provenance, |known| text(origin_provenance(known))),
    );
    for field in SortField::ALL {
        let value = match presented.sort_value(field) {
            SortValue::Number(number) => real(number),
            SortValue::Text(sorted) => text(sorted),
        };
        cells.add(sort_column(field), value);
    }
    cells.add("cost_actual", or_null(row.cost_actual, real));
    cells.add("cost_approx", real(row.cost_approx));
    cells.add("cost_known", flag(row.cost_known));
    cells.add("cost_quota", or_null(row.cost_quota.flatten(), real));
    cells.add("duration_ms", or_null(row.duration_ms, real));
    cells.add("fresh_tokens", real(count(row.fresh_tokens())));
    cells.add("unpriced_fresh_tokens", real(count(price.unpriced_fresh_tokens)));
    cells.add("line_delta", or_null(row.line_delta().map(count), real));
    cells.add("lines_added", or_null(row.lines_added.map(count), real));
    cells.add("lines_deleted", or_null(row.lines_deleted.map(count), real));
    cells.add(
        "lines_measured",
        flag(row.lines_added.is_some() && row.lines_deleted.is_some()),
    );
    let saved = |saved: fn(ai_usage_domain::usage_row::RtkSavings) -> u64| real(count(row.rtk.map_or(0, saved)));
    cells.add("rtk_command_count", saved(|rtk| rtk.command_count));
    cells.add("rtk_input_tokens", saved(|rtk| rtk.input_tokens));
    cells.add("rtk_output_tokens", saved(|rtk| rtk.output_tokens));
    cells.add("rtk_saved_tokens", saved(|rtk| rtk.saved_tokens));
    for (name, value) in [
        ("tok_cr", row.tok_cr),
        ("tok_cw", row.tok_cw),
        ("tok_in", row.tok_in),
        ("tok_out", row.tok_out),
        ("token_total", row.token_total()),
        ("calls", row.calls),
        ("turns", row.turns),
        ("tools", row.tools),
    ] {
        cells.add(name, real(count(value)));
    }
    cells.add("usage_unavailable", flag(row.usage_unavailable == Some(true)));
    Ok(())
}

const fn origin(origin: SessionOrigin) -> &'static str {
    match origin {
        SessionOrigin::Human => "human",
        SessionOrigin::Subagent => "subagent",
        SessionOrigin::Classifier => "classifier",
    }
}

const fn origin_provenance(provenance: OriginProvenance) -> &'static str {
    match provenance {
        OriginProvenance::OriginUnsupported => "origin-unsupported",
        OriginProvenance::OriginAbsent => "origin-absent",
        OriginProvenance::OriginDegraded => "origin-degraded",
    }
}

/// `sort_tok_in` for `tokIn`.
fn sort_column(field: SortField) -> String {
    let mut column = "sort_".to_owned();
    for character in field.as_str().chars() {
        if character.is_ascii_uppercase() {
            column.push('_');
        }
        column.push(character.to_ascii_lowercase());
    }
    column
}

/// The place of each row among the others, and its campaign.
struct Places {
    texts: HashMap<SortField, Ranks>,
    rows: Vec<RowPlace>,
    campaigns: Vec<CampaignPlace>,
}

#[derive(Clone, Copy, Default)]
struct RowPlace {
    /// By the identity of the row.
    rank: i64,
    campaign: usize,
}

struct CampaignPlace {
    campaign: Campaign,
    /// The name of its root, when it has other Sessions too.
    label: Option<String>,
    rank: i64,
}

impl Places {
    fn of(report: &Report, store: &Connection) -> Result<Self, StoreFailure> {
        let order = TextOrder::new()?;
        let mut texts: HashMap<SortField, HashSet<String>> = HashMap::new();
        let mut facts = Vec::with_capacity(report.sessions.len());
        report.read_rows(store, |served, _: Authority| {
            let row = served.present();
            for field in SortField::TEXTS {
                if let SortValue::Text(text) = row.sort_value(field) {
                    let texts = texts.entry(field).or_default();
                    if !texts.contains(text) {
                        texts.insert(text.to_owned());
                    }
                }
            }
            facts.push(CampaignFact::from(&row));
            Ok(())
        })?;
        let mut by_id: Vec<(usize, String)> = facts
            .iter()
            .map(|fact: &CampaignFact| fact.row_id.clone())
            .enumerate()
            .collect();
        by_id.sort_by(|(_, left), (_, right)| utf16_order(left, right));
        let campaigns = campaigns::group(facts).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
        let mut rows = vec![RowPlace::default(); by_id.len()];
        for (rank, (row, _)) in (0..).zip(by_id) {
            if let Some(place) = rows.get_mut(row) {
                place.rank = rank;
            }
        }
        for (position, campaign) in campaigns.iter().enumerate() {
            for member in &campaign.members {
                if let Some(place) = rows.get_mut(*member) {
                    place.campaign = position;
                }
            }
        }
        let texts = texts
            .into_iter()
            .map(|(field, texts)| (field, Ranks::of(texts, |left, right| order.compare(left, right))))
            .collect();
        Ok(Self {
            texts,
            rows,
            campaigns: place_campaigns(report, store, campaigns)?,
        })
    }

    fn add_to<'a>(
        &'a self,
        cells: &mut Cells<'a>,
        ordinal: usize,
        row: &'a PresentedRow<'a>,
    ) -> Result<(), StoreFailure> {
        let missing = || StoreFailure::corrupt("A row of the served report has no place among the others");
        let RowPlace { rank, campaign } = *self.rows.get(ordinal).ok_or_else(missing)?;
        let CampaignPlace {
            campaign,
            label,
            rank: campaign_rank,
        } = self.campaigns.get(campaign).ok_or_else(missing)?;
        cells.add("campaign_key", text(&campaign.key));
        cells.add(
            "campaign_label",
            text(label.as_deref().unwrap_or(&row.served().row.name)),
        );
        cells.add("campaign_root", flag(campaign.root == ordinal));
        cells.add("campaign_total_count", number(campaign.members.len())?);
        for field in SortField::TEXTS {
            let SortValue::Text(text) = row.sort_value(field) else {
                continue;
            };
            let rank = self.texts.get(&field).and_then(|ranks| ranks.get(text));
            let rank = rank.ok_or_else(missing)?;
            cells.add(format!("{}_rank", sort_column(field)), ValueRef::Integer(rank));
        }
        cells.add("row_identity_rank", ValueRef::Integer(rank));
        // A list can hold campaigns and Sessions together. `campaign:` comes before `session:`.
        let campaigns = i64::try_from(self.campaigns.len()).map_err(|_| missing())?;
        cells.add("session_item_identity_rank", ValueRef::Integer(campaigns + rank));
        cells.add("campaign_item_identity_rank", ValueRef::Integer(*campaign_rank));
        Ok(())
    }
}

fn place_campaigns(
    report: &Report,
    store: &Connection,
    campaigns: Vec<Campaign>,
) -> Result<Vec<CampaignPlace>, StoreFailure> {
    let mut by_key: Vec<usize> = (0..campaigns.len()).collect();
    let key = |position: usize| campaigns.get(position).map_or("", |campaign| campaign.key.as_str());
    by_key.sort_by(|left, right| utf16_order(key(*left), key(*right)));
    let mut ranks = vec![0; campaigns.len()];
    for (rank, position) in (0..).zip(by_key) {
        if let Some(place) = ranks.get_mut(position) {
            *place = rank;
        }
    }
    let placed = campaigns.into_iter().zip(ranks).map(|(campaign, rank)| {
        let root = report
            .sessions
            .get(campaign.root)
            .filter(|_| campaign.members.len() > 1);
        let label = match root {
            Some(root) => Some(report.serve(store, root)?.0.row.name),
            None => None,
        };
        Ok(CampaignPlace { campaign, label, rank })
    });
    placed.collect()
}

fn write_models(
    store: &Connection,
    revision: &str,
    ordinal: usize,
    presented: &PresentedRow<'_>,
    written: &mut ProjectedRows,
) -> Result<(), StoreFailure> {
    let row = &presented.served().row;
    let mut insert = store.prepare_cached(
        "INSERT INTO served_session_model_segments (
           revision, ordinal, model_key, segment_position, cost_approx, cost_known,
           unpriced_fresh_tokens, tok_cr, tok_cw, tok_in, tok_out
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )?;
    let contributions = row.contributions().map_err(invalid_price)?;
    for (position, ModelContribution { key, segment, price }) in contributions.into_iter().enumerate() {
        insert.execute(params![
            revision,
            ordinal,
            key,
            position,
            segment.cost_approx,
            segment.cost_known,
            count(price.unpriced_fresh_tokens),
            count(segment.tok_cr),
            count(segment.tok_cw),
            count(segment.tok_in),
            count(segment.tok_out),
        ])?;
        written.segment_count += 1;
        written.add_text(&key);
        written.bytes += SEGMENT_BYTES;
    }
    let mut insert = store.prepare_cached(
        "INSERT INTO served_session_model_filter_keys (revision, ordinal, model_key) VALUES (?, ?, ?)",
    )?;
    for key in row.model_keys() {
        insert.execute(params![revision, ordinal, key])?;
        written.filter_key_count += 1;
        written.add_text(&key);
        written.bytes += FILTER_KEY_BYTES;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_column_is_named_after_its_field() {
        let columns = [SortField::Date, SortField::TokIn, SortField::RtkSaved].map(sort_column);
        assert_eq!(columns, ["sort_date", "sort_tok_in", "sort_rtk_saved"]);
    }
}
