//! The days, weeks and months of an overview, on the clocks of the machine.
//!
//! A day begins at midnight, or at the first moment after it where the clocks skip midnight. It is what `new Date(year,
//! month, day)` gives, which the page counts with too.

use ai_usage_domain::instant::Instant;
use ai_usage_store::StoreFailure;
use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan as _};

use super::Granularity;

pub(super) struct Calendar(TimeZone);

/// The beginning of a day.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Day {
    start: i64,
    date: Date,
}

impl Calendar {
    pub(super) const fn new(zone: TimeZone) -> Self {
        Self(zone)
    }

    fn at(&self, ms: i64) -> Result<DateTime, StoreFailure> {
        let timestamp = Timestamp::from_millisecond(ms).map_err(|_| no_day())?;
        Ok(self.0.to_datetime(timestamp))
    }

    /// The day that a moment is in.
    pub(super) fn day_of(&self, ms: i64) -> Result<Day, StoreFailure> {
        self.start_of(self.at(ms)?.date())
    }

    /// The day that is written `YYYY-MM-DD`, as a moment.
    pub(super) fn moment_of(&self, day: &str) -> Result<i64, StoreFailure> {
        let date: Date = day.parse().map_err(|_| no_day())?;
        self.midnight(date)
    }

    pub(super) fn shifted(&self, day: Day, days: i64) -> Result<Day, StoreFailure> {
        self.start_of(day.date.checked_add(days.days()).map_err(|_| no_day())?)
    }

    fn start_of(&self, date: Date) -> Result<Day, StoreFailure> {
        // A JavaScript date takes the first hundred years for those of the last century.
        let date = if (0..100).contains(&date.year()) {
            Date::new(date.year() + 1900, date.month(), date.day()).map_err(|_| no_day())?
        } else {
            date
        };
        let start = self.midnight(date)?;
        // Where the clocks skip a whole day, it is the next one that begins.
        let date = self.at(start)?.date();
        Ok(Day { start, date })
    }

    fn midnight(&self, date: Date) -> Result<i64, StoreFailure> {
        let midnight = self.0.to_ambiguous_timestamp(date.to_datetime(Time::midnight()));
        Ok(midnight.compatible().map_err(|_| no_day())?.as_millisecond())
    }

    /// The first day of the week.
    pub(super) fn monday_of(&self, day: Day) -> Result<Day, StoreFailure> {
        self.shifted(day, -i64::from(day.date.weekday().to_monday_zero_offset()))
    }

    /// The first day of the part of a timeline that a moment is in.
    pub(super) fn bucket_of(&self, ms: i64, granularity: Granularity) -> Result<Day, StoreFailure> {
        let day = self.day_of(ms)?;
        match granularity {
            Granularity::Day => Ok(day),
            Granularity::Week => self.monday_of(day),
            Granularity::Month => self.start_of(day.date.first_of_month()),
        }
    }

    pub(super) fn next_bucket(&self, bucket: Day, granularity: Granularity) -> Result<Day, StoreFailure> {
        match granularity {
            Granularity::Day => self.shifted(bucket, 1),
            Granularity::Week => self.shifted(bucket, 7),
            Granularity::Month => {
                let next = bucket.date.last_of_month().tomorrow().map_err(|_| no_day())?;
                self.start_of(next)
            }
        }
    }

    /// The date of a moment that is the first of its day.
    pub(super) fn date_beginning_at(&self, ms: i64) -> Result<Option<Date>, StoreFailure> {
        let at = self.at(ms)?;
        Ok((at.time() == Time::midnight()).then(|| at.date()))
    }

    /// The date of a moment that is the last millisecond of its day.
    pub(super) fn date_ending_at(&self, ms: i64) -> Result<Option<Date>, StoreFailure> {
        let at = self.at(ms)?;
        Ok((at.time() == Time::constant(23, 59, 59, 999_000_000)).then(|| at.date()))
    }

    pub(super) fn date_of(&self, ms: i64) -> Result<Date, StoreFailure> {
        Ok(self.at(ms)?.date())
    }
}

impl Day {
    pub(super) const fn date(self) -> Date {
        self.date
    }

    /// Milliseconds since 1970.
    pub(super) const fn start(self) -> i64 {
        self.start
    }

    pub(super) fn instant(self) -> Result<Instant, StoreFailure> {
        Instant::from_ms(self.start).ok_or_else(no_day)
    }
}

/// The text of a date, which a page takes for the name of the day.
pub(super) fn key_of(date: Date) -> String {
    format!("{}-{:02}-{:02}", date.year(), date.month(), date.day())
}

fn no_day() -> StoreFailure {
    StoreFailure::corrupt("Report revision contains a Session on no day of the calendar")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn calendar(zone: &str) -> Calendar {
        Calendar::new(TimeZone::get(zone).unwrap())
    }

    fn ms(text: &str) -> i64 {
        Instant::parse(text).unwrap().ms()
    }

    #[test]
    fn a_day_begins_where_a_javascript_date_begins_it() {
        let start = |zone: &str, at: &str| calendar(zone).day_of(ms(at)).unwrap().instant().unwrap().to_string();
        assert_eq!(
            start("America/New_York", "2026-07-15T03:59:59.999Z"),
            "2026-07-14T04:00:00.000Z"
        );
        // The clocks go from 23:59 to 01:00, and the day has 23 hours.
        assert_eq!(
            start("America/Santiago", "2025-09-07T12:00:00.000Z"),
            "2025-09-07T04:00:00.000Z"
        );
        // They go from 23:59 back to 23:00, and the day before has 25 hours.
        assert_eq!(
            start("America/Santiago", "2026-04-05T12:00:00.000Z"),
            "2026-04-05T04:00:00.000Z"
        );
        assert_eq!(start("UTC", "0001-01-01T00:00:00.000Z"), "1901-01-01T00:00:00.000Z");
    }

    #[test]
    fn a_day_that_the_clocks_skip_is_the_next_one() {
        let apia = calendar("Pacific/Apia");
        let before = apia.day_of(ms("2011-12-30T00:00:00.000Z")).unwrap();
        assert_eq!(key_of(before.date()), "2011-12-29");
        assert_eq!(key_of(apia.shifted(before, 1).unwrap().date()), "2011-12-31");
    }

    #[test]
    fn the_parts_of_a_timeline_follow_each_other() {
        let calendar = calendar("Europe/Paris");
        let at = ms("2026-01-31T12:00:00.000Z");
        let two = |granularity| {
            let first = calendar.bucket_of(at, granularity).unwrap();
            let next = calendar.next_bucket(first, granularity).unwrap();
            [key_of(first.date()), key_of(next.date())]
        };
        assert_eq!(two(Granularity::Day), ["2026-01-31", "2026-02-01"]);
        assert_eq!(two(Granularity::Week), ["2026-01-26", "2026-02-02"]);
        assert_eq!(two(Granularity::Month), ["2026-01-01", "2026-02-01"]);
    }
}
