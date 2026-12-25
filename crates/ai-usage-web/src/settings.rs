//! What the environment tells the server.

use std::io::{self, IsTerminal as _};
use std::path::PathBuf;

use ai_usage_config::paths::{Environment, PathsError, RuntimePaths};
use ai_usage_platform::event_log::copy::Copying;
use ai_usage_platform::event_log::settings::{self as log_settings, SettingError};

const DEFAULT_PORT: u16 = 3000;

#[derive(Clone, Debug)]
pub(crate) struct Settings {
    /// Where the store and the engine are, which may both not be there yet. None in a demo, which reads nothing of the
    /// user.
    pub(crate) paths: Option<RuntimePaths>,
    pub(crate) port: u16,
    /// Whether a benchmark asks for what the work of the server takes.
    pub(crate) is_measured: bool,
    pub(crate) copying: Copying,
    /// Where the log of events is written, if anywhere.
    pub(crate) log_directory: Option<PathBuf>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum SettingsError {
    #[error("PORT must be a canonical integer between 1 and 65535.")]
    Port,
    #[error("AI_USAGE_PERF must be unset, empty, 0, false, 1 or true.")]
    Perf,
    #[error(transparent)]
    Log(#[from] SettingError),
    #[error(transparent)]
    Paths(#[from] PathsError),
    /// It would read the store of the user, which whoever asks for these answers does not expect.
    #[error("This server has no synthetic answers for end-to-end tests: unset VITE_AI_USAGE_E2E.")]
    EndToEnd,
}

impl Settings {
    pub(crate) fn from_environment() -> Result<Self, SettingsError> {
        let variable = |name: &str| std::env::var_os(name);
        Self::of(&Environment {
            variable: &variable,
            system_home: std::env::home_dir(),
            working_directory: std::env::current_dir().ok(),
        })
    }

    fn of(environment: &Environment<'_>) -> Result<Self, SettingsError> {
        let variable = environment.variable;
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
        let copying = log_settings::copying(variable, io::stderr().is_terminal())?;
        let program = std::env::current_exe().ok();
        let log_directory = log_settings::directory(variable, program.as_deref())?;
        if is_set("VITE_AI_USAGE_DEMO") {
            return Ok(Self {
                paths: None,
                port,
                is_measured,
                copying,
                log_directory,
            });
        }
        // The engine is found under the same installation, so both are started with the same one.
        let paths = RuntimePaths::resolve(environment, None)?;
        Ok(Self {
            paths: Some(paths),
            port,
            is_measured,
            copying,
            log_directory,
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
    use std::ffi::OsString;
    use std::path::Path;

    use super::*;

    fn settings(variables: &[(&str, &str)]) -> Result<Settings, String> {
        let variable = |name: &str| {
            let found = variables.iter().find(|(known, _)| *known == name);
            found.map(|(_, value)| OsString::from(value))
        };
        let environment = Environment {
            variable: &variable,
            system_home: None,
            working_directory: Some("/work".into()),
        };
        Settings::of(&environment).map_err(|error| error.to_string())
    }

    #[test]
    fn the_store_and_the_engine_are_the_ones_of_the_home_unless_they_are_named() {
        let of_home = settings(&[("HOME", "/home/a")]).unwrap();
        assert_eq!(of_home.port, 3000);
        let paths = of_home.paths.unwrap();
        assert_eq!(paths.database, Path::new("/home/a/.config/ai-usage/usage-store.sqlite"));
        assert_eq!(
            paths.rendezvous,
            Path::new("/home/a/.config/ai-usage/engine/rendezvous.json")
        );
        assert_eq!(paths.installation, Path::new("/work"));

        let named = settings(&[("HOME", "a"), ("AI_USAGE_HOME", "/b"), ("PORT", "4173")]).unwrap();
        assert_eq!(named.port, 4173);
        let paths = named.paths.unwrap();
        assert_eq!(paths.database, Path::new("/b/.config/ai-usage/usage-store.sqlite"));

        let named = settings(&[
            ("HOME", "/a"),
            ("AI_USAGE_DATABASE_PATH", "/data/store.sqlite"),
            ("AI_USAGE_ENGINE_STATE_DIR", "/state"),
            ("AI_USAGE_ROOT_DIR", "/installation"),
        ]);
        let paths = named.unwrap().paths.unwrap();
        assert_eq!(paths.database, Path::new("/data/store.sqlite"));
        assert_eq!(paths.rendezvous, Path::new("/state/rendezvous.json"));
        assert_eq!(paths.installation, Path::new("/installation"));
    }

    #[test]
    fn a_demo_has_no_store() {
        let store = ("AI_USAGE_DATABASE_PATH", "/data/store.sqlite");
        let demo = |value| settings(&[("HOME", "/a"), store, ("VITE_AI_USAGE_DEMO", value)]).unwrap();
        assert!(demo("1").paths.is_none());
        assert_eq!(demo("0").paths.unwrap().database, Path::new("/data/store.sqlite"));
        for others in [&[store][..], &[store, ("VITE_AI_USAGE_DEMO", "1")]] {
            let variables = [others, &[("VITE_AI_USAGE_E2E", "1")]].concat();
            assert!(settings(&variables).unwrap_err().contains("unset VITE_AI_USAGE_E2E"));
        }
    }

    #[test]
    fn a_benchmark_asks_in_few_words() {
        let perf = |value| settings(&[("HOME", "/a"), ("AI_USAGE_PERF", value)]);
        for (value, is_measured) in [("", false), ("0", false), ("false", false), ("1", true), ("true", true)] {
            assert_eq!(perf(value).unwrap().is_measured, is_measured, "{value:?}");
        }
        for value in ["yes", "TRUE", " 1"] {
            assert_eq!(perf(value).unwrap_err(), SettingsError::Perf.to_string(), "{value:?}");
        }
    }

    #[test]
    fn a_setting_that_says_nothing_clear_stops_the_server() {
        for port in ["", "0", "03000", "+3000", " 3000", "65536", "3e3", "http"] {
            let refused = settings(&[("HOME", "/a"), ("PORT", port)]).unwrap_err();
            assert_eq!(
                refused, "PORT must be a canonical integer between 1 and 65535.",
                "{port:?}"
            );
        }
        assert!(settings(&[]).is_err());
        for (name, value, refused) in [
            ("HOME", "a", "Usage home directory must be an absolute path."),
            ("AI_USAGE_HOME", "", "Usage home directory must be an absolute path."),
            (
                "AI_USAGE_DATABASE_PATH",
                "store.sqlite",
                "Usage database path must be an absolute path.",
            ),
            (
                "AI_USAGE_ENGINE_STATE_DIR",
                "state",
                "Usage engine state directory must be an absolute path.",
            ),
        ] {
            assert_eq!(settings(&[(name, value), ("HOME", "/a")]).unwrap_err(), refused);
        }
    }
}
