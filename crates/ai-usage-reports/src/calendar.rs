//! The days, weeks and months of a report, on the clocks of the machine.
//!
//! A day begins at midnight, or at the first moment after it where the clocks skip midnight. It is what `new Date(year,
//! month, day)` gives, which the page counts with too.

use ai_usage_domain::instant::Instant;
use ai_usage_store::StoreFailure;
use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;
use jiff::{SignedDuration, Span, Timestamp, ToSpan as _};

use crate::overview::Granularity;

pub(crate) struct Calendar(TimeZone);

pub(crate) const DAY_MS: i64 = 86_400_000;

/// The beginning of a day.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Day {
    start: i64,
    date: Date,
}

impl Calendar {
    pub(crate) const fn new(zone: TimeZone) -> Self {
        Self(zone)
    }

    fn at(&self, ms: i64) -> Result<DateTime, StoreFailure> {
        let timestamp = Timestamp::from_millisecond(ms).map_err(|_| no_day())?;
        Ok(self.0.to_datetime(timestamp))
    }

    /// The day that a moment is in.
    pub(crate) fn day_of(&self, ms: i64) -> Result<Day, StoreFailure> {
        self.start_of(self.at(ms)?.date())
    }

    /// The day that is written `YYYY-MM-DD`, as a moment.
    pub(crate) fn moment_of(&self, day: &str) -> Result<i64, StoreFailure> {
        let date: Date = day.parse().map_err(|_| no_day())?;
        self.midnight(date)
    }

    pub(crate) fn shifted(&self, day: Day, days: i64) -> Result<Day, StoreFailure> {
        self.start_of(day.date.checked_add(days.days()).map_err(|_| no_day())?)
    }

    /// `None` after `last`. Where that is nothing is looked for: the calendar can end there.
    pub(crate) fn shifted_until(&self, day: Day, days: i64, last: Day) -> Result<Option<Day>, StoreFailure> {
        match day.date.checked_add(days.days()) {
            Ok(date) if date <= last.date => self.start_of(date).map(Some),
            Ok(_) | Err(_) => Ok(None),
        }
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
    pub(crate) fn monday_of(&self, day: Day) -> Result<Day, StoreFailure> {
        self.shifted(day, -i64::from(day.date.weekday().to_monday_zero_offset()))
    }

    /// The first day of the part of a timeline that a moment is in.
    pub(crate) fn bucket_of(&self, ms: i64, granularity: Granularity) -> Result<Day, StoreFailure> {
        let day = self.day_of(ms)?;
        match granularity {
            Granularity::Day => Ok(day),
            Granularity::Week => self.monday_of(day),
            Granularity::Month => self.start_of(day.date.first_of_month()),
        }
    }

    pub(crate) fn next_bucket(&self, bucket: Day, granularity: Granularity) -> Result<Day, StoreFailure> {
        match granularity {
            Granularity::Day => self.shifted(bucket, 1),
            Granularity::Week => self.shifted(bucket, 7),
            Granularity::Month => {
                let next = bucket.date.last_of_month().tomorrow().map_err(|_| no_day())?;
                self.start_of(next)
            }
        }
    }

    /// The day of a moment that is the first of its day, counted from the beginning of 1970.
    pub(crate) fn number_beginning_at(&self, ms: i64) -> Option<i64> {
        let on_the_clock = self.on_the_clock(ms);
        (on_the_clock.rem_euclid(DAY_MS) == 0).then(|| on_the_clock.div_euclid(DAY_MS))
    }

    /// The day of a moment that is the last millisecond of its day, counted from the beginning of 1970.
    pub(crate) fn number_ending_at(&self, ms: i64) -> Option<i64> {
        let next = self.on_the_clock(ms) + 1;
        (next.rem_euclid(DAY_MS) == 0).then(|| next.div_euclid(DAY_MS) - 1)
    }

    /// What the clocks show, in milliseconds since they showed the beginning of 1970.
    fn on_the_clock(&self, ms: i64) -> i64 {
        ms + self.offset_ms(ms)
    }

    /// A page can ask for a period that ends after the last moment that `jiff` knows, which is a day before the year 10000.
    /// The offset is the one of that moment then.
    fn offset_ms(&self, ms: i64) -> i64 {
        let known = ms.clamp(Timestamp::MIN.as_millisecond(), Timestamp::MAX.as_millisecond());
        let offset = Timestamp::from_millisecond(known).map_or(0, |at| self.0.to_offset(at).seconds());
        i64::from(offset) * 1000
    }

    /// How many days the date of a moment is after the first one of 1970.
    pub(crate) fn day_number_of(&self, ms: i64) -> i64 {
        self.on_the_clock(ms).div_euclid(DAY_MS)
    }

    /// When the clocks show this, in milliseconds since they showed the beginning of 1970. It is the first time where they
    /// show it twice, and as much later where they skip it.
    pub(crate) fn moment_at(&self, on_the_clock: i64) -> i64 {
        let shown = DateTime::constant(1970, 1, 1, 0, 0, 0, 0).checked_add(SignedDuration::from_millis(on_the_clock));
        let moment = shown.and_then(|shown| self.0.to_ambiguous_timestamp(shown).compatible());
        moment.map_or_else(
            |_| on_the_clock - self.offset_ms(on_the_clock),
            Timestamp::as_millisecond,
        )
    }

    pub(crate) fn date_of(&self, ms: i64) -> Result<Date, StoreFailure> {
        Ok(self.at(ms)?.date())
    }
}

impl Day {
    pub(crate) const fn date(self) -> Date {
        self.date
    }

    /// Milliseconds since 1970.
    pub(crate) const fn start(self) -> i64 {
        self.start
    }

    pub(crate) fn instant(self) -> Result<Instant, StoreFailure> {
        Instant::from_ms(self.start).ok_or_else(no_day)
    }
}

/// The text of a date, which a page takes for the name of the day.
pub(crate) fn key_of(date: Date) -> String {
    format!("{}-{:02}-{:02}", date.year(), date.month(), date.day())
}

/// The date of a day that is counted from the beginning of 1970. A page can ask for one that no calendar has.
pub(crate) fn date_numbered(number: i64) -> Result<Date, StoreFailure> {
    let since = Span::new().try_days(number).map_err(|_| no_day())?;
    Date::constant(1970, 1, 1).checked_add(since).map_err(|_| no_day())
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
    fn a_period_can_begin_and_end_with_the_years_that_a_date_is_written_for() {
        let last = ms("9999-12-31T23:59:59.999Z");
        let ending = |zone: &str| {
            calendar(zone)
                .number_ending_at(last)
                .map(|day| key_of(date_numbered(day).unwrap()))
        };
        assert_eq!(ending("UTC").as_deref(), Some("9999-12-31"));
        assert_eq!(ending("America/New_York"), None);
        assert_eq!(ending("Europe/Paris"), None);
        let first = ms("0001-01-01T00:00:00.000Z");
        let beginning = |zone: &str| {
            calendar(zone)
                .number_beginning_at(first)
                .map(|day| key_of(date_numbered(day).unwrap()))
        };
        assert_eq!(beginning("UTC").as_deref(), Some("1-01-01"));
        assert_eq!(beginning("America/New_York"), None);
        // The day after the last one that has a name.
        let midnight_in_paris = ms("9999-12-31T23:00:00.000Z");
        let after = calendar("Europe/Paris").number_beginning_at(midnight_in_paris).unwrap();
        date_numbered(after).unwrap_err();
        // JavaScript has moments of the year 275760, and their days have no name either.
        let last = calendar("UTC").number_beginning_at(8_640_000_000_000_000).unwrap();
        date_numbered(last).unwrap_err();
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
