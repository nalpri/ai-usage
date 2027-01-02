//! Where this machine keeps what the product reads and writes, as the environment says it. Every program resolves the
//! same paths, so that they all speak of the same store and the same engine.

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

const HOME: &str = "AI_USAGE_HOME";
const INSTALLATION: &str = "AI_USAGE_ROOT_DIR";
const DATABASE: &str = "AI_USAGE_DATABASE_PATH";
const STATE: &str = "AI_USAGE_ENGINE_STATE_DIR";
const TEMPORARY_ROOT: &str = "AI_USAGE_TEMP_ROOT";

/// The directory below a home that holds the configuration, the store and the state of the engine.
pub(crate) const PRIVATE_DIRECTORY: [&str; 2] = [".config", "ai-usage"];

/// Where `bun run build` puts the programs in a checkout.
const BUILD_OF_A_CHECKOUT: &str = ".output-build/app";

/// Absolute paths without `.` or `..`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuntimePaths {
    pub database: PathBuf,
    pub home: PathBuf,
    pub inbox: PathBuf,
    /// The installation: its configuration is read there, and relative settings start there.
    pub installation: PathBuf,
    pub rendezvous: PathBuf,
    pub state: PathBuf,
    pub temporary_root: PathBuf,
    /// Where the program was started. File arguments start there.
    pub working_directory: PathBuf,
}

#[derive(Debug, thiserror::Error)]
pub enum PathsError {
    #[error("{0} must be an absolute path.")]
    Relative(&'static str),
    #[error("{0} cannot be read from the environment")]
    Unknown(&'static str),
}

/// What the paths come from. [`Environment::of_process`] is the one of this process.
pub struct Environment<'a> {
    pub variable: &'a dyn Fn(&str) -> Option<OsString>,
    /// The home the host records for the user, for a process without `HOME`.
    pub system_home: Option<PathBuf>,
    pub working_directory: Option<PathBuf>,
}

impl RuntimePaths {
    /// The paths of this process. `installation` is the one the program belongs to, for a program that people start
    /// from any directory. That of a build in its checkout is the checkout, like that of the engine that is started there.
    /// Without one, the installation is the working directory. `AI_USAGE_ROOT_DIR` wins over both.
    pub fn from_environment(installation: Option<&Path>) -> Result<Self, PathsError> {
        let environment = Environment {
            variable: &|name| std::env::var_os(name),
            system_home: std::env::home_dir(),
            working_directory: std::env::current_dir().ok(),
        };
        Self::resolve(&environment, installation)
    }

    pub fn resolve(environment: &Environment<'_>, installation: Option<&Path>) -> Result<Self, PathsError> {
        let variable = |name| (environment.variable)(name).map(PathBuf::from);
        let working_directory = absolute(environment.working_directory.clone(), "Usage runtime working directory")?;
        let home = absolute(
            variable(HOME)
                .or_else(|| variable("HOME"))
                .or_else(|| environment.system_home.clone()),
            "Usage home directory",
        )?;
        let private = home.join(PRIVATE_DIRECTORY.iter().collect::<PathBuf>());
        let state = absolute(
            variable(STATE).or_else(|| Some(private.join("engine"))),
            "Usage engine state directory",
        )?;
        let installation = variable(INSTALLATION)
            .or_else(|| installation.map(|own| checkout_of(own).unwrap_or(own).to_path_buf()))
            .unwrap_or_else(|| working_directory.clone());
        Ok(Self {
            installation: absolute(Some(installation), "Usage config root")?,
            database: absolute(
                variable(DATABASE).or_else(|| Some(private.join("usage-store.sqlite"))),
                "Usage database path",
            )?,
            temporary_root: absolute(
                variable(TEMPORARY_ROOT).or_else(|| Some(system_temporary_root(&variable))),
                "Usage temporary root",
            )?,
            inbox: state.join("inbox"),
            rendezvous: state.join("rendezvous.json"),
            home,
            state,
            working_directory,
        })
    }
}

fn checkout_of(installation: &Path) -> Option<&Path> {
    let levels = Path::new(BUILD_OF_A_CHECKOUT).components().count();
    let is_build = installation.ends_with(BUILD_OF_A_CHECKOUT);
    installation.ancestors().nth(levels).filter(|_| is_build)
}

fn system_temporary_root(variable: &impl Fn(&'static str) -> Option<PathBuf>) -> PathBuf {
    ["TMPDIR", "TMP", "TEMP"]
        .into_iter()
        .filter_map(variable)
        .find(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| PathBuf::from("/tmp"))
}

fn absolute(path: Option<PathBuf>, label: &'static str) -> Result<PathBuf, PathsError> {
    let path = path.ok_or(PathsError::Unknown(label))?;
    if path.is_absolute() {
        Ok(without_dots(&path))
    } else {
        Err(PathsError::Relative(label))
    }
}

/// `path` from `base`, which is absolute, without `.` or `..`. It reads nothing, so a link is not followed.
pub fn resolve_from(base: &Path, path: &Path) -> PathBuf {
    without_dots(&base.join(path))
}

/// The path without `.`, and without `..` except at the start of a relative one.
pub(crate) fn without_dots(path: &Path) -> PathBuf {
    let mut resolved = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => match resolved.components().next_back() {
                Some(Component::Normal(_)) => {
                    resolved.pop();
                }
                Some(Component::RootDir | Component::Prefix(_)) => {}
                Some(Component::ParentDir | Component::CurDir) | None => resolved.push(component),
            },
            Component::CurDir => {}
            Component::Prefix(_) | Component::RootDir | Component::Normal(_) => resolved.push(component),
        }
    }
    resolved
}
