//! Why a configuration file cannot be used. An error says where a file is wrong and never repeats a value of it.

use std::io;
use std::path::{Path, PathBuf};

/// A configuration file that cannot be read, used or replaced. Its text is the one the TypeScript application writes.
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
}

impl std::fmt::Display for Operation {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::ReadHome => "readAiUsageConfig",
            Self::ReadInstallation => "importAiUsageConfig",
            Self::ReadMachine => "readMachineConfig",
        })
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigFault {
    #[error("ai-usage config is not valid JSON")]
    NotJson,
    #[error("machine config is not valid JSON")]
    MachineNotJson,
    /// `field` is where the value stands, for whoever repairs the file.
    #[error("Invalid ai-usage config: {}", path.display())]
    Invalid { path: PathBuf, field: String },
    #[error("Invalid machine config: {}", .0.display())]
    InvalidMachine(PathBuf),
    /// Only the installation refuses it. The home file may hold settings of a later version.
    #[error("unknown field: {0}")]
    UnknownField(String),
    #[error("{0} may only be configured in the user home config")]
    HomeOnly(&'static str),
    #[error("ai-usage private authoritative file is unsafe: {}", .0.display())]
    UnsafeFile(PathBuf),
    #[error("the file exceeds {0} bytes")]
    TooLarge(u64),
    #[error("the file is not UTF-8 text")]
    NotText,
    #[error(transparent)]
    Io(io::Error),
}

impl ConfigError {
    pub(crate) fn new(operation: Operation, path: &Path, fault: ConfigFault) -> Self {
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

    pub fn fault(&self) -> &ConfigFault {
        &self.fault
    }
}
