//! The registration of this server in a client: its entry is added once beside what the person wrote there, or nothing
//! changes at all.
//!
//! Nothing that is told of a failure names a path, or repeats what the system says of it.

mod codex;
mod document;
mod file;
mod json;
mod jsonc;
mod open_code;

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

use ai_usage_config::paths::{RuntimePaths, resolve_from};
use ai_usage_platform::clock::Clock;
use ai_usage_skills::alone_at;
use rustix::io::Errno;
use serde_json::{Value, json};

use file::Directory;
use open_code::Target;

/// People have it in their configurations since the first version, so it stays.
const SERVER: &str = "ai-usage-memory";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Registered {
    Created,
    Unchanged,
    /// By an entry that is not the one of this server. It stays as it is.
    NameTaken,
}

impl Registered {
    pub(crate) fn to_value(self) -> Value {
        match self {
            Self::Created => json!({ "kind": "created", "serverName": SERVER }),
            Self::Unchanged => json!({ "kind": "unchanged", "serverName": SERVER }),
            Self::NameTaken => {
                json!({ "kind": "refused-unmanaged", "reason": "existing-server-differs", "serverName": SERVER })
            }
        }
    }
}

/// Registers this program in the client that the arguments name.
pub(crate) fn register(client: &[OsString], paths: &RuntimePaths, program: &str) -> Result<Registered, Failure> {
    let variable = |name: &str| std::env::var_os(name).map(PathBuf::from);
    // OpenCode takes an empty variable for one that is not there.
    let filled = |name: &str| variable(name).filter(|path| !path.as_os_str().is_empty());
    match client {
        [client] if client == "codex" => {
            let home = variable("CODEX_HOME").unwrap_or_else(|| paths.home.join(".codex"));
            codex::register(&absolute(&home)?, &paths.state, program)
        }
        [client, file] if client == "json" => {
            // Only OpenCode reports the reason and a snippet to merge by hand.
            json::register(absolute(Path::new(file))?, &paths.state, program).map_err(|failure| match failure {
                Failure::Refused { .. } => Failure::Other,
                Failure::Other | Failure::Stopped { .. } | Failure::TemporaryFileLeft => failure,
            })
        }
        [client] if client == "opencode" => {
            let directory = filled("OPENCODE_CONFIG_DIR").unwrap_or_else(|| {
                let settings = filled("XDG_CONFIG_HOME").unwrap_or_else(|| paths.home.join(".config"));
                settings.join("opencode")
            });
            open_code::register(&Target::Directory(absolute(&directory)?), &paths.state, program)
        }
        [client, file] if client == "opencode" => {
            open_code::register(&Target::File(absolute(Path::new(file))?), &paths.state, program)
        }
        _ => Err(Failure::Other),
    }
}

fn absolute(path: &Path) -> Result<PathBuf, Failure> {
    if path.is_absolute() {
        Ok(resolve_from(Path::new("/"), path))
    } else {
        Err(Failure::Other)
    }
}

/// Does `work` while neither application changes the directory. Each takes this lock, for the Skills in it as well.
fn alone(
    state: &Path,
    directory: &Directory,
    work: impl FnOnce() -> Result<Registered, Failure>,
) -> Result<Registered, Failure> {
    let clock = Clock::from_environment().map_err(|_| Failure::Other)?;
    let (Some(state), Some(target)) = (state.to_str(), directory.path.to_str()) else {
        return Err(Failure::Other);
    };
    let done = alone_at(state, target, &clock, || {
        directory.require_same()?;
        work()
    });
    done.unwrap_or(Err(Failure::Other))
}

/// Why nothing was registered.
#[derive(Debug)]
pub(crate) enum Failure {
    /// The configuration of OpenCode is none that this program rewrites. `code` is the name of the error of the system
    /// behind it, if there is one.
    Refused { reason: Reason, code: Option<&'static str> },
    /// Somebody stopped this program.
    Stopped { exit_code: u8 },
    /// Beside the configuration, by a write that failed.
    TemporaryFileLeft,
    /// Nothing that would help the person is known of it.
    Other,
}

impl From<Reason> for Failure {
    fn from(reason: Reason) -> Self {
        Self::Refused { reason, code: None }
    }
}

impl From<io::Error> for Failure {
    fn from(_: io::Error) -> Self {
        Self::Other
    }
}

/// What errors of the system mean at one step, with their names. Another one means nothing there.
type Meanings = [(Errno, &'static str, Reason)];

const OF_A_DIRECTORY: &Meanings = &[
    (Errno::ACCESS, "EACCES", Reason::DirectoryNotAccessible),
    (Errno::NOENT, "ENOENT", Reason::DirectoryMissing),
    (Errno::NOTDIR, "ENOTDIR", Reason::DirectoryNotADirectory),
    (Errno::PERM, "EPERM", Reason::DirectoryNotAccessible),
];
const OF_A_READ: &Meanings = &[
    (Errno::ACCESS, "EACCES", Reason::TargetNotReadable),
    (Errno::LOOP, "ELOOP", Reason::TargetNotRegularFile),
    (Errno::PERM, "EPERM", Reason::TargetNotReadable),
];
const OF_A_WRITE: &Meanings = &[
    (Errno::ACCESS, "EACCES", Reason::TargetNotWritable),
    (Errno::PERM, "EPERM", Reason::TargetNotWritable),
    (Errno::ROFS, "EROFS", Reason::TargetNotWritable),
];

impl Failure {
    fn of_system(error: &io::Error, meanings: &Meanings) -> Self {
        let known = Errno::from_io_error(error);
        let meaning = meanings.iter().find(|(errno, ..)| Some(*errno) == known);
        meaning.map_or(Self::Other, |(_, name, reason)| Self::Refused {
            reason: *reason,
            code: Some(name),
        })
    }

    /// What the person reads.
    pub(crate) fn text(&self, program: &str) -> String {
        match self {
            Self::Refused { reason, code } => {
                let (reason, message) = reason.told();
                let code = code.map(|code| format!(", {code}")).unwrap_or_default();
                format!(
                    "ai-usage MCP registration failed ({reason}{code}): {message}\n\
                     Nothing was written. Merge this into your OpenCode configuration by hand:\n\
                     {}",
                    open_code::entry_alone(program)
                )
            }
            Self::TemporaryFileLeft => "ai-usage MCP registration failed and could not remove its temporary file \
                                        beside the target.\n"
                .to_owned(),
            Self::Stopped { .. } | Self::Other => "ai-usage MCP registration failed.\n".to_owned(),
        }
    }
}

/// Why a configuration of OpenCode is left alone.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Reason {
    DirectoryMissing,
    DirectoryNotADirectory,
    DirectoryNotAccessible,
    DirectoryUnsafe,
    JsoncNotRewritable,
    MalformedDocument,
    TargetNotReadable,
    TargetNotRegularFile,
    TargetNotWritable,
    TargetTooLarge,
    UnsupportedFileName,
}

impl Reason {
    /// Its name, and what it means.
    const fn told(self) -> (&'static str, &'static str) {
        match self {
            Self::DirectoryMissing => (
                "directory-missing",
                "The OpenCode configuration directory does not exist.",
            ),
            Self::DirectoryNotADirectory => (
                "directory-not-a-directory",
                "The OpenCode configuration directory path, or one of its parents, is not a directory.",
            ),
            Self::DirectoryNotAccessible => (
                "directory-not-accessible",
                "The OpenCode configuration directory cannot be reached or searched.",
            ),
            Self::DirectoryUnsafe => (
                "directory-unsafe",
                "The OpenCode configuration directory is a symlink or is reached through one.",
            ),
            Self::JsoncNotRewritable => (
                "jsonc-not-rewritable",
                "The OpenCode configuration file holds comments or trailing commas that a rewrite would drop.",
            ),
            Self::MalformedDocument => (
                "malformed-document",
                "An OpenCode configuration file is not a JSON or JSONC object with object-valued mcp and mcp.servers.",
            ),
            Self::TargetNotReadable => ("target-not-readable", "An OpenCode configuration file cannot be read."),
            Self::TargetNotRegularFile => (
                "target-not-regular-file",
                "An OpenCode configuration file is a symlink or not a regular file.",
            ),
            Self::TargetNotWritable => (
                "target-not-writable",
                "The OpenCode configuration file or its directory is read-only.",
            ),
            Self::TargetTooLarge => (
                "target-too-large",
                "An OpenCode configuration file exceeds the 1 MiB registration limit.",
            ),
            Self::UnsupportedFileName => (
                "unsupported-file-name",
                "An OpenCode configuration file must be named opencode.json or opencode.jsonc.",
            ),
        }
    }
}
