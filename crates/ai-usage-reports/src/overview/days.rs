//! The sums of each day, and what they say of the habits of the person.

use std::collections::HashSet;

use ai_usage_domain::provenance::ApiPrice;
use ai_usage_store::StoreFailure;

use super::{BusiestDay, OverviewItem, OverviewRecords};
use crate::calendar::{Calendar, Day};

/// The Sessions of one day.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct DayTotal {
    /// A moment of the day, in milliseconds since 1970.
    pub(super) time: i64,
    pub(super) price: ApiPrice,
    pub(super) sessions: u64,
    /// When it was asked for.
    pub(super) unmeasured_sessions: Option<u64>,
}

/// `None` when there is nothing to tell. `days` are those of the period, and `all_days` whatever the period.
pub(super) fn records(
    calendar: &Calendar,
    costliest: Option<OverviewItem>,
    longest: Option<OverviewItem>,
    days: &[DayTotal],
    all_days: &[DayTotal],
) -> Result<Option<OverviewRecords>, StoreFailure> {
    let busiest = days.iter().reduce(|best, day| {
        let (cost, best_cost) = (day.price.known_cost, best.price.known_cost);
        let is_busier = cost > best_cost || (cost >= best_cost && day.sessions > best.sessions);
        if is_busier { day } else { best }
    });
    let busiest = busiest
        .map(|day| {
            Ok::<_, StoreFailure>(BusiestDay {
                start: calendar.day_of(day.time)?.instant()?,
                cost: day.price.known_cost,
                sessions: day.sessions,
                unmeasured_sessions: day.unmeasured_sessions,
            })
        })
        .transpose()?;
    let all_days: Vec<_> = all_days
        .iter()
        .map(|day| calendar.day_of(day.time))
        .collect::<Result<_, _>>()?;
    let last_day = all_days.iter().copied().max_by_key(|day| day.start());
    let dates: HashSet<_> = all_days.iter().map(|day| day.date()).collect();
    let mut streak = 0;
    let mut next = last_day;
    while let Some(day) = next.filter(|day| dates.contains(&day.date())) {
        streak += 1;
        // Before a day that the clocks skip comes the same day again.
        next = Some(calendar.shifted(day, -1)?).filter(|before| before.start() < day.start());
    }
    if costliest.is_none() && longest.is_none() && busiest.is_none() && streak == 0 {
        return Ok(None);
    }
    Ok(Some(OverviewRecords {
        busiest,
        longest,
        costliest,
        streak,
        last_day: last_day.map(Day::instant).transpose()?,
    }))
}
