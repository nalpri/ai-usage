//! The time zone of a report, which its days and hours are counted in.

use jiff::Timestamp;
use jiff::tz::{Offset, TimeZone, TimeZoneDatabase};

use crate::instant::Instant;
use crate::text::trimmed;

/// The names that the TypeScript application has another one for when a host is set to them, with that one. Made by
/// `tests/golden/make-renamed-zones.js`.
const RENAMED: &str = include_str!("time_zone/renamed.txt");

#[derive(Clone, Debug)]
pub struct ReportTimeZone {
    name: String,
    zone: TimeZone,
}

#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
pub enum UnknownTimeZone {
    #[error("Report time zone must be a non-empty canonical IANA time zone")]
    NotCanonical,
    #[error("Report time zone is invalid: {0}")]
    Unknown(String),
}

/// An hour of the week on the clocks of a zone.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WeekdayAndHour {
    /// Monday is 0.
    pub weekday: u8,
    pub hour: u8,
}

impl ReportTimeZone {
    /// Reads the name of a zone, or an offset such as `+02:00`.
    pub fn parse(name: &str) -> Result<Self, UnknownTimeZone> {
        if name.is_empty() || trimmed(name) != name {
            return Err(UnknownTimeZone::NotCanonical);
        }
        let unknown = || UnknownTimeZone::Unknown(name.to_owned());
        if let Some((name, offset)) = offset_of(name) {
            return Ok(Self {
                name,
                zone: TimeZone::fixed(offset),
            });
        }
        // The zones come with the application: those of a machine may lack the older names. `Factory` stands for a machine
        // without a zone.
        if name.eq_ignore_ascii_case("factory") {
            return Err(unknown());
        }
        let zone = TimeZoneDatabase::bundled().get(name).map_err(|_| unknown())?;
        let name = zone.iana_name().ok_or_else(unknown)?.to_owned();
        Ok(Self { name, zone })
    }

    /// The zone that a host is set to, or UTC when that one has no name. Where the names of a zone changed, a report has the
    /// present one.
    pub fn of_host(host: &TimeZone) -> Self {
        let name = host.iana_name().unwrap_or("UTC");
        let mut renamed = RENAMED.lines().filter_map(|line| line.split_once(' '));
        let present = renamed.find(|(old, _)| *old == name);
        Self::parse(present.map_or(name, |(_, present)| present)).unwrap_or_else(|_| Self {
            name: "UTC".to_owned(),
            zone: TimeZone::UTC,
        })
    }

    /// The name as the time zone database writes it.
    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn weekday_and_hour(&self, at: Instant) -> WeekdayAndHour {
        const HOUR_MS: i64 = 3_600_000;
        const DAY_MS: i64 = 24 * HOUR_MS;
        let local = at.ms() + i64::from(self.offset_at(at).seconds()) * 1000;
        // 1970 began on a Thursday.
        let weekday = (local.div_euclid(DAY_MS) + 3).rem_euclid(7);
        let hour = local.rem_euclid(DAY_MS) / HOUR_MS;
        WeekdayAndHour {
            weekday: u8::try_from(weekday).unwrap_or_default(),
            hour: u8::try_from(hour).unwrap_or_default(),
        }
    }

    /// The years of the calendar, their weekdays too, repeat after 400 of them. This is for the ones that `jiff` does not
    /// reach.
    fn offset_at(&self, at: Instant) -> Offset {
        const PERIOD_MS: i64 = 146_097 * 86_400_000;
        let within = |ms| Timestamp::from_millisecond(ms).ok();
        let ms = at.ms();
        let reached = within(ms).or_else(|| {
            // Two periods after 1970, or two before it.
            let base = if ms > 0 { 2 * PERIOD_MS } else { -3 * PERIOD_MS };
            within(base + ms.rem_euclid(PERIOD_MS))
        });
        reached.map_or(Offset::UTC, |timestamp| self.zone.to_offset(timestamp))
    }
}

/// `+HH`, `+HHMM` or `+HH:MM`, with the name that JavaScript gives it.
fn offset_of(name: &str) -> Option<(String, Offset)> {
    let sign = name.chars().next().filter(|sign| matches!(sign, '+' | '-'))?;
    let digits = name.get(1..)?;
    let (hours, minutes) = match digits.len() {
        2 => (digits, "00"),
        4 => digits.split_at_checked(2)?,
        5 => digits.split_once(':').filter(|(hours, _)| hours.len() == 2)?,
        _ => return None,
    };
    let number = |digits: &str| {
        let is_number = digits.bytes().all(|byte| byte.is_ascii_digit());
        is_number.then(|| digits.parse::<i32>().ok()).flatten()
    };
    let (hour, minute) = (
        number(hours).filter(|hour| *hour < 24)?,
        number(minutes).filter(|minute| *minute < 60)?,
    );
    let seconds = (hour * 60 + minute) * 60;
    let offset = Offset::from_seconds(if sign == '-' { -seconds } else { seconds }).ok()?;
    let sign = if seconds == 0 { '+' } else { sign };
    Some((format!("{sign}{hours}:{minutes}"), offset))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "a test fails on what it did not expect")]

    use super::*;

    #[test]
    fn a_host_has_the_present_name_of_its_zone() {
        let bundled = TimeZoneDatabase::bundled();
        let of_host = |name: &str| ReportTimeZone::of_host(&bundled.get(name).unwrap());
        assert_eq!(of_host("Europe/Paris").name(), "Europe/Paris");
        assert_eq!(of_host("Asia/Calcutta").name(), "Asia/Kolkata");
        assert_eq!(of_host("Etc/GMT").name(), "UTC");
        assert_eq!(of_host("Etc/GMT+5").name(), "Etc/GMT+5");
        assert_eq!(ReportTimeZone::of_host(&TimeZone::unknown()).name(), "UTC");
        assert_eq!(
            ReportTimeZone::of_host(&TimeZone::fixed(Offset::constant(3))).name(),
            "UTC"
        );
        for line in RENAMED.lines() {
            let (old, present) = line.split_once(' ').unwrap();
            assert_eq!(ReportTimeZone::parse(present).unwrap().name(), present, "{old}");
        }
    }
}
