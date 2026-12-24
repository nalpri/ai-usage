//! The time zone that the host is set to.

use std::ffi::OsStr;

use jiff::tz::{TimeZone, TimeZoneDatabase};

/// The zone of the host. A host may name one that its own database lacks: some systems keep the older names, such as
/// `US/Pacific`, in a package of their own. The application brings them.
pub fn of_host() -> TimeZone {
    TimeZone::try_system().unwrap_or_else(|_| {
        let named = std::env::var_os("TZ");
        named.as_deref().and_then(bundled).unwrap_or_else(TimeZone::unknown)
    })
}

fn bundled(variable: &OsStr) -> Option<TimeZone> {
    let name = variable.to_str()?;
    TimeZoneDatabase::bundled()
        .get(name.strip_prefix(':').unwrap_or(name))
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_application_knows_the_older_names() {
        let named = |variable: &str| bundled(OsStr::new(variable))?.iana_name().map(str::to_owned);
        assert_eq!(named("US/Pacific").as_deref(), Some("US/Pacific"));
        assert_eq!(named(":Asia/Calcutta").as_deref(), Some("Asia/Calcutta"));
        assert_eq!(named("Nowhere/Else"), None);
        assert_eq!(named(""), None);
    }
}
