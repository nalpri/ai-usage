//! The calendar of an overview: up to two years of days in weeks, as dark as they were busy.

use std::collections::HashMap;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::provenance::ApiPrice;
use ai_usage_store::StoreFailure;
use jiff::civil::Date;

use super::calendar::{Calendar, Day, key_of};
use super::days::DayTotal;
use super::{nothing, together};

const DAY_MS: i64 = 86_400_000;
const MAX_DAYS: i64 = 730;
const MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

#[derive(Clone, Debug, PartialEq)]
pub struct CalendarHeatmap {
    /// One for each week, empty when the month is the one of the week before.
    pub month_labels: Vec<String>,
    pub today: String,
    /// From Monday. `None` before the first day and after the last.
    pub weeks: Vec<[Option<CalendarDay>; 7]>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CalendarDay {
    pub start: Instant,
    pub price: ApiPrice,
    pub sessions: u64,
    /// From 0, which is a day without a Session, to 4.
    pub level: u8,
    pub unmeasured_sessions: Option<u64>,
}

struct DayCount {
    price: ApiPrice,
    sessions: u64,
    unmeasured_sessions: Option<u64>,
}

/// `None` when no Session has a date.
pub(super) fn heatmap(
    calendar: &Calendar,
    days: &[DayTotal],
    now: i64,
) -> Result<Option<CalendarHeatmap>, StoreFailure> {
    let times = || days.iter().map(|day| day.time);
    let (Some(first), Some(last)) = (times().min(), times().max()) else {
        return Ok(None);
    };
    let last = calendar.day_of(last)?;
    let mut first = calendar.day_of(first)?;
    if last.start() - first.start() > MAX_DAYS * DAY_MS {
        first = calendar.shifted(last, -MAX_DAYS)?;
    }
    let counts = by_date(calendar, days)?;
    let grid = Grid {
        calendar,
        thresholds: thresholds(&counts),
        counts,
        first,
        last,
    };

    let mut heatmap = CalendarHeatmap {
        month_labels: Vec::new(),
        today: key_of(calendar.day_of(now)?.date()),
        weeks: Vec::new(),
    };
    let mut months = MonthLabels::default();
    let mut next = Some(calendar.monday_of(first)?);
    while let Some(monday) = next {
        heatmap.weeks.push(grid.week_of(monday)?);
        heatmap.month_labels.push(months.next(monday.date()));
        next = calendar.shifted_until(monday, 7, last)?;
    }
    Ok(Some(heatmap))
}

fn by_date(calendar: &Calendar, days: &[DayTotal]) -> Result<HashMap<Date, DayCount>, StoreFailure> {
    let mut counts: HashMap<Date, DayCount> = HashMap::with_capacity(days.len());
    for day in days {
        let date = calendar.day_of(day.time)?.date();
        match counts.get_mut(&date) {
            Some(count) => {
                count.price = together([count.price, day.price])?;
                count.sessions += day.sessions;
                if let Some(unmeasured) = day.unmeasured_sessions {
                    *count.unmeasured_sessions.get_or_insert(0) += unmeasured;
                }
            }
            None => {
                counts.insert(
                    date,
                    DayCount {
                        price: day.price,
                        sessions: day.sessions,
                        unmeasured_sessions: day.unmeasured_sessions,
                    },
                );
            }
        }
    }
    Ok(counts)
}

/// How many Sessions a day has to have more of for each level above the first: those of the days at a quarter, a half and
/// three quarters of all.
fn thresholds(counts: &HashMap<Date, DayCount>) -> [u64; 3] {
    let mut sessions: Vec<u64> = counts.values().map(|count| count.sessions).collect();
    sessions.sort_unstable();
    [1, 2, 3].map(|quarter| sessions.get(sessions.len() * quarter / 4).copied().unwrap_or_default())
}

struct Grid<'a> {
    calendar: &'a Calendar,
    thresholds: [u64; 3],
    counts: HashMap<Date, DayCount>,
    first: Day,
    last: Day,
}

impl Grid<'_> {
    fn week_of(&self, monday: Day) -> Result<[Option<CalendarDay>; 7], StoreFailure> {
        let mut week = [None; 7];
        for (offset, cell) in (0..).zip(&mut week) {
            let Some(day) = self.calendar.shifted_until(monday, offset, self.last)? else {
                break;
            };
            if day.start() >= self.first.start() {
                *cell = Some(self.cell_of(day)?);
            }
        }
        Ok(week)
    }

    fn cell_of(&self, day: Day) -> Result<CalendarDay, StoreFailure> {
        let start = day.instant()?;
        let Some(count) = self.counts.get(&day.date()) else {
            return Ok(CalendarDay {
                start,
                price: nothing()?,
                sessions: 0,
                level: 0,
                unmeasured_sessions: None,
            });
        };
        let passed = self.thresholds.iter().filter(|threshold| count.sessions > **threshold);
        Ok(CalendarDay {
            start,
            price: count.price,
            sessions: count.sessions,
            level: passed.fold(1, |level, _| level + 1),
            unmeasured_sessions: count.unmeasured_sessions,
        })
    }
}

/// Names a month where it begins, with the year where that is another one: `Jun '25`, then `Jul`.
#[derive(Default)]
struct MonthLabels {
    month: Option<i8>,
    year: Option<i16>,
}

impl MonthLabels {
    fn next(&mut self, monday: Date) -> String {
        if self.month.replace(monday.month()) == Some(monday.month()) {
            return String::new();
        }
        let index = usize::from(monday.month().unsigned_abs()) - 1;
        let month = MONTHS.get(index).copied().unwrap_or_default();
        if self.year.replace(monday.year()) == Some(monday.year()) {
            return month.to_owned();
        }
        format!("{month} '{:02}", monday.year().rem_euclid(100))
    }
}

#[cfg(test)]
mod tests {
    use jiff::tz::TimeZone;

    use super::*;

    #[test]
    fn a_calendar_has_two_years_at_most() {
        let calendar = Calendar::new(TimeZone::get("America/New_York").unwrap());
        // Noon of a day of 2026, on which no clock changes.
        let last = 1_784_131_200_000;
        let day = |days: i64| DayTotal {
            time: last - days * DAY_MS,
            price: nothing().unwrap(),
            sessions: 1,
            unmeasured_sessions: None,
        };
        let shown = |first: i64| {
            let heatmap = heatmap(&calendar, &[day(first), day(0)], last).unwrap().unwrap();
            assert_eq!(heatmap.weeks.len(), heatmap.month_labels.len());
            let days: Vec<CalendarDay> = heatmap.weeks.into_iter().flatten().flatten().collect();
            (days.len(), days.iter().map(|day| day.sessions).sum::<u64>())
        };
        assert_eq!(shown(1), (2, 2));
        assert_eq!(shown(730), (731, 2));
        // The first one is before the calendar.
        assert_eq!(shown(731), (731, 1));
        assert_eq!(shown(5000), (731, 1));
    }
}
