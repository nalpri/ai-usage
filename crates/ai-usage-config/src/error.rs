//! Why a configuration file cannot be used. An error says where a file is wrong and never repeats a value of it.

use std::io;
use std::path::{Path, PathBuf};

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
    /// `field` is where the value stands, for whoever repairs the file. It is empty for the document itself.
    #[error("Invalid ai-usage config: {}{}", path.display(), place(field))]
    Invalid { path: PathBuf, field: String },
    #[error("Invalid machine config: {}{}", path.display(), place(field))]
    InvalidMachine { path: PathBuf, field: String },
    /// The installation is configured by a module, which this program never runs.
    #[error("{} is not read. Write it as ai-usage.config.json with: bun tools/export-config.ts", .0.display())]
    NotExported(PathBuf),
    /// Only the installation refuses it. The home file may hold settings of a later version.
    #[error("unknown field: {0}")]
    UnknownField(String),
    #[error("{0} may only be configured in the user home config")]
    HomeOnly(&'static str),
    #[error("ai-usage private authoritative file is unsafe: {}", .0.display())]
    UnsafeFile(PathBuf),
    #[error("ai-usage config is not a regular file: {}", .0.display())]
    NotRegular(PathBuf),
    #[error("ai-usage private authoritative file changed while it was read: {}", .0.display())]
    Changed(PathBuf),
    #[error("the file exceeds {0} bytes")]
    TooLarge(u64),
    #[error("the file is not UTF-8 text")]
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
