//! `report.focusedOverview`.

use std::collections::BTreeMap;

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::{Amount, Count, Finite};
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::report as contract;
use ai_usage_contract::session as session_contract;
use ai_usage_contract::text::Instant;
use ai_usage_domain::instant::Instant as StoredInstant;
use ai_usage_domain::provenance::{ApiPrice, ApiPriceState};
use ai_usage_domain::usage_row::OriginProvenance;
use ai_usage_reports::overview::{
    Axis, CalendarDay, CalendarHeatmap, ExecutiveGroup, Granularity, Overview, OverviewItem, OverviewQuery,
    OverviewRecords, Punchcard, SessionShape, SessionSummary, Sums, Timeline, TimelineEntry, TimelineGap,
    TimelineSeries, overview,
};
use ai_usage_reports::scope::ReportScope;
use ai_usage_store::report_overview::sums::TimelineDimension;

use crate::operation::{Answer, Encoded, Failure};
use crate::output::tell_failure;
use crate::question::{Question, filter_of};
use crate::services::Services;
use crate::session::row_of;

type Id = contract::FocusedOverview;

/// A part of a timeline that no Session is in. No other is shorter, so an answer has room for no more than so many of these.
const LEAST_BUCKET: &str = concat!(
    r#"{"byKey":{},"date":"1970-01-01T00:00:00.000Z","#,
    r#""priceMeasurement":{"knownCost":0,"state":"zero","unpricedFreshTokens":0},"#,
    r#""sessions":0,"tokens":0,"total":0,"unclassified":null},"#,
);

impl Answer<Id> for Services {
    async fn answer(&self, request: contract::OverviewRequest) -> Result<Encoded<Id>, Failure> {
        let contract::OverviewRequest {
            include_advanced,
            include_counter_coverage,
            query,
            timeline,
        } = request;
        let scope = ReportScope::new(
            query.revision.as_str().to_owned(),
            filter_of(query.filters, query.range),
        );
        let query = OverviewQuery {
            scope,
            is_advanced: include_advanced,
            has_counter_coverage: include_counter_coverage.is_some(),
            dimension: dimension_of(timeline.dimension),
            granularity: granularity_of(timeline.granularity),
            max_buckets: Id::MAXIMUM_ANSWER_BYTES / LEAST_BUCKET.len(),
        };
        let question = Question::new(query.fingerprint(), query.scope.revision());
        let zone = self.zone.clone();
        self.answer_from_revision(
            question,
            move |snapshot, now| overview(snapshot, &query, &zone, now),
            move |read, question| described(read, timeline, question),
            contract::OverviewResult::Failed,
            Refusal::of_operation::<Id>(
                Family::IncompatibleStore,
                "The requested report overview is unavailable.",
                None,
            ),
        )
        .await
    }
}

fn described(
    read: Overview,
    options: contract::TimelineOptions,
    question: &Question,
) -> Result<contract::OverviewResult, Failure> {
    match overview_of(read, options, question) {
        Ok(data) => Ok(contract::OverviewResult::Read(contract::ReadOverview {
            data: Box::new(data),
            ok: Is,
            request_fingerprint: question.fingerprint.clone(),
            revision: question.revision.clone(),
        })),
        Err(Unanswerable::OutOfBounds) => {
            tell_failure(Id::ID, "a sum of the report is out of its bounds");
            Ok(contract::OverviewResult::Failed(question.query_failed()))
        }
        Err(Unanswerable::Undescribed(failure)) => Err(failure),
    }
}

/// Why what was read makes no answer.
enum Unanswerable {
    /// Numbers that the API does not allow, alone or together, which rows that are valid one by one can still add up to.
    OutOfBounds,
    /// A defect of this program.
    Undescribed(Failure),
}

impl From<Failure> for Unanswerable {
    fn from(failure: Failure) -> Self {
        Self::Undescribed(failure)
    }
}

type Described<T> = Result<T, Unanswerable>;

const fn dimension_of(dimension: contract::ReportDimension) -> TimelineDimension {
    match dimension {
        contract::ReportDimension::Campaign => TimelineDimension::Campaign,
        contract::ReportDimension::Harness => TimelineDimension::Harness,
        contract::ReportDimension::Machine => TimelineDimension::Machine,
        contract::ReportDimension::Model => TimelineDimension::Model,
        contract::ReportDimension::Origin => TimelineDimension::Origin,
        contract::ReportDimension::Provider => TimelineDimension::Provider,
        contract::ReportDimension::Project => TimelineDimension::Project,
    }
}

const fn granularity_of(granularity: contract::TimelineGranularity) -> Granularity {
    match granularity {
        contract::TimelineGranularity::Day => Granularity::Day,
        contract::TimelineGranularity::Month => Granularity::Month,
        contract::TimelineGranularity::Week => Granularity::Week,
    }
}

fn amount(value: f64) -> Described<Amount> {
    Amount::new(value).ok_or(Unanswerable::OutOfBounds)
}

fn count(value: u64) -> Described<Count> {
    Count::new(value).ok_or(Unanswerable::OutOfBounds)
}

/// A count of some of these Sessions. The two are counted apart, and those of a damaged store do not fit together.
fn part_of(some: u64, all: u64) -> Described<Count> {
    if some > all {
        return Err(Unanswerable::OutOfBounds);
    }
    count(some)
}

fn some_of(some: Option<u64>, all: u64) -> Described<Option<Count>> {
    some.map(|some| part_of(some, all)).transpose()
}

/// A count of tokens, which is summed as a double.
fn tokens(value: f64) -> Described<Count> {
    if !(value.is_finite() && value >= 0.0 && value.fract() == 0.0) {
        return Err(Unanswerable::OutOfBounds);
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number, and a count refuses one that is too great"
    )]
    count(value as u64)
}

fn instant(at: StoredInstant) -> Described<Instant> {
    Instant::parse(&at.to_string()).ok_or(Unanswerable::OutOfBounds)
}

fn price(price: ApiPrice) -> Described<session_contract::PriceMeasurement> {
    Ok(session_contract::PriceMeasurement {
        known_cost: amount(price.known_cost)?,
        state: match price.state {
            ApiPriceState::Measured => session_contract::PriceState::Measured,
            ApiPriceState::PartiallyMeasured => session_contract::PriceState::PartiallyMeasured,
            ApiPriceState::Zero => session_contract::PriceState::Zero,
        },
        unpriced_fresh_tokens: count(price.unpriced_fresh_tokens)?,
    })
}

fn all<T, Told>(values: impl IntoIterator<Item = T>, told: impl Fn(T) -> Described<Told>) -> Described<Vec<Told>> {
    values.into_iter().map(told).collect()
}

fn overview_of(
    read: Overview,
    options: contract::TimelineOptions,
    question: &Question,
) -> Described<contract::Overview> {
    let Overview {
        metadata,
        dates,
        summary,
        timeline,
        executive,
        heatmap,
        previous_summary,
        punchcard,
        records,
        shape,
        top_items,
    } = read;
    let stored = |error| Unanswerable::Undescribed(Failure::new(Refusal::invalid_answer(), error));
    Ok(contract::Overview {
        date_domain: match dates {
            Some([first, last]) => Some(contract::DateDomain {
                first: instant(first)?,
                last: instant(last)?,
            }),
            None => None,
        },
        metadata: contract::OverviewMetadata {
            filters: serde_json::from_value(metadata.filters).map_err(stored)?,
            generated_at: serde_json::from_value(metadata.generated_at).map_err(stored)?,
            omitted_rows: serde_json::from_value(metadata.omitted_rows).map_err(stored)?,
            time_zone: metadata.time_zone,
        },
        request_fingerprint: question.fingerprint.clone(),
        revision: question.revision.clone(),
        timeline: timeline.map(|timeline| timeline_of(timeline, options)).transpose()?,
        view: contract::OverviewView {
            advanced_summary: advanced_summary(summary.sessions, punchcard.is_some(), shape.is_some()),
            executive: contract::ExecutiveOverview {
                harnesses: all(executive.harnesses, group_of)?,
                models: all(executive.models, group_of)?,
            },
            heatmap: heatmap.map(heatmap_of).transpose()?,
            previous_summary: previous_summary.as_ref().map(summary_of).transpose()?,
            punchcard: punchcard.map(punchcard_of).transpose()?,
            records: records.map(records_of).transpose()?,
            session_shape: shape.map(shape_of).transpose()?,
            top_sessions: all(top_items, item_of)?,
        },
        summary: summary_of(&summary)?,
    })
}

fn summary_of(summary: &SessionSummary) -> Described<contract::OverviewSummary> {
    Ok(contract::OverviewSummary {
        actual_cost: amount(summary.actual_cost)?,
        cache_read: amount(summary.cache_read)?,
        cache_write: amount(summary.cache_write)?,
        cost_quota: amount(summary.quota_cost)?,
        fresh: amount(summary.fresh)?,
        mean_cost: amount(summary.mean_cost)?,
        price_measurement: price(summary.price)?,
        priced_measured_sessions: some_of(
            summary.priced_measured_sessions,
            summary.sessions.saturating_sub(summary.unmeasured_sessions),
        )?,
        priced_sessions: count(summary.priced_sessions)?,
        rtk_input: amount(summary.rtk_input)?,
        rtk_output: amount(summary.rtk_output)?,
        rtk_saved: amount(summary.rtk_saved)?,
        rtk_sessions: count(summary.rtk_sessions)?,
        session_count: count(summary.sessions)?,
        tok_in: amount(summary.tok_in)?,
        tok_out: amount(summary.tok_out)?,
        tools: amount(summary.tools)?,
        total_cost: amount(summary.price.known_cost)?,
        turns: amount(summary.turns)?,
        unknown_actual: count(summary.unknown_actual)?,
        unmeasured_sessions: part_of(summary.unmeasured_sessions, summary.sessions)?,
    })
}

fn advanced_summary(sessions: u64, has_punchcard: bool, has_session_shape: bool) -> Option<contract::AdvancedSummary> {
    let analyses = match (has_session_shape, has_punchcard) {
        (true, true) => "Duration/value patterns and weekly/hourly activity",
        (true, false) => "Duration/value patterns",
        (false, true) => "Weekly/hourly activity",
        (false, false) => return None,
    };
    let noun = if sessions == 1 { "session" } else { "sessions" };
    Some(contract::AdvancedSummary {
        has_punchcard,
        has_session_shape,
        summary: format!("{analyses} · {sessions} {noun}"),
    })
}

fn group_of(group: ExecutiveGroup) -> Described<contract::ExecutiveGroup> {
    Ok(contract::ExecutiveGroup {
        key: group.key,
        label: group.label,
        price_measurement: price(group.price)?,
        processed_tokens: amount(group.tokens)?,
        sessions: count(group.sessions)?,
        total: amount(group.price.known_cost)?,
        unmeasured_sessions: part_of(group.unmeasured_sessions, group.sessions)?,
    })
}

fn timeline_of(timeline: Timeline, options: contract::TimelineOptions) -> Described<contract::Timeline> {
    let Timeline {
        buckets,
        all: total,
        max_sessions,
        max_tokens,
        max_cost,
        range_totals,
        series,
        unclassified,
    } = timeline;
    let first = buckets.first().map(|bucket| bucket.start);
    let last = buckets.last().map(|bucket| bucket.start);
    let bucket_start = |start: Option<StoredInstant>| instant(start.ok_or(Unanswerable::OutOfBounds)?);
    Ok(contract::Timeline {
        dimension: options.dimension,
        first: bucket_start(first)?,
        grand_sessions: count(total.sessions)?,
        grand_tokens: tokens(total.tokens)?,
        grand_total: amount(total.price.known_cost)?,
        granularity: options.granularity,
        last: bucket_start(last)?,
        max_bucket_sessions: count(max_sessions)?,
        max_bucket_tokens: tokens(max_tokens)?,
        max_bucket_total: amount(max_cost)?,
        price_measurement: price(total.price)?,
        buckets: all(buckets, |bucket| {
            Ok(contract::TimelineBucket {
                by_key: entries_of(&bucket.sums, &series)?,
                date: instant(bucket.start)?,
                price_measurement: price(bucket.sums.all.price)?,
                sessions: count(bucket.sums.all.sessions)?,
                tokens: tokens(bucket.sums.all.tokens)?,
                total: amount(bucket.sums.all.price.known_cost)?,
                unclassified: bucket.sums.unclassified.map(gap_of).transpose()?,
            })
        })?,
        range_totals: match range_totals {
            Some(totals) => Some(contract::TimelineRangeTotals {
                by_key: entries_of(&totals.sums, &series)?,
                first_day: totals.first_day,
                last_day: totals.last_day,
                price_measurement: price(totals.sums.all.price)?,
                sessions: count(totals.sums.all.sessions)?,
                tokens: tokens(totals.sums.all.tokens)?,
                total: amount(totals.sums.all.price.known_cost)?,
                unclassified: totals.sums.unclassified.map(gap_of).transpose()?,
            }),
            None => None,
        },
        series: all(series, series_of)?,
        unclassified: unclassified.map(gap_of).transpose()?,
    })
}

fn entries_of(sums: &Sums, series: &[TimelineSeries]) -> Described<BTreeMap<String, contract::TimelineEntry>> {
    let entries = sums.entries.iter().map(|(position, entry)| {
        let series = series.get(*position).ok_or(Unanswerable::OutOfBounds)?;
        Ok((series.key.clone(), entry_of(entry)?))
    });
    entries.collect()
}

fn entry_of(entry: &TimelineEntry) -> Described<contract::TimelineEntry> {
    Ok(contract::TimelineEntry {
        cost: amount(entry.price.known_cost)?,
        price_measurement: price(entry.price)?,
        sessions: count(entry.sessions)?,
        tokens: tokens(entry.tokens)?,
    })
}

fn series_of(series: TimelineSeries) -> Described<contract::TimelineSeries> {
    let (member_keys, member_summaries) = match series.members {
        Some(members) => {
            let summaries = all(members.summaries, |(label, sessions, cost)| {
                Ok(contract::TimelineMember {
                    label,
                    sessions: count(sessions)?,
                    total: amount(cost)?,
                })
            })?;
            (Some(members.keys), Some(summaries))
        }
        None => (None, None),
    };
    Ok(contract::TimelineSeries {
        key: series.key,
        label: series.label,
        label_conflict: series.has_label_conflict.then_some(Is),
        member_keys,
        member_summaries,
        price_measurement: price(series.sums.price)?,
        sessions: count(series.sums.sessions)?,
        tokens: tokens(series.sums.tokens)?,
        total: amount(series.sums.price.known_cost)?,
    })
}

fn gap_of(gap: TimelineGap) -> Described<contract::TimelineGap> {
    Ok(contract::TimelineGap {
        causes: all(gap.causes, |(cause, sessions)| {
            Ok(contract::TimelineGapCause {
                kind: match cause {
                    OriginProvenance::OriginUnsupported => session_contract::OriginProvenance::OriginUnsupported,
                    OriginProvenance::OriginAbsent => session_contract::OriginProvenance::OriginAbsent,
                    OriginProvenance::OriginDegraded => session_contract::OriginProvenance::OriginDegraded,
                },
                sessions: count(sessions)?,
            })
        })?,
        price_measurement: price(gap.sums.price)?,
        sessions: count(gap.sums.sessions)?,
        tokens: tokens(gap.sums.tokens)?,
        total: amount(gap.sums.price.known_cost)?,
    })
}

fn heatmap_of(heatmap: CalendarHeatmap) -> Described<contract::CalendarHeatmap> {
    let day_of = |day: CalendarDay| {
        Ok(contract::CalendarDay {
            cost: amount(day.price.known_cost)?,
            date: instant(day.start)?,
            level: day.level,
            price_measurement: price(day.price)?,
            sessions: count(day.sessions)?,
            unmeasured_sessions: some_of(day.unmeasured_sessions, day.sessions)?,
        })
    };
    Ok(contract::CalendarHeatmap {
        month_labels: heatmap.month_labels,
        today_key: heatmap.today,
        weeks: all(heatmap.weeks, |week| {
            Ok(contract::CalendarWeek {
                days: all(week, |day| day.map(day_of).transpose())?,
            })
        })?,
    })
}

fn punchcard_of(punchcard: Punchcard) -> Described<contract::Punchcard> {
    Ok(contract::Punchcard {
        cells: all(punchcard.cells, |hours| {
            let hours = all(hours, |cell| {
                Ok(contract::PunchcardCell {
                    cost: amount(cell.cost)?,
                    sessions: count(cell.sessions)?,
                    unmeasured_sessions: some_of(cell.unmeasured_sessions, cell.sessions)?,
                })
            })?;
            Ok(contract::PunchcardDay(hours))
        })?,
        max_sessions: count(punchcard.max_sessions)?,
    })
}

fn records_of(records: OverviewRecords) -> Described<contract::OverviewRecords> {
    Ok(contract::OverviewRecords {
        busiest: match records.busiest {
            Some(day) => Some(contract::BusiestDay {
                cost: amount(day.cost)?,
                date: instant(day.start)?,
                sessions: count(day.sessions)?,
                unmeasured_sessions: some_of(day.unmeasured_sessions, day.sessions)?,
            }),
            None => None,
        },
        longest: records.longest.map(item_of).transpose()?,
        streak: count(records.streak)?,
        streak_end: records.last_day.map(instant).transpose()?,
        top_cost: records.costliest.map(item_of).transpose()?,
    })
}

fn item_of(item: OverviewItem) -> Described<contract::OverviewItem> {
    Ok(contract::OverviewItem {
        cost_approx: amount(item.cost)?,
        cost_known: item.is_cost_known,
        duration_ms: item.duration_ms.map(amount).transpose()?,
        harness: item.harness,
        kind: if item.is_campaign {
            contract::OverviewItemKind::Campaign
        } else {
            contract::OverviewItemKind::Session
        },
        label: item.label,
        row: Box::new(row_of(item.row)?),
        session_count: count(item.sessions)?,
        unmeasured_sessions: part_of(item.unmeasured_sessions, item.sessions)?,
    })
}

fn shape_of(shape: SessionShape<OverviewItem>) -> Described<contract::SessionShape> {
    /// What the page has room for. Every harness has a point at least.
    const MAXIMUM_HARNESSES: usize = 240;
    if shape.harnesses.len() > MAXIMUM_HARNESSES {
        return Err(Unanswerable::OutOfBounds);
    }
    let (x_domain, x_ticks) = axis_of(shape.durations)?;
    let (y_domain, y_ticks) = axis_of(shape.costs)?;
    Ok(contract::SessionShape {
        harnesses: shape.harnesses,
        harness_summaries: all(shape.summaries, |harness| {
            let [cost_min, cost_max] = harness.costs;
            let [duration_min, duration_max] = harness.durations;
            Ok(contract::ShapeHarness {
                cost_max: amount(cost_max)?,
                cost_min: amount(cost_min)?,
                duration_max: amount(duration_max)?,
                duration_min: amount(duration_min)?,
                groups: count(harness.campaigns)?,
                harness: harness.harness,
                sessions: count(harness.sessions)?,
            })
        })?,
        outliers: all(shape.outliers, item_of)?,
        points: all(shape.points, |point| {
            let contract::OverviewItem {
                cost_approx,
                cost_known,
                duration_ms,
                harness,
                kind,
                label,
                row,
                session_count,
                unmeasured_sessions,
            } = item_of(point.item)?;
            Ok(contract::ShapePoint {
                aggregate_count: count(point.sessions)?,
                cost_approx,
                cost_known,
                duration_ms,
                harness,
                kind,
                label,
                row,
                session_count,
                unmeasured_sessions,
            })
        })?,
        total_points: count(shape.sessions)?,
        x_domain,
        x_ticks,
        y_domain,
        y_ticks,
    })
}

fn axis_of(axis: Axis) -> Described<(contract::AxisDomain, Vec<contract::AxisTick>)> {
    let end = |value| Finite::new(value).ok_or(Unanswerable::OutOfBounds);
    let domain = contract::AxisDomain {
        max: end(axis.max)?,
        min: end(axis.min)?,
    };
    let ticks = all(axis.ticks, |tick| {
        Ok(contract::AxisTick {
            label: tick.label.to_owned(),
            value: amount(tick.value)?,
        })
    })?;
    Ok((domain, ticks))
}

#[cfg(test)]
mod tests {
    use ai_usage_contract::answer::to_json;

    use super::*;

    #[test]
    fn no_part_of_a_timeline_is_shorter_than_the_least_one() {
        let bucket = contract::TimelineBucket {
            by_key: BTreeMap::new(),
            date: Instant::parse("1970-01-01T00:00:00.000Z").unwrap(),
            price_measurement: price(ApiPrice::combine([]).unwrap()).ok().unwrap(),
            sessions: Count::new(0).unwrap(),
            tokens: Count::new(0).unwrap(),
            total: Amount::new(0.0).unwrap(),
            unclassified: None,
        };
        let written = to_json(&bucket, LEAST_BUCKET.len()).unwrap();
        // A comma follows it.
        assert_eq!(written.len() + 1, LEAST_BUCKET.len());
    }
}
