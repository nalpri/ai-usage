//! The settings of the log of events in the environment. They are those of the TypeScript programs, and the values that
//! those refuse are refused here, so that a machine that starts with one starts with the other.

use std::ffi::OsString;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use super::copy::{Copying, Format, Level};

pub const DIRECTORY: &str = "AI_USAGE_LOG_DIR";
/// Where the log is in a checkout.
const IN_A_CHECKOUT: &str = "logs";
/// The largest `package.json` that is read to know a checkout.
const LARGEST_MANIFEST: u64 = 1024 * 1024;

/// A variable that holds what it cannot hold. It is named, and its value is not.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum SettingError {
    #[error("LOG_LEVEL must be unset or one of debug, info, warn, error.")]
    Level,
    #[error("LOG_FORMAT must be unset or one of json, pretty.")]
    Format,
    #[error("AI_USAGE_LOG_DIR must be unset or an absolute path.")]
    Directory,
}

/// How events are copied to standard error. `is_terminal` is whether somebody looks at it.
pub fn copying(variable: impl Fn(&str) -> Option<OsString>, is_terminal: bool) -> Result<Copying, SettingError> {
    let level = match variable("LOG_LEVEL") {
        Some(name) => name.to_str().and_then(Level::named).ok_or(SettingError::Level)?,
        None => Level::default(),
    };
    let format = match variable("LOG_FORMAT") {
        Some(name) => name.to_str().and_then(Format::named).ok_or(SettingError::Format)?,
        None if is_terminal => Format::Pretty,
        None => Format::Json,
    };
    Ok(Copying { format, level })
}

/// Where the log is written: where the operator says, or in the checkout that holds `program`. An installed program has no
/// other place that is known to be meant for it.
pub fn directory(
    variable: impl Fn(&str) -> Option<OsString>,
    program: Option<&Path>,
) -> Result<Option<PathBuf>, SettingError> {
    if let Some(named) = variable(DIRECTORY).map(PathBuf::from) {
        return if named.is_absolute() {
            Ok(Some(named))
        } else {
            Err(SettingError::Directory)
        };
    }
    let checkout = program.and_then(|program| program.ancestors().skip(1).find(|place| is_checkout(place)));
    Ok(checkout.map(|root| root.join(IN_A_CHECKOUT)))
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

    fn directory_of(named: Option<&str>, program: Option<&Path>) -> Result<Option<PathBuf>, SettingError> {
        directory(
            |asked| named.filter(|_| asked == DIRECTORY).map(OsString::from),
            program,
        )
    }

    #[test]
    fn the_log_is_where_the_operator_says_or_in_the_checkout_of_the_program() {
        let place = tempfile::tempdir().unwrap();
        let checkout = place.path().join("checkout");
        let program = checkout.join("target/release/ai-usage-engine");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        assert_eq!(directory_of(None, Some(&program)), Ok(None));
        std::fs::write(checkout.join("package.json"), r#"{"name":"ai-usage","private":true}"#).unwrap();
        // Of a package in it, or of another project.
        for manifest in [r#"{"name":"other"}"#, "{}", "{"] {
            std::fs::write(checkout.join("target/package.json"), manifest).unwrap();
            assert_eq!(
                directory_of(None, Some(&program)),
                Ok(Some(checkout.join("logs"))),
                "{manifest}"
            );
        }
        let named = directory_of(Some("/named"), Some(&program));
        assert_eq!(named, Ok(Some(PathBuf::from("/named"))));
        assert_eq!(directory_of(None, None), Ok(None));
        for refused in ["", "logs"] {
            assert_eq!(
                directory_of(Some(refused), Some(&program)),
                Err(SettingError::Directory)
            );
        }
    }

    #[test]
    fn a_value_outside_its_vocabulary_is_refused() {
        for (name, value, expected) in [
            ("LOG_LEVEL", "debug", None),
            ("LOG_LEVEL", "", Some(SettingError::Level)),
            ("LOG_LEVEL", "INFO", Some(SettingError::Level)),
            ("LOG_FORMAT", "json", None),
            ("LOG_FORMAT", "text", Some(SettingError::Format)),
        ] {
            let found = copying(|asked| (asked == name).then(|| value.into()), false);
            assert_eq!(found.err(), expected, "{name}={value}");
        }
    }

    #[test]
    fn everything_is_copied_in_the_form_for_whoever_reads_it() {
        let expected = |level, format| Ok(Copying { format, level });
        let of = |level: &'static str, format: Option<&'static str>, is_terminal| {
            let variable = |asked: &str| match asked {
                "LOG_LEVEL" => Some(level.into()),
                "LOG_FORMAT" => format.map(Into::into),
                _ => None,
            };
            copying(variable, is_terminal)
        };
        assert_eq!(copying(|_| None, false), expected(Level::Info, Format::Json));
        assert_eq!(copying(|_| None, true), expected(Level::Info, Format::Pretty));
        assert_eq!(of("error", Some("json"), true), expected(Level::Error, Format::Json));
        assert_eq!(
            of("debug", Some("pretty"), false),
            expected(Level::Debug, Format::Pretty)
        );
    }
}
