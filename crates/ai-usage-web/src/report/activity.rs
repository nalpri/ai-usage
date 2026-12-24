//! `report.activityRange`.

use ai_usage_contract::choice::Is;
use ai_usage_contract::number::Count;
use ai_usage_contract::report as contract;
use ai_usage_contract::session::{SessionFilters, SessionRange};
use ai_usage_contract::text::{Day, Instant, Revision};
use ai_usage_reports::activity::{
    ActivityCell, ActivityLatest, ActivityPeriod, ActivityQuery, ActivityRange, activity_range,
};

use super::unanswerable;
use crate::operation::{Answer, Encoded, Failure};
use crate::question::filter_of;
use crate::services::Services;

type Id = contract::ActivityRange;

impl Answer<Id> for Services {
    async fn answer(&self, request: contract::ReportActivitySelection) -> Result<Encoded<Id>, Failure> {
        let query = query_of(request);
        let zone = self.zone.clone();
        self.read_current(
            move |snapshot, now| activity_range(snapshot, &query, &zone, now),
            |range| {
                Ok(contract::ReportActivityResult::Read(contract::ReadActivity {
                    ok: Is,
                    range: range_of(range).map_err(unanswerable)?,
                }))
            },
            |error| contract::ReportActivityResult::Unavailable(contract::UnavailableActivity { error, ok: Is }),
        )
        .await
    }
}

fn query_of(request: contract::ReportActivitySelection) -> ActivityQuery {
    let contract::ReportActivitySelection {
        fields,
        harness,
        local_time_cell,
        machine,
        origin,
        query,
        range,
        revision,
    } = request;
    let filters = SessionFilters {
        fields: fields.unwrap_or_default(),
        harness,
        local_time_cell,
        machine,
        origin: Some(origin),
        query: query.unwrap_or_default(),
    };
    let always = SessionRange { from: None, to: None };
    let period = match range {
        contract::ReportActivityPeriod::Today => ActivityPeriod::Today,
        contract::ReportActivityPeriod::LastDays(days) => ActivityPeriod::LastDays(days.count()),
        contract::ReportActivityPeriod::All | contract::ReportActivityPeriod::Custom => {
            ActivityPeriod::Between([None, None])
        }
        contract::ReportActivityPeriod::Between(days) => {
            ActivityPeriod::Between(days.map(|day| day.map(|day| day.number())))
        }
    };
    ActivityQuery::new(
        revision.map(|revision| revision.as_str().to_owned()),
        filter_of(filters, always),
        period,
    )
}

/// The error names the member that has no valid value.
fn range_of(range: ActivityRange) -> Result<contract::ReportActivityRange, &'static str> {
    let ActivityRange {
        revision,
        generated_at,
        days: [from, to],
        cells,
        hour_boundaries,
        latest,
    } = range;
    if !hour_boundaries.iter().flatten().is_sorted() {
        return Err("hourBoundaries");
    }
    let count = |value: u64, member| Count::new(value).ok_or(member);
    let cell = |cell: ActivityCell| {
        Ok::<_, &'static str>(contract::ReportActivityCell {
            day: count(cell.day, "cells.day")?,
            hour: cell.hour,
            sessions: count(cell.sessions.into(), "cells.sessions")?,
        })
    };
    Ok(contract::ReportActivityRange {
        cells: cells.into_iter().map(cell).collect::<Result<_, _>>()?,
        from: Day::parse(&from).ok_or("from")?,
        generated_at: Instant::parse(&generated_at.to_string()).ok_or("generatedAt")?,
        hour_boundaries,
        latest: match latest {
            Some(ActivityLatest { day, hour, minutes_ago }) => Some(contract::ReportActivityLatest {
                day: count(day, "latest.day")?,
                hour,
                minutes_ago: count(minutes_ago, "latest.minutesAgo")?,
            }),
            None => None,
        },
        revision: Revision::parse(&revision).ok_or("revision")?,
        to: Day::parse(&to).ok_or("to")?,
    })
}
