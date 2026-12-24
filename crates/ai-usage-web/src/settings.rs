//! What the environment tells the server.

use std::ffi::OsString;
use std::path::PathBuf;

use ai_usage_store::usage_store_path;

const DEFAULT_PORT: u16 = 3000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Settings {
    /// The usage database, which may not exist yet. None in a demo, which reads nothing of the user.
    pub(crate) database: Option<PathBuf>,
    pub(crate) port: u16,
    /// Whether a benchmark asks for what the work of the server takes.
    pub(crate) is_measured: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum SettingsError {
    #[error("PORT must be a canonical integer between 1 and 65535.")]
    Port,
    #[error("AI_USAGE_PERF must be unset, empty, 0, false, 1 or true.")]
    Perf,
    #[error("Usage home directory must be an absolute path.")]
    Home,
    #[error("Usage database path must be an absolute path.")]
    Database,
    /// It would read the store of the user, which whoever asks for these answers does not expect.
    #[error("This server has no synthetic answers for end-to-end tests: unset VITE_AI_USAGE_E2E.")]
    EndToEnd,
}

impl Settings {
    pub(crate) fn from_environment() -> Result<Self, SettingsError> {
        Self::of(|name| std::env::var_os(name))
    }

    fn of(variable: impl Fn(&str) -> Option<OsString>) -> Result<Self, SettingsError> {
        let is_set = |name: &str| variable(name).is_some_and(|value| value == "1");
        if is_set("VITE_AI_USAGE_E2E") {
            return Err(SettingsError::EndToEnd);
        }
        let port = variable("PORT").map_or(Ok(DEFAULT_PORT), |text| {
            text.to_str().and_then(canonical_port).ok_or(SettingsError::Port)
        })?;
        let is_measured = match variable("AI_USAGE_PERF").as_ref().map(|value| value.to_str()) {
            None | Some(Some("" | "0" | "false")) => false,
            Some(Some("1" | "true")) => true,
            Some(_) => return Err(SettingsError::Perf),
        };
        if is_set("VITE_AI_USAGE_DEMO") {
            return Ok(Self {
                database: None,
                port,
                is_measured,
            });
        }
        let home = variable("AI_USAGE_HOME")
            .or_else(|| variable("HOME"))
            .map(PathBuf::from)
            .filter(|home| home.is_absolute())
            .ok_or(SettingsError::Home)?;
        let database = match variable("AI_USAGE_DATABASE_PATH").map(PathBuf::from) {
            Some(database) if !database.is_absolute() => return Err(SettingsError::Database),
            Some(database) => database,
            None => usage_store_path(&home),
        };
        Ok(Self {
            database: Some(database),
            port,
            is_measured,
        })
    }
}

/// `3000`, and not `03000`, `+3000` or ` 3000`.
fn canonical_port(text: &str) -> Option<u16> {
    let port: u16 = text.parse().ok()?;
    (port != 0 && port.to_string() == text).then_some(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(variables: &[(&str, &str)]) -> Result<Settings, SettingsError> {
        Settings::of(|name| {
            variables
                .iter()
                .find(|(known, _)| *known == name)
                .map(|(_, value)| OsString::from(value))
        })
    }

    #[test]
    fn the_store_is_the_one_of_the_home_unless_it_is_named() {
        assert_eq!(
            settings(&[("HOME", "/home/a")]),
            Ok(Settings {
                database: Some("/home/a/.config/ai-usage/usage-store.sqlite".into()),
                port: 3000,
                is_measured: false,
            })
        );
        let named = settings(&[("HOME", "a"), ("AI_USAGE_HOME", "/b"), ("PORT", "4173")]).unwrap();
        assert_eq!(named.database, Some("/b/.config/ai-usage/usage-store.sqlite".into()));
        assert_eq!(named.port, 4173);
        let named = settings(&[("HOME", "/a"), ("AI_USAGE_DATABASE_PATH", "/data/store.sqlite")]).unwrap();
        assert_eq!(named.database, Some("/data/store.sqlite".into()));
    }

    #[test]
    fn a_demo_has_no_store() {
        let store = ("AI_USAGE_DATABASE_PATH", "/data/store.sqlite");
        let demo = |value| settings(&[("HOME", "/a"), store, ("VITE_AI_USAGE_DEMO", value)]).unwrap();
        assert_eq!(demo("1").database, None);
        assert_eq!(demo("0").database, Some("/data/store.sqlite".into()));
        for others in [&[store][..], &[store, ("VITE_AI_USAGE_DEMO", "1")]] {
            let variables = [others, &[("VITE_AI_USAGE_E2E", "1")]].concat();
            assert_eq!(settings(&variables), Err(SettingsError::EndToEnd));
        }
    }

    #[test]
    fn a_benchmark_asks_in_few_words() {
        let perf = |value| settings(&[("HOME", "/a"), ("AI_USAGE_PERF", value)]);
        for (value, is_measured) in [("", false), ("0", false), ("false", false), ("1", true), ("true", true)] {
            assert_eq!(perf(value).unwrap().is_measured, is_measured, "{value:?}");
        }
        for value in ["yes", "TRUE", " 1"] {
            assert_eq!(perf(value), Err(SettingsError::Perf), "{value:?}");
        }
    }

    #[test]
    fn a_setting_that_says_nothing_clear_stops_the_server() {
        for port in ["", "0", "03000", "+3000", " 3000", "65536", "3e3", "http"] {
            assert_eq!(
                settings(&[("HOME", "/a"), ("PORT", port)]),
                Err(SettingsError::Port),
                "{port:?}"
            );
        }
        assert_eq!(settings(&[]), Err(SettingsError::Home));
        assert_eq!(settings(&[("HOME", "a")]), Err(SettingsError::Home));
        assert_eq!(
            settings(&[("HOME", "/a"), ("AI_USAGE_HOME", "")]),
            Err(SettingsError::Home)
        );
        assert_eq!(
            settings(&[("HOME", "/a"), ("AI_USAGE_DATABASE_PATH", "store.sqlite")]),
            Err(SettingsError::Database)
        );
    }
}
