//! The settings of the log of events in the environment. They are those of the TypeScript engine, and the values that it
//! refuses are refused here, so that a machine that starts with one starts with the other.
//!
//! `LOG_LEVEL` and `LOG_FORMAT` are about the copy of the events on standard error.

use std::ffi::OsString;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use ai_usage_platform::event_log::copy::{Copying, Format, Level};
use serde::Deserialize;

pub(crate) const DIRECTORY: &str = "AI_USAGE_LOG_DIR";
/// Where the log is in a checkout.
const IN_A_CHECKOUT: &str = "logs";
/// The largest `package.json` that is read to know a checkout.
const LARGEST_MANIFEST: u64 = 1024 * 1024;

/// How events are copied, or the reason why these settings cannot be used, in one closed word that names the variable and
/// not its value. `is_terminal` is whether somebody looks at the copy.
pub(crate) fn read(variable: impl Fn(&str) -> Option<OsString>, is_terminal: bool) -> Result<Copying, &'static str> {
    let is_known_flag = |value: OsString| ["", "0", "false", "1", "true"].iter().any(|known| value == **known);
    if !variable("AI_USAGE_PERF").is_none_or(is_known_flag) {
        return Err("perf-flag-invalid");
    }
    let level = match variable("LOG_LEVEL") {
        Some(name) => name.to_str().and_then(Level::named).ok_or("log-level-invalid")?,
        None => Level::default(),
    };
    let format = match variable("LOG_FORMAT") {
        Some(name) => name.to_str().and_then(Format::named).ok_or("log-format-invalid")?,
        None if is_terminal => Format::Pretty,
        None => Format::Json,
    };
    let directory = variable(DIRECTORY);
    if directory.is_some_and(|directory| !Path::new(&directory).is_absolute()) {
        return Err("log-dir-invalid");
    }
    Ok(Copying { format, level })
}

/// Where the log is written: where the operator says, or in the checkout that holds `program`. An installed program has no
/// other place that is known to be meant for it.
pub(crate) fn directory(named: Option<OsString>, program: Option<&Path>) -> Option<PathBuf> {
    if let Some(named) = named {
        return Some(PathBuf::from(named));
    }
    let root = program?.ancestors().skip(1).find(|place| is_checkout(place))?;
    Some(root.join(IN_A_CHECKOUT))
}

fn is_checkout(place: &Path) -> bool {
    #[derive(Deserialize)]
    struct Manifest {
        name: String,
    }
    let Ok(file) = std::fs::File::open(place.join("package.json")) else {
        return false;
    };
    let mut text = String::new();
    let read = file.take(LARGEST_MANIFEST).read_to_string(&mut text);
    read.is_ok() && serde_json::from_str::<Manifest>(&text).is_ok_and(|manifest| manifest.name == "ai-usage")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_log_is_where_the_operator_says_or_in_the_checkout_of_the_program() {
        let place = tempfile::tempdir().unwrap();
        let checkout = place.path().join("checkout");
        let program = checkout.join("target/release/ai-usage-engine");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        assert_eq!(directory(None, Some(&program)), None);
        std::fs::write(checkout.join("package.json"), r#"{"name":"ai-usage","private":true}"#).unwrap();
        // Of a package in it, or of another project.
        for manifest in [r#"{"name":"other"}"#, "{}", "{"] {
            std::fs::write(checkout.join("target/package.json"), manifest).unwrap();
            assert_eq!(
                directory(None, Some(&program)),
                Some(checkout.join("logs")),
                "{manifest}"
            );
        }
        let named = directory(Some("/named".into()), Some(&program));
        assert_eq!(named, Some(PathBuf::from("/named")));
        assert_eq!(directory(None, None), None);
    }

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
            let found = read(|asked| (asked == name).then(|| value.into()), false);
            assert_eq!(found.err(), expected, "{name}={value}");
        }
    }

    #[test]
    fn everything_is_copied_in_the_form_for_whoever_reads_it() {
        let copying = |level, format| Ok(Copying { format, level });
        let of = |level: &'static str, format: Option<&'static str>, is_terminal| {
            let variable = |asked: &str| match asked {
                "LOG_LEVEL" => Some(level.into()),
                "LOG_FORMAT" => format.map(Into::into),
                _ => None,
            };
            read(variable, is_terminal)
        };
        assert_eq!(read(|_| None, false), copying(Level::Info, Format::Json));
        assert_eq!(read(|_| None, true), copying(Level::Info, Format::Pretty));
        assert_eq!(of("error", Some("json"), true), copying(Level::Error, Format::Json));
        assert_eq!(
            of("debug", Some("pretty"), false),
            copying(Level::Debug, Format::Pretty)
        );
    }
}
