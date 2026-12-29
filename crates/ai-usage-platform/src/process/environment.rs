//! The variables of a process, and the programs its `PATH` leads to.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::path::{Component, Path, PathBuf};

use rustix::fs::{Access, access};

/// What a child may know of this process without being told: where programs, settings and the home are, the language and
/// the time zone.
const BOUNDED_NAMES: [&str; 5] = ["PATH", "HOME", "LANG", "LC_ALL", "TZ"];
const BOUNDED_PREFIX: &[u8] = b"XDG_";

/// The variables of a process. They may hold credentials, so only their names are printed.
#[derive(Clone, Default, Eq, PartialEq)]
pub struct Environment(BTreeMap<OsString, OsString>);

impl Environment {
    /// The variables this process was started with.
    pub fn of_this_process() -> Self {
        std::env::vars_os().collect()
    }

    /// What any child may have. The rest is named by whoever starts it.
    #[must_use]
    pub fn bounded(&self) -> Self {
        let is_bounded = |name: &OsStr| {
            BOUNDED_NAMES.iter().any(|bounded| name == *bounded) || name.as_encoded_bytes().starts_with(BOUNDED_PREFIX)
        };
        let bounded: Self = self
            .0
            .iter()
            .filter(|(name, value)| is_bounded(name) && !value.is_empty())
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        // A shebang using env searches again after the change of working directory. The TypeScript application keeps the
        // relative entries, so there it can find a program of the checkout.
        if let Some(path) = bounded.get("PATH") {
            let entries = std::env::split_paths(path).filter(|entry| entry.is_absolute());
            let absolute = std::env::join_paths(entries).unwrap_or_default();
            if absolute.is_empty() {
                return bounded.without("PATH");
            }
            return bounded.with("PATH", absolute);
        }
        bounded
    }

    #[must_use]
    pub fn with(mut self, name: &str, value: impl Into<OsString>) -> Self {
        self.0.insert(name.into(), value.into());
        self
    }

    #[must_use]
    pub fn without(mut self, name: &str) -> Self {
        self.0.remove(OsStr::new(name));
        self
    }

    pub fn get(&self, name: &str) -> Option<&OsStr> {
        self.0.get(OsStr::new(name)).map(OsString::as_os_str)
    }

    /// The file of a program, given as a name on the `PATH` or as an absolute path.
    ///
    /// A relative path finds nothing, and neither does a relative entry of the `PATH`: in the checkout of somebody's
    /// project, a file of that name would run in the name of the user.
    pub fn find(&self, program: impl AsRef<OsStr>) -> Option<PathBuf> {
        let program = Path::new(program.as_ref());
        if program.is_absolute() {
            return is_executable(program).then(|| program.to_owned());
        }
        let mut components = program.components();
        let is_name = matches!(components.next(), Some(Component::Normal(name)) if name == program);
        if !is_name {
            return None;
        }
        std::env::split_paths(self.get("PATH")?)
            .filter(|directory| directory.is_absolute())
            .map(|directory| directory.join(program))
            .find(|file| is_executable(file))
    }

    pub(super) fn variables(&self) -> impl Iterator<Item = (&OsString, &OsString)> {
        self.0.iter()
    }
}

impl<Name: Into<OsString>, Value: Into<OsString>> FromIterator<(Name, Value)> for Environment {
    fn from_iter<Variables: IntoIterator<Item = (Name, Value)>>(variables: Variables) -> Self {
        Self(
            variables
                .into_iter()
                .map(|(name, value)| (name.into(), value.into()))
                .collect(),
        )
    }
}

impl fmt::Debug for Environment {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_set().entries(self.0.keys()).finish()
    }
}

fn is_executable(file: &Path) -> bool {
    file.is_file() && access(file, Access::EXEC_OK).is_ok()
}

#[cfg(test)]
mod tests {
    use std::fs::{Permissions, create_dir, set_permissions, write};
    use std::os::unix::fs::PermissionsExt as _;

    use super::*;

    #[test]
    fn a_bounded_environment_keeps_what_locates_things() {
        let whole: Environment = [
            ("PATH", "/bin"),
            ("HOME", "/home/user"),
            ("LANG", ""),
            ("TZ", "Europe/Paris"),
            ("XDG_CONFIG_HOME", "/config"),
            ("ANTHROPIC_API_KEY", "secret"),
            ("MY_XDG_HOME", "/other"),
        ]
        .into_iter()
        .collect();
        let expected: Environment = [
            ("PATH", "/bin"),
            ("HOME", "/home/user"),
            ("TZ", "Europe/Paris"),
            ("XDG_CONFIG_HOME", "/config"),
            ("CODEX_HOME", "/codex"),
        ]
        .into_iter()
        .collect();
        assert_eq!(whole.bounded().with("CODEX_HOME", "/codex"), expected);
    }

    #[test]
    fn only_absolute_search_directories_survive_a_change_of_directory() {
        let path = |value: &str| Environment::default().with("PATH", value).bounded();
        let absolute = "/usr//bin/:/opt/tools:/usr//bin/";
        assert_eq!(path(absolute).get("PATH"), Some(OsStr::new(absolute)));
        assert_eq!(
            path(":.:bin:/usr/bin::../bin:/bin:").get("PATH"),
            Some(OsStr::new("/usr/bin:/bin"))
        );
        assert_eq!(path("bin:.:").get("PATH"), None);
    }

    #[test]
    fn the_values_are_not_printed() {
        let environment: Environment = [("ANTHROPIC_API_KEY", "secret")].into_iter().collect();
        assert_eq!(format!("{environment:?}"), r#"{"ANTHROPIC_API_KEY"}"#);
    }

    #[test]
    fn a_program_is_an_executable_file_on_the_path_or_an_absolute_one() {
        let home = tempfile::tempdir().unwrap();
        let [first, second] = ["first", "second"].map(|name| home.path().join(name));
        for directory in [&first, &second] {
            create_dir(directory).unwrap();
            write(directory.join("tool"), "").unwrap();
        }
        set_permissions(second.join("tool"), Permissions::from_mode(0o700)).unwrap();
        create_dir(first.join("directory")).unwrap();
        let path = std::env::join_paths([Path::new("relative"), Path::new(""), &first, &second]).unwrap();
        let environment: Environment = [("PATH", path)].into_iter().collect();

        assert_eq!(environment.find("tool"), Some(second.join("tool")));
        assert_eq!(environment.find(second.join("tool")), Some(second.join("tool")));
        for refused in ["", ".", "..", "./tool", "second/tool", "directory", "missing", "tool/"] {
            assert_eq!(environment.find(refused), None, "{refused:?}");
        }
        assert_eq!(environment.find(first.join("tool")), None);
        assert_eq!(Environment::default().find("tool"), None);
    }
}
