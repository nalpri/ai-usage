//! What the engine takes from the configuration of the operator, and what it cannot write there yet.

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::machine::Machine;
use ai_usage_config::sections::source_policies::SourcePolicies;
use ai_usage_platform::clock::Clock;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ConfigurationError {
    #[error(transparent)]
    Refused(#[from] ConfigError),
    #[error("this engine cannot write the configuration yet")]
    NotWritable,
}

/// What does not change while the engine runs.
pub(crate) struct Configuration {
    pub(crate) machine: Machine,
    pub(crate) policies: SourcePolicies,
}

impl Configuration {
    /// Reads the configuration, and gives this machine its identity when it has none. It may wait for another program
    /// that writes there.
    pub(crate) fn read(files: &ConfigFiles, clock: &Clock) -> Result<Self, ConfigurationError> {
        Ok(Self {
            machine: files.ensure_machine(clock)?,
            policies: files.read_effective()?.source_policies,
        })
    }
}

/// Keeps whether a source is collected.
pub(crate) fn write_source_policy(_source: SourceId, _is_enabled: bool) -> Result<(), ConfigurationError> {
    Err(ConfigurationError::NotWritable)
}

/// Gives this machine another name.
pub(crate) fn write_machine_label(_label: &str) -> Result<Machine, ConfigurationError> {
    Err(ConfigurationError::NotWritable)
}
