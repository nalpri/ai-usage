//! The time this machine slept. The timers of the engine stand still meanwhile, so a cadence that began before would end
//! that much too late.

use std::time::Duration;

/// How long the machine slept since it started. It only ever grows.
///
/// Two clocks of the host tell it: one counts the sleep and the other does not. They are read one after the other, so
/// the difference of two answers is off by as long as this process was kept waiting between the two reads.
#[cfg(target_os = "linux")]
pub(crate) fn slept() -> Duration {
    use rustix::time::{ClockId, clock_gettime};

    let awake = clock_gettime(ClockId::Monotonic);
    let since_start = clock_gettime(ClockId::Boottime);
    let [awake, since_start] = [awake, since_start].map(|time| Duration::try_from(time).unwrap_or_default());
    since_start.saturating_sub(awake)
}

/// Elsewhere the sleep is not told, and a cadence goes on where it stood.
#[cfg(not(target_os = "linux"))]
pub(crate) fn slept() -> Duration {
    Duration::ZERO
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn a_machine_that_stays_awake_does_not_sleep_longer() {
        let before = slept();
        std::thread::sleep(Duration::from_millis(20));
        assert!(slept().abs_diff(before) < Duration::from_millis(15));
    }
}
