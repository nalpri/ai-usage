//! The overview as it is made from every Session of the report.

use std::collections::{BTreeSet, HashMap};

use ai_usage_domain::campaigns::{Campaign, group};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::{ApiPrice, ApiPriceState};
use ai_usage_domain::usage_row::SessionOrigin;
use ai_usage_store::StoreFailure;
use ai_usage_store::report_overview::sums::TimelineDimension;
use ai_usage_store::report_overview::{Counters, OverviewRow, OverviewRows, campaign_rows, instant_of, overview_rows};
use ai_usage_store::served::ServedRevision;
use serde_json::{Map, Value, json};

use super::coverage::{SessionFacts, UnmeasuredCounter};
use super::days::{DayTotal, records};
use super::executive::{ExecutiveGroup, ExecutiveOverview};
use super::heatmap::heatmap;
use super::shape::{SessionShape, Timed, shape};
use super::timeline::{Aggregate, AggregateValue, TimelineEntry, timeline};
use super::{
    Overview, OverviewItem, Punchcard, PunchcardCell, Question, SessionSummary, nothing, price_failure, together,
};

const HOURS: usize = 24;

pub(super) fn overview(revision: &ServedRevision<'_>, question: &Question<'_>) -> Result<Overview, StoreFailure> {
    let sessions = Sessions::read(revision, question)?;
    let filter = question.query.scope.filter();
    let all: Vec<Session<'_>> = sessions.iter().filter(|session| session.row.is_kept).collect();
    let is_in_period = |session: &Session<'_>| {
        let [from, to] = [filter.from, filter.to].map(|bound| bound.map(exact));
        from.is_none_or(|from| session.row.active_time.is_some_and(|time| time >= from))
            && to.is_none_or(|to| session.row.active_time.is_some_and(|time| time <= to))
    };
    let visible: Vec<Session<'_>> = all.iter().copied().filter(is_in_period).collect();

    let campaigns = sessions.campaigns_of(&visible)?;
    let chosen = Chosen::of(&campaigns, question);
    let items = chosen.items(revision, &sessions, &campaigns, question)?;
    let item = |position: usize| items.get(&position).cloned();

    let has_coverage = question.query.has_counter_coverage;
    let all_days = day_totals(&all, question)?;
    let days = day_totals(&visible, question)?;
    Ok(Overview {
        metadata: question.metadata.clone(),
        dates: dates(&all)?,
        summary: summary(&visible, has_coverage)?,
        timeline: timeline(
            &question.calendar,
            aggregates(&all, &sessions, question.query.dimension)?.iter().copied(),
            question.query.granularity,
            [filter.from, filter.to],
            question.query.max_buckets,
        )?,
        executive: executive(&visible)?,
        heatmap: heatmap(&question.calendar, &all_days, question.now)?,
        previous_summary: previous_summary(&all, question)?,
        punchcard: punchcard(&visible, question)?,
        records: records(
            &question.calendar,
            chosen.costliest.first().copied().and_then(item),
            chosen.longest.and_then(item),
            &days,
            &all_days,
        )?,
        shape: chosen
            .shape
            .map(|shape| shape.of_items(item).ok_or_else(no_item))
            .transpose()?,
        top_items: chosen
            .costliest
            .iter()
            .map(|position| item(*position).ok_or_else(no_item))
            .collect::<Result<_, _>>()?,
    })
}

fn no_item() -> StoreFailure {
    StoreFailure::corrupt("The overview omitted a campaign that it shows")
}

/// A moment as a number. A date has far less than the 53 bits of a double.
#[expect(clippy::cast_precision_loss, reason = "a date is an exact double")]
const fn exact(at: Instant) -> f64 {
    at.ms() as f64
}

/// Every Session of the report, with the campaigns that they are in.
struct Sessions {
    rows: Vec<OverviewRow>,
    campaigns: Vec<Campaign>,
    /// What a timeline calls each campaign.
    timeline_keys: Vec<String>,
    /// The position of the campaign of each row.
    campaign_of: Vec<usize>,
}

#[derive(Clone, Copy)]
struct Session<'a> {
    row: &'a OverviewRow,
    facts: SessionFacts,
}

impl Sessions {
    fn read(revision: &ServedRevision<'_>, question: &Question<'_>) -> Result<Self, StoreFailure> {
        let OverviewRows { rows, facts } =
            overview_rows(revision, &question.everlasting, &question.report_zone, &question.order)?;
        let campaigns = group(facts).map_err(|error| StoreFailure::corrupt(error.to_string()))?;
        let mut campaign_of = vec![0; rows.len()];
        for (position, campaign) in campaigns.iter().enumerate() {
            for member in &campaign.members {
                if let Some(of_member) = campaign_of.get_mut(*member) {
                    *of_member = position;
                }
            }
        }
        Ok(Self {
            rows,
            timeline_keys: campaigns
                .iter()
                .map(|campaign| format!("campaign:{}", campaign.key))
                .collect(),
            campaigns,
            campaign_of,
        })
    }

    fn iter(&self) -> impl Iterator<Item = Session<'_>> {
        let campaign_of = self.campaign_of.iter().copied();
        self.rows
            .iter()
            .zip(campaign_of)
            .enumerate()
            .map(|(position, (row, campaign))| Session {
                row,
                facts: SessionFacts {
                    campaign,
                    is_root: self
                        .campaigns
                        .get(campaign)
                        .is_some_and(|campaign| campaign.root == position),
                    is_usage_unavailable: row.is_usage_unavailable,
                    is_owned_by_root: row.is_owned_by_root,
                },
            })
    }

    fn root_of(&self, campaign: &Campaign) -> Result<&OverviewRow, StoreFailure> {
        self.rows.get(campaign.root).ok_or_else(no_item)
    }

    /// The campaigns of these Sessions, in the order in which they come in the report.
    fn campaigns_of<'a>(&'a self, visible: &[Session<'a>]) -> Result<Vec<CampaignSums<'a>>, StoreFailure> {
        let mut is_visible = vec![false; self.campaigns.len()];
        let mut visible_rows = BTreeSet::new();
        for session in visible {
            if let Some(is_visible) = is_visible.get_mut(session.facts.campaign) {
                *is_visible = true;
            }
            visible_rows.insert(session.row.ordinal);
        }
        let shown = self
            .campaigns
            .iter()
            .zip(is_visible)
            .filter(|(_, is_visible)| *is_visible);
        shown
            .map(|(campaign, _)| CampaignSums::new(self, campaign, &visible_rows))
            .collect()
    }
}

/// A campaign with the Sessions of it that pass the filter, and with all its automated reviews.
struct CampaignSums<'a> {
    campaign: &'a Campaign,
    root: &'a OverviewRow,
    /// Those that pass.
    matched: Vec<&'a OverviewRow>,
    /// The automated reviews other than the root.
    reviews: Vec<&'a OverviewRow>,
    /// Both of these.
    counted: Vec<&'a OverviewRow>,
    price: ApiPrice,
    unmeasured_sessions: u64,
}

impl<'a> CampaignSums<'a> {
    fn new(sessions: &'a Sessions, campaign: &'a Campaign, visible: &BTreeSet<i64>) -> Result<Self, StoreFailure> {
        let root = sessions.root_of(campaign)?;
        let mut sums = Self {
            campaign,
            root,
            matched: Vec::new(),
            reviews: Vec::new(),
            counted: Vec::new(),
            price: nothing()?,
            unmeasured_sessions: 0,
        };
        let mut unmeasured = UnmeasuredCounter::default();
        for member in &campaign.members {
            let Some(row) = sessions.rows.get(*member) else {
                continue;
            };
            let is_root = *member == campaign.root;
            let is_review = !is_root && row.origin == Some(SessionOrigin::Classifier);
            let is_matched = visible.contains(&row.ordinal);
            if is_review {
                sums.reviews.push(row);
            }
            if is_matched {
                sums.matched.push(row);
                unmeasured.add(SessionFacts {
                    campaign: 0,
                    is_root,
                    is_usage_unavailable: row.is_usage_unavailable,
                    is_owned_by_root: row.is_owned_by_root,
                });
            }
            if is_review || is_matched {
                sums.counted.push(row);
            }
        }
        sums.price = together(sums.counted.iter().map(|row| row.price))?;
        sums.unmeasured_sessions = unmeasured.count();
        Ok(sums)
    }

    fn sessions(&self) -> u64 {
        self.matched.len() as u64
    }

    /// The members of the row of the campaign that are not those of its root.
    fn members(&self) -> Result<Map<String, Value>, StoreFailure> {
        let latest = self.matched.iter().copied().reduce(
            |latest, row| {
                if row.sort_date > latest.sort_date { row } else { latest }
            },
        );
        let latest = latest.ok_or_else(no_item)?;
        let active_date = latest.active_date.as_ref().ok_or_else(|| {
            StoreFailure::corrupt("Report revision contains a Session without the member of its date")
        })?;
        let sum =
            |value: fn(&Counters) -> f64| finite(self.counted.iter().fold(0.0, |sum, row| sum + value(&row.counters)));
        let known = |value: fn(&OverviewRow) -> Option<f64>| {
            let values = self.counted.iter().filter_map(|row| value(row));
            let sum = values.fold(None, |sum: Option<f64>, value| Some(sum.unwrap_or_default() + value));
            sum.map(finite).transpose()
        };
        let unknown =
            |value: fn(&OverviewRow) -> Option<f64>| self.counted.iter().filter(|row| value(row).is_none()).count();
        let actual = |row: &OverviewRow| row.cost_actual;
        let quota = |row: &OverviewRow| row.cost_quota.flatten();
        let mut members = json!({
            "activeDate": active_date,
            "activeTime": latest.active_time,
            "ambiguous": self.counted.iter().any(|row| row.is_ambiguous),
            "calls": sum(|row| row.calls)?,
            "campaignClassifierCount": self.reviews.len(),
            "campaignClassifierFreshTokens": finite(self.reviews.iter().fold(0.0, |sum, row| sum + row.counters.fresh_tokens))?,
            "campaignKey": self.campaign.key,
            "campaignTotalCount": self.campaign.members.len(),
            "campaignVisibleCount": self.matched.len(),
            "costActual": known(actual)?,
            "costApprox": self.price.known_cost,
            "costKnown": self.is_cost_known(),
            "durationMs": self.root.duration_ms,
            "freshTokens": sum(|row| row.fresh_tokens)?,
            "lineDelta": known(|row| row.lines.delta)?,
            "linesAdded": known(|row| row.lines.added)?,
            "linesDeleted": known(|row| row.lines.deleted)?,
            "partial": self.counted.iter().any(|row| row.is_partial),
            "priceMeasurement": self.price,
            "rtkCommandCount": sum(|row| row.rtk_command_count)?,
            "rtkInputTokens": sum(|row| row.rtk_input_tokens)?,
            "rtkOutputTokens": sum(|row| row.rtk_output_tokens)?,
            "rtkSavedTokens": sum(|row| row.rtk_saved_tokens)?,
            "sortDate": latest.sort_date,
            "tokCr": sum(|row| row.tok_cr)?,
            "tokCw": sum(|row| row.tok_cw)?,
            "tokenTotal": sum(|row| row.token_total)?,
            "tokIn": sum(|row| row.tok_in)?,
            "tokOut": sum(|row| row.tok_out)?,
            "tools": sum(|row| row.tools)?,
            "turns": sum(|row| row.turns)?,
            "usageUnavailable": self.counted.iter().all(|row| row.is_usage_unavailable),
        });
        // A sum of some amounts says how many it does not have, and no sum at all says so already.
        if known(actual)?.is_some() && unknown(actual) > 0 {
            members["campaignActualUnknownCount"] = json!(unknown(actual));
        }
        if self.counted.iter().any(|row| row.cost_quota.is_some()) {
            members["costQuota"] = json!(known(quota)?);
        }
        if known(quota)?.is_some() && unknown(quota) > 0 {
            members["campaignQuotaUnknownCount"] = json!(unknown(quota));
        }
        let Value::Object(members) = members else {
            return Err(no_item());
        };
        Ok(members)
    }

    fn is_cost_known(&self) -> bool {
        self.price.state != ApiPriceState::PartiallyMeasured
    }
}

/// Numbers that are valid one by one can add up to none.
fn finite(sum: f64) -> Result<f64, StoreFailure> {
    if sum.is_finite() {
        return Ok(sum);
    }
    Err(StoreFailure::corrupt("A sum of a campaign is no finite number"))
}

/// The campaigns that the overview shows, by their positions.
struct Chosen {
    costliest: Vec<usize>,
    longest: Option<usize>,
    shape: Option<SessionShape<usize>>,
}

impl Chosen {
    fn of(campaigns: &[CampaignSums<'_>], question: &Question<'_>) -> Self {
        const MAX_COSTLIEST: usize = 5;
        let mut costliest: Vec<(usize, f64)> = Vec::new();
        let mut longest: Option<(usize, f64)> = None;
        let mut timed = Vec::new();
        for (position, campaign) in campaigns.iter().enumerate() {
            let cost = campaign.price.known_cost;
            let duration_ms = campaign.root.duration_ms.unwrap_or_default();
            if cost > 0.0 {
                costliest.push((position, cost));
            }
            if duration_ms > 0.0 && longest.is_none_or(|(_, longest)| duration_ms > longest) {
                longest = Some((position, duration_ms));
            }
            if campaign.is_cost_known() && duration_ms > 0.0 && cost > 0.0 {
                let item = Timed {
                    harness: &campaign.root.harness,
                    cost,
                    duration_ms,
                    sessions: campaign.sessions(),
                };
                timed.push((position, item));
            }
        }
        costliest.sort_by(|(_, left), (_, right)| right.total_cmp(left));
        costliest.truncate(MAX_COSTLIEST);
        Self {
            costliest: costliest.into_iter().map(|(position, _)| position).collect(),
            longest: longest.map(|(position, _)| position),
            shape: shape(&timed, &question.order),
        }
    }

    /// All that is shown of each of them, by its position.
    fn items(
        &self,
        revision: &ServedRevision<'_>,
        sessions: &Sessions,
        campaigns: &[CampaignSums<'_>],
        question: &Question<'_>,
    ) -> Result<HashMap<usize, OverviewItem>, StoreFailure> {
        let of_shape = self.shape.iter().flat_map(SessionShape::items);
        let positions: BTreeSet<usize> = self
            .costliest
            .iter()
            .chain(&self.longest)
            .chain(of_shape)
            .copied()
            .collect();
        let shown: Vec<(usize, &CampaignSums<'_>)> = positions
            .into_iter()
            .filter_map(|position| Some((position, campaigns.get(position)?)))
            .collect();
        let members = shown
            .iter()
            .map(|(_, campaign)| Ok((sessions.root_of(campaign.campaign)?.ordinal, campaign.members()?)))
            .collect::<Result<_, StoreFailure>>()?;
        let rows = campaign_rows(revision, members, &question.order)?;
        let items = shown.into_iter().zip(rows).map(|((position, campaign), row)| {
            let item = OverviewItem {
                is_campaign: true,
                cost: campaign.price.known_cost,
                is_cost_known: campaign.is_cost_known(),
                duration_ms: campaign.root.duration_ms,
                harness: campaign.root.harness.clone(),
                label: campaign.root.label.clone(),
                sessions: campaign.sessions(),
                unmeasured_sessions: campaign.unmeasured_sessions,
                row,
            };
            (position, item)
        });
        Ok(items.collect())
    }
}

fn dates(all: &[Session<'_>]) -> Result<Option<[Instant; 2]>, StoreFailure> {
    let times = || all.iter().filter_map(|session| session.row.active_time);
    let first = times().reduce(f64::min).map(instant_of).transpose()?;
    let last = times().reduce(f64::max).map(instant_of).transpose()?;
    Ok(first.zip(last).map(|(first, last)| [first, last]))
}

fn summary(sessions: &[Session<'_>], has_coverage: bool) -> Result<SessionSummary, StoreFailure> {
    let mut summary = SessionSummary {
        sessions: sessions.len() as u64,
        price: together(sessions.iter().map(|session| session.row.price))?,
        mean_cost: 0.0,
        priced_sessions: 0,
        priced_measured_sessions: None,
        actual_cost: 0.0,
        quota_cost: 0.0,
        unknown_actual: 0,
        fresh: 0.0,
        cache_read: 0.0,
        cache_write: 0.0,
        tok_in: 0.0,
        tok_out: 0.0,
        rtk_saved: 0.0,
        rtk_input: 0.0,
        rtk_output: 0.0,
        rtk_sessions: 0,
        turns: 0.0,
        tools: 0.0,
        unmeasured_sessions: 0,
    };
    let mut unmeasured = UnmeasuredCounter::default();
    let mut unpriced = 0;
    let mut priced_cost = 0.0;
    for Session { row, facts } in sessions {
        unmeasured.add(*facts);
        if !row.is_usage_unavailable && row.price.state == ApiPriceState::PartiallyMeasured {
            unpriced += 1;
        }
        if row.is_cost_known {
            priced_cost += row.cost_approx;
            summary.priced_sessions += 1;
        }
        summary.actual_cost += row.cost_actual.unwrap_or_default();
        summary.quota_cost += row.cost_quota.flatten().unwrap_or_default();
        summary.unknown_actual += u64::from(row.cost_actual.is_none());
        let counters = &row.counters;
        summary.fresh += counters.fresh_tokens;
        summary.cache_read += counters.tok_cr;
        summary.cache_write += counters.tok_cw;
        summary.tok_in += counters.tok_in;
        summary.tok_out += counters.tok_out;
        summary.rtk_saved += counters.rtk_saved_tokens;
        summary.rtk_input += counters.rtk_input_tokens;
        summary.rtk_output += counters.rtk_output_tokens;
        summary.rtk_sessions += u64::from(counters.rtk_saved_tokens != 0.0);
        summary.turns += counters.turns;
        summary.tools += counters.tools;
    }
    summary.unmeasured_sessions = unmeasured.count();
    summary.mean_cost = mean(priced_cost, summary.priced_sessions);
    if has_coverage {
        let measured = summary.sessions - summary.unmeasured_sessions;
        summary.priced_measured_sessions = Some(
            measured
                .checked_sub(unpriced)
                .ok_or_else(|| StoreFailure::corrupt("More Sessions are without a price than have token counters"))?,
        );
    }
    Ok(summary)
}

/// What a Session cost, and nothing when there is none.
#[expect(clippy::cast_precision_loss, reason = "a report has 50,000 Sessions at most")]
pub(super) fn mean(cost: f64, sessions: u64) -> f64 {
    cost / sessions.max(1) as f64
}

fn previous_summary(all: &[Session<'_>], question: &Question<'_>) -> Result<Option<SessionSummary>, StoreFailure> {
    let Some([first, last]) = question.previous_period() else {
        return Ok(None);
    };
    #[expect(clippy::cast_precision_loss, reason = "a difference of dates is an exact double")]
    let period = first as f64..=last as f64;
    let is_in_period = |session: &&Session<'_>| session.row.active_time.is_some_and(|time| period.contains(&time));
    let sessions: Vec<Session<'_>> = all.iter().filter(is_in_period).copied().collect();
    if sessions.is_empty() {
        return Ok(None);
    }
    summary(&sessions, false).map(Some)
}

/// The sums of one group while they are made.
struct GroupDraft<'a> {
    key: &'a str,
    cost: f64,
    is_partial: bool,
    unpriced_fresh_tokens: f64,
    cache: f64,
    fresh: f64,
    sessions: u64,
    unmeasured: UnmeasuredCounter,
}

#[derive(Default)]
struct Groups<'a> {
    drafts: Vec<GroupDraft<'a>>,
    position_of: HashMap<&'a str, usize>,
}

/// What a Session adds to a group.
struct Addition {
    cost: f64,
    is_partial: bool,
    unpriced_fresh_tokens: f64,
    cache: f64,
    fresh: f64,
}

impl<'a> Groups<'a> {
    fn add(&mut self, key: &'a str, addition: &Addition, facts: SessionFacts) {
        let position = *self.position_of.entry(key).or_insert_with(|| {
            self.drafts.push(GroupDraft {
                key,
                cost: 0.0,
                is_partial: false,
                unpriced_fresh_tokens: 0.0,
                cache: 0.0,
                fresh: 0.0,
                sessions: 0,
                unmeasured: UnmeasuredCounter::default(),
            });
            self.drafts.len() - 1
        });
        let Some(draft) = self.drafts.get_mut(position) else {
            return;
        };
        draft.cost += addition.cost;
        draft.is_partial |= addition.is_partial;
        draft.unpriced_fresh_tokens += addition.unpriced_fresh_tokens;
        draft.cache += addition.cache;
        draft.fresh += addition.fresh;
        draft.sessions += 1;
        draft.unmeasured.add(facts);
    }

    fn finish(self) -> Result<Vec<ExecutiveGroup>, StoreFailure> {
        let groups = self.drafts.into_iter().map(|draft| {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "a sum of counters, and a price refuses one that is too great"
            )]
            let unpriced = draft.unpriced_fresh_tokens as u64;
            Ok(ExecutiveGroup {
                key: draft.key.to_owned(),
                label: draft.key.to_owned(),
                price: ApiPrice::new(!draft.is_partial, unpriced, draft.cost).map_err(price_failure)?,
                tokens: draft.cache + draft.fresh,
                sessions: draft.sessions,
                unmeasured_sessions: draft.unmeasured.count(),
            })
        });
        groups.collect()
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "counters are exact doubles, and their sums are made as such"
)]
fn executive(visible: &[Session<'_>]) -> Result<ExecutiveOverview, StoreFailure> {
    let mut harnesses = Groups::default();
    let mut models = Groups::default();
    for Session { row, facts } in visible {
        let addition = Addition {
            cost: if row.is_cost_known {
                row.cost_approx
            } else {
                row.price.known_cost
            },
            is_partial: row.price.state == ApiPriceState::PartiallyMeasured,
            unpriced_fresh_tokens: row.unpriced_fresh_tokens,
            cache: row.counters.tok_cr,
            fresh: row.counters.fresh_tokens,
        };
        harnesses.add(&row.harness, &addition, *facts);
        for model in &row.models {
            let segment = &model.segment;
            let addition = Addition {
                cost: segment.cost_approx,
                is_partial: !segment.cost_known,
                unpriced_fresh_tokens: model.price.unpriced_fresh_tokens as f64,
                cache: segment.tok_cr as f64,
                fresh: segment.tok_in as f64 + segment.tok_out as f64 + segment.tok_cw as f64,
            };
            models.add(&model.key, &addition, *facts);
        }
    }
    ExecutiveOverview::new(harnesses.finish()?, models.finish()?)
}

/// The sums of the days that have a Session, in the order of the Sessions.
fn day_totals(sessions: &[Session<'_>], question: &Question<'_>) -> Result<Vec<DayTotal>, StoreFailure> {
    let mut days: Vec<(DayTotal, UnmeasuredCounter)> = Vec::new();
    let mut position_of = HashMap::new();
    for Session { row, facts } in sessions {
        let Some(time) = row.active_time else {
            continue;
        };
        let day = question.calendar.day_of(instant_of(time)?.ms())?;
        let position = *position_of.entry(day.date()).or_insert(days.len());
        if position == days.len() {
            let total = DayTotal {
                time: day.start(),
                price: nothing()?,
                sessions: 0,
                unmeasured_sessions: None,
            };
            days.push((total, UnmeasuredCounter::default()));
        }
        if let Some((total, unmeasured)) = days.get_mut(position) {
            total.price = together([total.price, row.price])?;
            total.sessions += 1;
            unmeasured.add(*facts);
        }
    }
    let has_coverage = question.query.has_counter_coverage;
    let days = days.into_iter().map(|(total, unmeasured)| DayTotal {
        unmeasured_sessions: has_coverage.then(|| unmeasured.count()),
        ..total
    });
    Ok(days.collect())
}

/// What each Session adds to the timeline: once, or once for each of its models.
fn aggregates<'a>(
    all: &[Session<'a>],
    sessions: &'a Sessions,
    dimension: TimelineDimension,
) -> Result<Vec<Aggregate<'a>>, StoreFailure> {
    let mut aggregates = Vec::with_capacity(all.len());
    for Session { row, facts } in all {
        let Some(time) = row.active_time else {
            continue;
        };
        let time = instant_of(time)?.ms();
        if dimension == TimelineDimension::Model {
            aggregates.extend(by_model(row, time));
            continue;
        }
        let value = match dimension {
            TimelineDimension::Campaign => {
                let campaign = sessions.campaigns.get(facts.campaign).ok_or_else(no_item)?;
                let key = sessions.timeline_keys.get(facts.campaign).ok_or_else(no_item)?;
                of(key, &sessions.root_of(campaign)?.label)
            }
            TimelineDimension::Harness => of(&row.harness, &row.harness),
            TimelineDimension::Machine => {
                let label = Some(row.machine_label.as_str()).filter(|label| !label.is_empty());
                of(
                    row.machine_id.as_deref().unwrap_or_default(),
                    label.unwrap_or("Unknown machine"),
                )
            }
            TimelineDimension::Model => of(&row.model_key, &row.model_key),
            TimelineDimension::Origin => match row.origin {
                Some(origin) => of_origin(origin),
                None => AggregateValue::Missing(row.origin_cause.transpose().map_err(|_| {
                    StoreFailure::corrupt("Report revision contains an invalid origin provenance kind")
                })?),
            },
            TimelineDimension::Project => of(&row.project_key, &row.project_label),
            TimelineDimension::Provider => of(&row.provider, &row.provider),
        };
        let counters = &row.counters;
        aggregates.push(Aggregate {
            time,
            value,
            sums: TimelineEntry {
                price: row.price,
                sessions: 1,
                tokens: counters.tok_cr + (counters.tok_cw + counters.tok_in + counters.tok_out),
            },
        });
    }
    Ok(aggregates)
}

const fn of<'a>(key: &'a str, label: &'a str) -> AggregateValue<'a> {
    AggregateValue::Of {
        key,
        label,
        has_label_conflict: false,
    }
}

pub(super) const fn of_origin(origin: SessionOrigin) -> AggregateValue<'static> {
    match origin {
        SessionOrigin::Classifier => of("classifier", "Automated review"),
        SessionOrigin::Human => of("human", "Human"),
        SessionOrigin::Subagent => of("subagent", "Delegated"),
    }
}

/// A Session counts once, for its main model, or for its first one when the main one did nothing.
fn by_model(row: &OverviewRow, time: i64) -> impl Iterator<Item = Aggregate<'_>> {
    let main = row
        .models
        .iter()
        .position(|model| model.key == row.model_key)
        .unwrap_or_default();
    row.models.iter().enumerate().map(move |(position, model)| {
        let segment = &model.segment;
        #[expect(clippy::cast_precision_loss, reason = "counters are exact doubles")]
        let tokens = segment.tok_cr as f64 + (segment.tok_cw as f64 + segment.tok_in as f64 + segment.tok_out as f64);
        Aggregate {
            time,
            value: of(&model.key, &model.key),
            sums: TimelineEntry {
                price: model.price,
                sessions: u64::from(position == main),
                tokens,
            },
        }
    })
}

/// `None` when no Session has a date.
fn punchcard(visible: &[Session<'_>], question: &Question<'_>) -> Result<Option<Punchcard>, StoreFailure> {
    let mut cells = vec![vec![(PunchcardCell::default(), UnmeasuredCounter::default()); HOURS]; 7];
    for Session { row, facts } in visible {
        let Some(time) = row.active_time else {
            continue;
        };
        let at = question.report_zone.weekday_and_hour(instant_of(time)?);
        let day = cells.get_mut(usize::from(at.weekday));
        if let Some((cell, unmeasured)) = day.and_then(|day| day.get_mut(usize::from(at.hour))) {
            cell.sessions += 1;
            if row.is_cost_known {
                cell.cost += row.cost_approx;
            }
            unmeasured.add(*facts);
        }
    }
    let max_sessions = cells.iter().flatten().map(|(cell, _)| cell.sessions).max();
    let Some(max_sessions) = max_sessions.filter(|max_sessions| *max_sessions > 0) else {
        return Ok(None);
    };
    let has_coverage = question.query.has_counter_coverage;
    let counted = |(cell, unmeasured): (PunchcardCell, UnmeasuredCounter)| PunchcardCell {
        unmeasured_sessions: (has_coverage && cell.sessions > 0).then(|| unmeasured.count()),
        ..cell
    };
    Ok(Some(Punchcard {
        cells: cells
            .into_iter()
            .map(|day| day.into_iter().map(counted).collect())
            .collect(),
        max_sessions,
    }))
}
