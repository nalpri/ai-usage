//! How many Sessions were active in each hour of a period, on the clocks of the machine. The Rust counterpart of
//! `packages/report-core/src/report-activity-range.ts`.
//!
//! Days are numbers here, counted from the first one of 1970.

use ai_usage_domain::instant::Instant;
use ai_usage_store::report_activity::{ActiveHour, active_hours};
use ai_usage_store::served::ServedRevision;
use ai_usage_store::session_filter::SessionFilter;
use ai_usage_store::{StoreError, StoreFailure, StoreSnapshot};
use jiff::tz::TimeZone;

use crate::calendar::{Calendar, DAY_MS};
use crate::scope::normalized;

/// Five years. A longer period keeps its last days.
const MAX_DAYS: i64 = 1830;
const HOURS_PER_DAY: i64 = 24;
/// The Sessions are read from as many days before the period and after it, so that no day of it is cut short.
const MARGIN_DAYS: i64 = 3;

/// The days that are asked for. Those that depend on today are counted from when the report was made.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ActivityPeriod {
    Today,
    /// From the day of the moment that is so many days earlier.
    LastDays(u16),
    /// Both days included. A side without one ends with the Sessions.
    Between([Option<i64>; 2]),
}

#[derive(Clone, Debug, PartialEq)]
pub struct ActivityQuery {
    /// The current one when there is none.
    revision: Option<String>,
    /// It has no period.
    filter: SessionFilter,
    period: ActivityPeriod,
}

impl ActivityQuery {
    pub fn new(revision: Option<String>, filter: SessionFilter, period: ActivityPeriod) -> Self {
        Self {
            revision,
            filter: normalized(filter),
            period,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ActivityRange {
    pub revision: String,
    pub generated_at: Instant,
    /// The first and the last day, as `YYYY-MM-DD`.
    pub days: [String; 2],
    /// Only the hours with Sessions, in their order.
    pub cells: Vec<ActivityCell>,
    /// When each hour of the day begins, and the next day, in milliseconds since 1970. Only when there is one day.
    pub hour_boundaries: Option<Vec<i64>>,
    pub latest: Option<ActivityLatest>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ActivityCell {
    /// From the first day, which is 0.
    pub day: u64,
    pub hour: u8,
    pub sessions: u32,
}

/// The Session that was active last.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ActivityLatest {
    pub day: u64,
    pub hour: u8,
    /// How long before the report was made, never less than nothing.
    pub minutes_ago: u64,
}

/// `zone` is the one of the machine, and `now` is in milliseconds since 1970.
pub fn activity_range(
    snapshot: &StoreSnapshot,
    query: &ActivityQuery,
    zone: &TimeZone,
    now: i64,
) -> Result<ActivityRange, StoreError> {
    ServedRevision::read(snapshot, query.revision.as_deref(), now, |revision| {
        let manifest = revision.manifest();
        let generated_at = Instant::parse(&manifest.generated_at)
            .ok_or_else(|| StoreFailure::corrupt("The report was made at no usable moment"))?;
        let calendar = Calendar::new(zone.clone());
        let period = Period::of(query.period, generated_at, &calendar);
        let bound = |day: Option<i64>, margin| Instant::from_ms(calendar.moment_at((day? + margin) * DAY_MS));
        let filter = SessionFilter {
            from: bound(period.from, -MARGIN_DAYS),
            to: bound(period.to, MARGIN_DAYS),
            ..query.filter.clone()
        };
        revision.tell_time_in(zone)?;
        let hours = period.keep(active_hours(revision, &filter)?)?;
        lay_out(&hours, &period, generated_at, &calendar, &manifest.revision)
    })
}

struct Period {
    from: Option<i64>,
    to: Option<i64>,
    /// When the report was made.
    today: i64,
}

/// An hour with Sessions, whose day is one of the period.
struct Hour {
    day: i64,
    hour: u8,
    sessions: u32,
    latest: Option<f64>,
}

impl Period {
    fn of(period: ActivityPeriod, generated_at: Instant, calendar: &Calendar) -> Self {
        let today = calendar.day_number_of(generated_at.ms());
        let [from, to] = match period {
            ActivityPeriod::Today => [Some(today), Some(today)],
            ActivityPeriod::LastDays(days) => {
                let first = generated_at.ms() - i64::from(days) * DAY_MS;
                [Some(calendar.day_number_of(first)), None]
            }
            ActivityPeriod::Between(days) => days,
        };
        Self { from, to, today }
    }

    fn keep(&self, hours: Vec<ActiveHour>) -> Result<Vec<Hour>, StoreFailure> {
        let mut kept = Vec::with_capacity(hours.len());
        for ActiveHour { at, sessions, latest } in hours {
            let Some((day, hour)) = at else {
                if self.from.is_some() || self.to.is_some() {
                    continue;
                }
                return Err(no_day());
            };
            let day = day_number(&day)?;
            if self.from.is_none_or(|from| day >= from) && self.to.is_none_or(|to| day <= to) {
                kept.push(Hour {
                    day,
                    hour,
                    sessions,
                    latest,
                });
            }
        }
        Ok(kept)
    }

    /// The first and the last day of the answer. A side without a bound ends with the Sessions, the last one no earlier
    /// than today.
    fn window(&self, hours: &[Hour]) -> [i64; 2] {
        let last = hours.last().map_or(self.today, |last| last.day.max(self.today));
        let to = self.to.unwrap_or(last);
        let from = self.from.or(hours.first().map(|first| first.day)).unwrap_or(to);
        [from.min(to).max(to - (MAX_DAYS - 1)), to]
    }
}

fn lay_out(
    hours: &[Hour],
    period: &Period,
    generated_at: Instant,
    calendar: &Calendar,
    revision: &str,
) -> Result<ActivityRange, StoreFailure> {
    let [from, to] = period.window(hours);
    let shown = || {
        hours.iter().filter_map(|hour| {
            let day = u64::try_from(hour.day - from).ok()?;
            (hour.day <= to).then_some((day, hour))
        })
    };
    let mut latest = None;
    for (day, hour) in shown() {
        let time = hour
            .latest
            .ok_or_else(|| StoreFailure::corrupt("Report revision contains a Session whose time is no number"))?;
        if latest.is_none_or(|(_, _, latest)| time > latest) {
            latest = Some((day, hour.hour, time));
        }
    }
    Ok(ActivityRange {
        revision: revision.to_owned(),
        generated_at,
        days: [day_text(from)?, day_text(to)?],
        cells: shown()
            .map(|(day, hour)| ActivityCell {
                day,
                hour: hour.hour,
                sessions: hour.sessions,
            })
            .collect(),
        hour_boundaries: (from == to).then(|| hour_boundaries(from, calendar)),
        latest: latest.map(|(day, hour, time)| ActivityLatest {
            day,
            hour,
            minutes_ago: minutes_between(time, generated_at),
        }),
    })
}

/// An hour that the clocks skip has the same beginning as the next one. One that comes twice lasts two hours. When the
/// clocks skip more than one hour, the beginnings go back, as those of the TypeScript application do. Neither answers
/// with such a day.
fn hour_boundaries(day: i64, calendar: &Calendar) -> Vec<i64> {
    // The clocks can skip the whole day.
    let day = calendar.day_number_of(calendar.moment_at(day * DAY_MS));
    (0..=HOURS_PER_DAY)
        .map(|hour| calendar.moment_at(day * DAY_MS + hour * (DAY_MS / HOURS_PER_DAY)))
        .collect()
}

#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "dates and what is between them are exact doubles"
)]
fn minutes_between(earlier: f64, later: Instant) -> u64 {
    let minutes = (later.ms() as f64 - earlier) / 60_000.0;
    (minutes + 0.5).floor().max(0.0) as u64
}

fn day_number(day: &str) -> Result<i64, StoreFailure> {
    let midnight = Instant::parse(&format!("{day}T00:00:00.000Z")).ok_or_else(no_day)?;
    Ok(midnight.ms().div_euclid(DAY_MS))
}

fn day_text(day: i64) -> Result<String, StoreFailure> {
    let midnight = Instant::from_ms(day * DAY_MS).ok_or_else(no_day)?.to_string();
    match midnight.split_once('T') {
        Some((day, _)) if day.len() == "YYYY-MM-DD".len() => Ok(day.to_owned()),
        _ => Err(no_day()),
    }
}

fn no_day() -> StoreFailure {
    StoreFailure::corrupt("Report revision contains a Session on no day of the calendar")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hour(day: i64) -> Hour {
        Hour {
            day,
            hour: 0,
            sessions: 1,
            latest: Some(0.0),
        }
    }

    fn window(from: Option<i64>, to: Option<i64>, days: &[i64]) -> [i64; 2] {
        let hours: Vec<Hour> = days.iter().copied().map(hour).collect();
        Period { from, to, today: 5000 }.window(&hours)
    }

    #[test]
    fn a_side_without_a_bound_ends_with_the_sessions() {
        assert_eq!(window(None, None, &[]), [5000, 5000]);
        assert_eq!(window(None, None, &[4990, 4995]), [4990, 5000]);
        assert_eq!(window(None, None, &[4990, 5002]), [4990, 5002]);
        assert_eq!(window(Some(4980), None, &[4990]), [4980, 5000]);
        assert_eq!(window(None, Some(4995), &[4990]), [4990, 4995]);
        // It begins after today, or after its end.
        assert_eq!(window(Some(5010), None, &[]), [5000, 5000]);
        assert_eq!(window(Some(5010), Some(5005), &[]), [5005, 5005]);
        assert_eq!(window(None, None, &[1, 4999]), [5000 - 1829, 5000]);
    }

    #[test]
    fn the_hours_of_a_day_begin_where_a_javascript_date_begins_them() {
        const HOUR_MS: i64 = 3_600_000;
        let lengths = |zone: &str, day: &str| {
            let calendar = Calendar::new(TimeZone::get(zone).unwrap());
            let boundaries = hour_boundaries(day_number(day).unwrap(), &calendar);
            let lengths: Vec<i64> = boundaries
                .windows(2)
                .map(|pair| (pair[1] - pair[0]) / HOUR_MS)
                .collect();
            (boundaries[0], lengths)
        };
        let (start, spring) = lengths("America/New_York", "2026-03-08");
        assert_eq!(start, Instant::parse("2026-03-08T05:00:00.000Z").unwrap().ms());
        assert_eq!(spring[..4], [1, 1, 0, 1]);
        assert_eq!(spring.iter().sum::<i64>(), 23);
        let (_, autumn) = lengths("America/New_York", "2026-11-01");
        assert_eq!(autumn[..4], [1, 2, 1, 1]);
        // The clocks skip the whole day.
        let (start, skipped) = lengths("Pacific/Apia", "2011-12-30");
        assert_eq!(start, Instant::parse("2011-12-30T10:00:00.000Z").unwrap().ms());
        assert_eq!(skipped, [1; 24]);
        let (start, last) = lengths("Europe/Paris", "9999-12-31");
        assert_eq!(start, Instant::parse("9999-12-30T23:00:00.000Z").unwrap().ms());
        assert_eq!(last, [1; 24]);
    }

    #[test]
    fn minutes_are_rounded_and_never_negative() {
        let later = Instant::from_ms(600_000).unwrap();
        assert_eq!(minutes_between(0.0, later), 10);
        assert_eq!(minutes_between(570_000.0, later), 1);
        assert_eq!(minutes_between(570_001.0, later), 0);
        assert_eq!(minutes_between(900_000.0, later), 0);
    }
}
