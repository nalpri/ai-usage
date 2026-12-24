//! The settings of the logs in the environment. This engine writes no such log yet. It refuses the values that the
//! TypeScript engine refuses, so that a machine that starts with one starts with the other.

use std::ffi::OsString;
use std::path::Path;

pub(crate) const DIRECTORY: &str = "AI_USAGE_LOG_DIR";

/// The reason why these settings cannot be used, in one closed word that names the variable and not its value.
pub(crate) fn refusal(variable: impl Fn(&str) -> Option<OsString>) -> Option<&'static str> {
    let is_unset_or = |name: &str, known: &[&str]| {
        variable(name).is_none_or(|value| known.iter().any(|known| value.as_os_str() == *known))
    };
    if !is_unset_or("AI_USAGE_PERF", &["", "0", "false", "1", "true"]) {
        return Some("perf-flag-invalid");
    }
    if !is_unset_or("LOG_LEVEL", &["debug", "info", "warn", "error"]) {
        return Some("log-level-invalid");
    }
    if !is_unset_or("LOG_FORMAT", &["json", "pretty"]) {
        return Some("log-format-invalid");
    }
    let directory = variable(DIRECTORY);
    if directory.is_some_and(|directory| !Path::new(&directory).is_absolute()) {
        return Some("log-dir-invalid");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_outside_its_vocabulary_is_refused() {
        for (name, value, expected) in [
            ("AI_USAGE_PERF", "", None),
            ("AI_USAGE_PERF", "true", None),
            ("AI_USAGE_PERF", "yes", Some("perf-flag-invalid")),
            ("LOG_LEVEL", "debug", None),
            ("LOG_LEVEL", "", Some("log-level-invalid")),
            ("LOG_LEVEL", "INFO", Some("log-level-invalid")),
            ("LOG_FORMAT", "json", None),
            ("LOG_FORMAT", "text", Some("log-format-invalid")),
            ("AI_USAGE_LOG_DIR", "/logs", None),
            ("AI_USAGE_LOG_DIR", "", Some("log-dir-invalid")),
            ("AI_USAGE_LOG_DIR", "logs", Some("log-dir-invalid")),
        ] {
            let found = refusal(|asked| (asked == name).then(|| value.into()));
            assert_eq!(found, expected, "{name}={value}");
        }
        assert_eq!(refusal(|_| None), None);
    }
}
