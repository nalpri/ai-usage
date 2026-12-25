//! Why a configuration file cannot be used. An error says where a file is wrong. It never repeats a value of it, nor a
//! name in it that may hold something private.

use std::io;
use std::path::{Path, PathBuf};

use rustix::io::Errno;

/// A configuration file that cannot be read, used or replaced. Its text is the one the TypeScript application writes, and
/// says also which member is wrong.
#[derive(Debug, thiserror::Error)]
#[error("{operation} {}: {fault}", path.display())]
pub struct ConfigError {
    operation: Operation,
    path: PathBuf,
    #[source]
    fault: ConfigFault,
}

/// What was being done, under the name telemetry already knows.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Operation {
    ReadHome,
    ReadInstallation,
    ReadMachine,
    /// Any of the files, before anything in it was judged.
    ReadText,
    UpdateHome,
    WriteMachine,
}

impl Operation {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ReadHome => "readAiUsageConfig",
            Self::ReadInstallation => "importAiUsageConfig",
            Self::ReadMachine => "readMachineConfig",
            Self::ReadText => "readText",
            Self::UpdateHome => "updateAiUsageConfig",
            Self::WriteMachine => "writeMachineConfig",
        }
    }
}

impl std::fmt::Display for Operation {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigFault {
    #[error("ai-usage config is not valid JSON")]
    NotJson,
    #[error("machine config is not valid JSON")]
    MachineNotJson,
    /// `field` is where the value stands, for whoever repairs the file. It is empty for the document itself.
    #[error("Invalid ai-usage config: {}{}", path.display(), place(field))]
    Invalid { path: PathBuf, field: String },
    #[error("Invalid machine config: {}{}", path.display(), place(field))]
    InvalidMachine { path: PathBuf, field: String },
    /// The installation is configured by a module, which this program never runs.
    #[error("{} is not read. Write it as ai-usage.config.json with: bun --no-env-file tools/export-config.ts", .0.display())]
    NotExported(PathBuf),
    /// Only the installation refuses it. The home file may hold settings of a later version.
    #[error("unknown field: {0}")]
    UnknownField(String),
    #[error("{0} may only be configured in the user home config")]
    HomeOnly(&'static str),
    #[error("ai-usage private authoritative file is unsafe: {}", .0.display())]
    UnsafeFile(PathBuf),
    #[error("ai-usage private directory is unsafe: {}", .0.display())]
    UnsafeDirectory(PathBuf),
    #[error("ai-usage config lock must not be a symlink: {}", .0.display())]
    LockIsLink(PathBuf),
    #[error("ai-usage config lock needs a file system with hard links: {}", .0.display())]
    NoHardLinks(PathBuf),
    /// Another writer kept the lock of the file for longer than any writer should.
    #[error("timed out waiting for ai-usage config lock: {}", .0.display())]
    LockTimeout(PathBuf),
    /// This writer took so long that another one took the lock over. Nothing was written.
    #[error("ai-usage config lock was lost before writing {}", .0.display())]
    LockLost(PathBuf),
    #[error("ai-usage config is not a regular file: {}", .0.display())]
    NotRegular(PathBuf),
    /// Somebody replaced the file while it was `moment`. What it says now may be read.
    #[error("History input changed while it was {moment}: {}", path.display())]
    Changed { path: PathBuf, moment: &'static str },
    #[error("History input exceeds its {maximum}-byte limit: {}", path.display())]
    TooLarge { path: PathBuf, maximum: u64 },
    #[error("The encoded data was not valid for encoding utf-8")]
    NotText,
    #[error(transparent)]
    Io(io::Error),
}

fn place(field: &str) -> String {
    if field.is_empty() {
        String::new()
    } else {
        format!(" at {field}")
    }
}

impl ConfigError {
    pub(crate) fn new(operation: Operation, path: &Path, fault: ConfigFault) -> Self {
        // The system refused to open a private file, or to read it.
        let is_unreadable =
            matches!(operation, Operation::ReadHome | Operation::ReadMachine) && matches!(fault, ConfigFault::Io(_));
        let is_of_the_text = matches!(
            fault,
            ConfigFault::Changed { .. } | ConfigFault::TooLarge { .. } | ConfigFault::NotText
        );
        let operation = if is_unreadable || is_of_the_text {
            Operation::ReadText
        } else {
            operation
        };
        Self {
            operation,
            path: path.to_path_buf(),
            fault,
        }
    }

    /// The file to repair.
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn operation(&self) -> Operation {
        self.operation
    }

    pub fn fault(&self) -> &ConfigFault {
        &self.fault
    }

    /// The system does not let this user read or write the file.
    pub fn is_forbidden(&self) -> bool {
        matches!(&self.fault, ConfigFault::Io(error) if Errno::from_io_error(error) == Some(Errno::ACCESS))
    }
}
