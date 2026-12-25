//! The overview as it is made from the sums of SQLite.

use std::collections::HashMap;
use std::hash::Hash;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::served_row::SortField;
use ai_usage_domain::usage_row::{OriginProvenance, SessionOrigin};
use ai_usage_store::StoreFailure;
use ai_usage_store::report_overview::instant_of;
use ai_usage_store::report_overview::sums::{
    GroupSums, NotableItem, SessionSums, TimelineDimension, TimelineSums, day_sums, grouped_sums, notable_items,
    row_at, session_sums, timeline_sums, unmeasured_by_day,
};
use ai_usage_store::served::ServedRevision;
use ai_usage_store::session_filter::{SessionFilter, SessionSort};
use ai_usage_store::session_read;
use ai_usage_store::session_row::SessionRow;
use serde::Deserialize;
use serde::de::IntoDeserializer as _;
use serde::de::value::{Error, StrDeserializer};

use super::days::{DayTotal, records};
use super::executive::{ExecutiveGroup, ExecutiveOverview};
use super::heatmap::heatmap;
use super::rows::{mean, of_origin};
use super::timeline::{Aggregate, AggregateValue, TimelineEntry, timeline};
use super::{Overview, OverviewItem, Question, SessionSummary, nothing, together};
use crate::calendar::Calendar;

pub(super) fn overview(revision: &ServedRevision<'_>, question: &Question<'_>) -> Result<Overview, StoreFailure> {
    revision.tell_time_in(question.zone)?;
    let calendar = &question.calendar;
    let filter = question.query.scope.filter();
    let has_coverage = question.query.has_counter_coverage;

    let sums = timeline_sums(revision, &question.everlasting, question.query.dimension)?;
    let mut all_days = days_of(calendar, &sums)?;
    let mut days = Vec::new();
    for day in day_sums(revision, filter)? {
        days.push(DayTotal {
            time: calendar.moment_of(&day.day)?,
            price: day.price,
            sessions: day.sessions,
            unmeasured_sessions: None,
        });
    }
    if has_coverage {
        count_unmeasured(revision, &question.everlasting, calendar, &mut all_days)?;
        count_unmeasured(revision, filter, calendar, &mut days)?;
    }

    let notable = notable_items(revision, filter)?;
    let mut rows = NotableRows::default();
    let top_items = notable
        .costliest
        .iter()
        .map(|item| rows.item_of(revision, question, item))
        .collect::<Result<Vec<_>, _>>()?;
    let longest = notable
        .longest
        .map(|item| rows.item_of(revision, question, &item))
        .transpose()?;
    let groups = grouped_sums(revision, filter)?;
    let aggregates: Vec<Aggregate<'_>> = sums
        .iter()
        .map(|sums| aggregate(calendar, sums, question.query.dimension))
        .collect::<Result<_, _>>()?;
    Ok(Overview {
        metadata: question.metadata.clone(),
        dates: dates(&sums)?,
        summary: summary(session_sums(revision, filter)?, has_coverage)?,
        timeline: timeline(
            calendar,
            aggregates.iter().copied(),
            question.query.granularity,
            [filter.from, filter.to],
            question.query.max_buckets,
        )?,
        executive: ExecutiveOverview::new(executive(groups.harnesses), executive(groups.models))?,
        heatmap: heatmap(calendar, &all_days, question.now)?,
        previous_summary: previous_summary(revision, question)?,
        punchcard: None,
        records: records(calendar, top_items.first().cloned(), longest, &days, &all_days)?,
        shape: None,
        top_items,
    })
}

fn dates(sums: &[TimelineSums]) -> Result<Option<[Instant; 2]>, StoreFailure> {
    let first = sums.iter().map(|sums| sums.first_time).reduce(f64::min);
    let last = sums.iter().map(|sums| sums.last_time).reduce(f64::max);
    let [first, last] = [first, last].map(|time| time.map(instant_of).transpose());
    Ok(first?.zip(last?).map(|(first, last)| [first, last]))
}

fn aggregate<'a>(
    calendar: &Calendar,
    sums: &'a TimelineSums,
    dimension: TimelineDimension,
) -> Result<Aggregate<'a>, StoreFailure> {
    let is_by_origin = dimension == TimelineDimension::Origin;
    let value = match (sums.key.as_deref(), sums.label.as_deref()) {
        (None, _) if is_by_origin => {
            let cause = sums.cause.as_deref().map(named::<OriginProvenance>).transpose()?;
            AggregateValue::Missing(cause)
        }
        (Some(origin), Some(_)) if is_by_origin => of_origin(named::<SessionOrigin>(origin)?),
        (Some(key), Some(label)) => AggregateValue::Of {
            key,
            label,
            has_label_conflict: sums.has_label_conflict,
        },
        (None, _) | (_, None) => {
            return Err(StoreFailure::corrupt(
                "Report revision contains an invalid timeline aggregate",
            ));
        }
    };
    Ok(Aggregate {
        time: calendar.moment_of(&sums.day)?,
        value,
        sums: TimelineEntry {
            price: sums.price,
            sessions: sums.sessions,
            tokens: sums.tokens,
        },
    })
}

/// A name of a list that the store keeps as a text.
fn named<'a, T: Deserialize<'a>>(name: &'a str) -> Result<T, StoreFailure> {
    let name: StrDeserializer<'a, Error> = name.into_deserializer();
    T::deserialize(name).map_err(|error| StoreFailure::corrupt(error.to_string()))
}

/// The sums of each day. They are those of its values together, unless a Session is in several of these.
fn days_of(calendar: &Calendar, sums: &[TimelineSums]) -> Result<Vec<DayTotal>, StoreFailure> {
    let mut days: Vec<DayTotal> = Vec::new();
    let mut position_of = HashMap::new();
    for part in sums {
        let position = *position_of.entry(part.day.as_str()).or_insert(days.len());
        if position == days.len() {
            let total = part.day_total.as_ref();
            days.push(DayTotal {
                time: calendar.moment_of(&part.day)?,
                price: total.map_or_else(nothing, |total| Ok(total.price))?,
                sessions: total.map_or(0, |total| total.sessions),
                unmeasured_sessions: None,
            });
        }
        if part.day_total.is_none()
            && let Some(day) = days.get_mut(position)
        {
            day.price = together([day.price, part.price])?;
            day.sessions += part.sessions;
        }
    }
    Ok(days)
}

fn count_unmeasured(
    revision: &ServedRevision<'_>,
    filter: &SessionFilter,
    calendar: &Calendar,
    days: &mut [DayTotal],
) -> Result<(), StoreFailure> {
    let mut unmeasured = HashMap::new();
    for (day, sessions) in unmeasured_by_day(revision, filter)? {
        unmeasured.insert(calendar.moment_of(&day)?, sessions);
    }
    for day in days {
        day.unmeasured_sessions = Some(unmeasured.get(&day.time).copied().unwrap_or_default());
    }
    Ok(())
}

fn executive(groups: Vec<GroupSums>) -> Vec<ExecutiveGroup> {
    let groups = groups.into_iter().map(|group| ExecutiveGroup {
        label: group.key.clone(),
        key: group.key,
        price: group.price,
        tokens: group.cache + group.fresh,
        sessions: group.sessions,
        unmeasured_sessions: group.unmeasured_sessions,
    });
    groups.collect()
}

fn summary(sums: Option<SessionSums>, has_coverage: bool) -> Result<SessionSummary, StoreFailure> {
    let sums = match sums {
        Some(sums) => sums,
        None => SessionSums {
            sessions: 0,
            price: nothing()?,
            priced_cost: 0.0,
            priced_sessions: 0,
            measured_unpriced_sessions: 0,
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
        },
    };
    let priced_measured = sums
        .sessions
        .checked_sub(sums.unmeasured_sessions)
        .and_then(|measured| measured.checked_sub(sums.measured_unpriced_sessions));
    if has_coverage && priced_measured.is_none() {
        return Err(StoreFailure::corrupt(
            "More Sessions are without a price than have token counters",
        ));
    }
    Ok(SessionSummary {
        sessions: sums.sessions,
        price: sums.price,
        mean_cost: mean(sums.priced_cost, sums.priced_sessions),
        priced_sessions: sums.priced_sessions,
        priced_measured_sessions: priced_measured.filter(|_| has_coverage),
        actual_cost: sums.actual_cost,
        quota_cost: sums.quota_cost,
        unknown_actual: sums.unknown_actual,
        fresh: sums.fresh,
        cache_read: sums.cache_read,
        cache_write: sums.cache_write,
        tok_in: sums.tok_in,
        tok_out: sums.tok_out,
        rtk_saved: sums.rtk_saved,
        rtk_input: sums.rtk_input,
        rtk_output: sums.rtk_output,
        rtk_sessions: sums.rtk_sessions,
        turns: sums.turns,
        tools: sums.tools,
        unmeasured_sessions: sums.unmeasured_sessions,
    })
}

fn previous_summary(
    revision: &ServedRevision<'_>,
    question: &Question<'_>,
) -> Result<Option<SessionSummary>, StoreFailure> {
    let Some(period) = question.previous_period() else {
        return Ok(None);
    };
    let [from, to] = period.map(Instant::from_ms);
    if from.is_none() || to.is_none() {
        return Err(StoreFailure::corrupt("The time before the period has no beginning"));
    }
    let filter = SessionFilter {
        from,
        to,
        ..question.everlasting.clone()
    };
    let sums = session_sums(revision, &filter)?;
    sums.map(|sums| summary(Some(sums), false)).transpose()
}

/// The rows that were read. The longest item is often one of those that cost the most, and a campaign can have most of the
/// Sessions of a report, of which a request reads each once.
#[derive(Default)]
struct NotableRows {
    of_campaign: HashMap<String, SessionRow>,
    /// By their places in the report.
    of_session: HashMap<i64, SessionRow>,
}

impl NotableRows {
    /// An item with its row, which is the same as in the list of the Sessions.
    fn item_of(
        &mut self,
        revision: &ServedRevision<'_>,
        question: &Question<'_>,
        item: &NotableItem,
    ) -> Result<OverviewItem, StoreFailure> {
        let row = match &item.campaign_key {
            None => once(&mut self.of_session, &item.root_ordinal, || {
                row_at(revision, item.root_ordinal, &question.order)
            }),
            Some(key) => once(&mut self.of_campaign, key, || campaign_row(revision, question, key)),
        }?;
        Ok(OverviewItem {
            is_campaign: item.campaign_key.is_some(),
            cost: item.cost,
            is_cost_known: item.is_cost_known,
            duration_ms: item.duration_ms,
            harness: row.text("harness").unwrap_or_default().to_owned(),
            label: row.text("sessionLabel").unwrap_or_default().to_owned(),
            sessions: item.sessions,
            unmeasured_sessions: item.unmeasured_sessions,
            row,
        })
    }
}

/// The row that was read before, or the one that is read now.
fn once<K: Clone + Eq + Hash>(
    rows: &mut HashMap<K, SessionRow>,
    key: &K,
    read: impl FnOnce() -> Result<SessionRow, StoreFailure>,
) -> Result<SessionRow, StoreFailure> {
    if let Some(row) = rows.get(key) {
        return Ok(row.clone());
    }
    let row = read()?;
    rows.insert(key.clone(), row.clone());
    Ok(row)
}

fn campaign_row(revision: &ServedRevision<'_>, question: &Question<'_>, key: &str) -> Result<SessionRow, StoreFailure> {
    // The fingerprint of the report, and how many Sessions the campaign has.
    revision.count_rows(2)?;
    let mut filter = question.query.scope.filter().clone();
    filter.campaign_keys = vec![key.to_owned()];
    let by_date = [SessionSort {
        field: SortField::Date,
        is_descending: true,
    }];
    let items = session_read::campaign_items(revision, &filter, &by_date)?;
    let first = items.get(..1).unwrap_or_default();
    let campaigns = session_read::campaign_rows(revision, &filter, first, &question.order)?;
    let campaign = campaigns.into_iter().next();
    campaign
        .map(|campaign| campaign.row)
        .ok_or_else(|| StoreFailure::corrupt("Focused report query database omitted an Overview campaign display row"))
}
