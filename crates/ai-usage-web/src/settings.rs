//! What the environment tells the server.

use std::ffi::OsString;
use std::path::PathBuf;

use ai_usage_store::usage_store_path;

const DEFAULT_PORT: u16 = 3000;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Settings {
    /// The usage database, which may not exist yet.
    pub(crate) database: PathBuf,
    pub(crate) port: u16,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum SettingsError {
    #[error("PORT must be a canonical integer between 1 and 65535.")]
    Port,
    #[error("Usage home directory must be an absolute path.")]
    Home,
    #[error("Usage database path must be an absolute path.")]
    Database,
    /// It would read the store of the user, which a demo never does.
    #[error("This server has no demo mode: unset VITE_AI_USAGE_DEMO.")]
    Demo,
}

impl Settings {
    pub(crate) fn from_environment() -> Result<Self, SettingsError> {
        Self::of(|name| std::env::var_os(name))
    }

    fn of(variable: impl Fn(&str) -> Option<OsString>) -> Result<Self, SettingsError> {
        if variable("VITE_AI_USAGE_DEMO").is_some_and(|value| value == "1") {
            return Err(SettingsError::Demo);
        }
        let port = variable("PORT").map_or(Ok(DEFAULT_PORT), |text| {
            text.to_str().and_then(canonical_port).ok_or(SettingsError::Port)
        })?;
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
        Ok(Self { database, port })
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
                database: "/home/a/.config/ai-usage/usage-store.sqlite".into(),
                port: 3000,
            })
        );
        let named = settings(&[("HOME", "a"), ("AI_USAGE_HOME", "/b"), ("PORT", "4173")]).unwrap();
        assert_eq!(named.database, PathBuf::from("/b/.config/ai-usage/usage-store.sqlite"));
        assert_eq!(named.port, 4173);
        let named = settings(&[("HOME", "/a"), ("AI_USAGE_DATABASE_PATH", "/data/store.sqlite")]).unwrap();
        assert_eq!(named.database, PathBuf::from("/data/store.sqlite"));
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
