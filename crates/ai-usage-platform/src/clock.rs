//! The wall clock. Every date the product observes comes from one [`Clock`], made when the process starts and passed to
//! what needs it. Durations and timers stay on [`std::time::Instant`] and the timers of the runtime.
//!
//! A date is a [`Timestamp`], which ends at 9999-12-30T22:00:00.999Z. JavaScript goes further, so a stated instant past
//! that is refused, and a stored one has to stay an integer number of milliseconds.

use jiff::Timestamp;

/// Reads the date to the millisecond, as the stored formats keep it.
#[derive(Clone, Copy, Debug)]
pub struct Clock(Source);

#[derive(Clone, Copy, Debug)]
enum Source {
    Host,
    Frozen(Timestamp),
    #[cfg(feature = "verification")]
    Advancing(stated::Advancing),
}

/// Why a process has no clock. It must stop: a date of the host would pass for the stated one.
///
/// A production build always has one, so this type has no value there.
#[derive(Debug, thiserror::Error)]
pub enum ClockError {
    #[cfg(feature = "verification")]
    #[error("{} must be frozen:<ms> or advancing:<ms>:<uptime ms>", stated::VARIABLE)]
    Unreadable,
    #[cfg(feature = "verification")]
    #[error("the time since the host started cannot be read")]
    Uptime,
}

impl Clock {
    /// The clock of this process: the one of the host, unless a verification build is told otherwise.
    pub fn from_environment() -> Result<Self, ClockError> {
        #[cfg(feature = "verification")]
        if let Some(source) = stated::from_environment()? {
            return Ok(Self(source));
        }
        Ok(Self(Source::Host))
    }

    /// A clock that always reads `at`, for the tests of what takes a clock.
    pub const fn frozen(at: Timestamp) -> Self {
        Self(Source::Frozen(at))
    }

    pub fn now(&self) -> Timestamp {
        match self.0 {
            Source::Host => host_now(),
            Source::Frozen(at) => at,
            #[cfg(feature = "verification")]
            Source::Advancing(advancing) => advancing.now(),
        }
    }
}

#[expect(clippy::disallowed_methods, reason = "this is the clock the other crates read")]
fn host_now() -> Timestamp {
    let now = Timestamp::now();
    Timestamp::from_millisecond(now.as_millisecond()).unwrap_or(now)
}

/// The clock the harness states, in the format of `tools/verification/sandbox/clock.ts`.
#[cfg(feature = "verification")]
mod stated {
    use std::time::Instant;

    use jiff::{SignedDuration, Timestamp};

    use super::{ClockError, Source};

    pub(super) const VARIABLE: &str = "AI_USAGE_VERIFICATION_CLOCK";
    const MAXIMUM_DIGITS: usize = 15;

    /// Starts at an instant stated for a moment of the host's uptime, which all the processes of a step share.
    #[derive(Clone, Copy, Debug)]
    pub(super) struct Advancing {
        at_start: Timestamp,
        started: Instant,
    }

    impl Advancing {
        pub(super) fn now(&self) -> Timestamp {
            let elapsed = i64::try_from(self.started.elapsed().as_millis()).unwrap_or(i64::MAX);
            self.at_start
                .checked_add(SignedDuration::from_millis(elapsed))
                .unwrap_or(Timestamp::MAX)
        }
    }

    pub(super) fn from_environment() -> Result<Option<Source>, ClockError> {
        let Some(value) = std::env::var_os(VARIABLE) else {
            return Ok(None);
        };
        let value = value.to_str().ok_or(ClockError::Unreadable)?;
        parse(value, host_uptime_ms).map(Some)
    }

    fn parse(value: &str, uptime_ms: impl FnOnce() -> Result<i64, ClockError>) -> Result<Source, ClockError> {
        let mut parts = value.split(':');
        let kind = parts.next();
        let stated_at = parts.next().and_then(milliseconds).ok_or(ClockError::Unreadable)?;
        let origin_uptime = parts.next();
        if parts.next().is_some() {
            return Err(ClockError::Unreadable);
        }
        match (kind, origin_uptime) {
            (Some("frozen"), None) => instant(stated_at).map(Source::Frozen),
            (Some("advancing"), Some(origin)) => {
                let origin = milliseconds(origin).ok_or(ClockError::Unreadable)?;
                Ok(Source::Advancing(Advancing {
                    at_start: instant(stated_at + uptime_ms()? - origin)?,
                    started: Instant::now(),
                }))
            }
            _ => Err(ClockError::Unreadable),
        }
    }

    fn milliseconds(digits: &str) -> Option<i64> {
        let is_plain = digits.len() <= MAXIMUM_DIGITS && digits.bytes().all(|byte| byte.is_ascii_digit());
        if is_plain { digits.parse().ok() } else { None }
    }

    fn instant(milliseconds: i64) -> Result<Timestamp, ClockError> {
        Timestamp::from_millisecond(milliseconds).map_err(|_| ClockError::Unreadable)
    }

    /// Milliseconds since the host started, to the hundredth of a second the kernel gives.
    fn host_uptime_ms() -> Result<i64, ClockError> {
        let text = std::fs::read_to_string("/proc/uptime").map_err(|_| ClockError::Uptime)?;
        uptime_ms(&text).ok_or(ClockError::Uptime)
    }

    fn uptime_ms(text: &str) -> Option<i64> {
        let (seconds, hundredths) = text.split_whitespace().next()?.split_once('.')?;
        if hundredths.len() != 2 {
            return None;
        }
        Some(milliseconds(seconds)? * 1000 + milliseconds(hundredths)? * 10)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const UPTIME: i64 = 90_000;

        fn read(value: &str) -> Option<Source> {
            parse(value, || Ok(UPTIME)).ok()
        }

        #[test]
        fn a_frozen_clock_is_the_stated_instant() {
            assert!(matches!(
                read("frozen:1766500000123"),
                Some(Source::Frozen(at)) if at.as_millisecond() == 1_766_500_000_123
            ));
        }

        #[test]
        fn an_advancing_clock_counts_from_the_uptime_it_was_stated_for() {
            let Some(Source::Advancing(clock)) = read("advancing:1766500000000:60000") else {
                panic!("the clock was refused");
            };
            assert_eq!(clock.at_start.as_millisecond(), 1_766_500_030_000);

            let first = clock.now();
            std::thread::sleep(std::time::Duration::from_millis(20));
            let waited = clock.now().as_millisecond() - first.as_millisecond();
            assert!((19..5_000).contains(&waited), "waited {waited} ms");
        }

        #[test]
        fn an_instant_that_no_timestamp_holds_is_refused() {
            assert!(read("frozen:253402207200999").is_some());
            assert!(read("frozen:253402207201000").is_none());
            assert!(read("advancing:253402207200999:60000").is_none());
        }

        #[test]
        fn anything_else_is_refused() {
            for value in [
                "",
                "frozen",
                "frozen:",
                "frozen:-1",
                "frozen:+1",
                "frozen: 1",
                "frozen:1.5",
                "frozen:1:2",
                "frozen:1234567890123456",
                "advancing:1",
                "advancing:1:",
                "advancing:1:2:3",
                "advancing::1",
                "Frozen:1",
                "1766500000123",
            ] {
                assert!(read(value).is_none(), "{value:?} was read");
            }
        }

        #[test]
        fn the_uptime_keeps_the_hundredths_of_the_kernel() {
            assert_eq!(uptime_ms("12345.67 45678.90\n"), Some(12_345_670));
            assert_eq!(uptime_ms("0.05 0.00\n"), Some(50));
            for text in ["", "12345", "12345.6 1.00", "a.bc 1.00"] {
                assert_eq!(uptime_ms(text), None, "{text:?}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frozen_clock_stays_where_it_was_put() {
        let at = Timestamp::from_millisecond(1_766_500_000_123).unwrap();
        assert_eq!(Clock::frozen(at).now(), at);
    }

    /// Clippy judges this one: an expectation that is not met is a warning, and `check:rust` denies warnings.
    #[test]
    fn every_other_way_to_read_the_wall_clock_is_refused() {
        #[expect(clippy::disallowed_methods, reason = "refused by clippy.toml")]
        let now = std::time::SystemTime::now();
        #[expect(clippy::disallowed_methods, reason = "refused by clippy.toml")]
        let age = std::time::UNIX_EPOCH.elapsed();
        #[expect(clippy::disallowed_methods, reason = "refused by clippy.toml")]
        let timestamp = Timestamp::now();
        #[expect(clippy::disallowed_methods, reason = "refused by clippy.toml")]
        let zoned = jiff::ZonedDateTime::now();

        assert!(now > std::time::UNIX_EPOCH && age.is_ok());
        assert!(zoned.timestamp() >= timestamp);
    }

    #[test]
    fn the_clock_of_the_host_has_whole_milliseconds() {
        let now = Clock(Source::Host).now();
        assert_eq!(now.subsec_nanosecond() % 1_000_000, 0);
        assert!(now.as_millisecond() > 1_766_000_000_000);
    }
}
