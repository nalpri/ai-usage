//! What the engine takes from the configuration of the operator, and what it writes there.

use std::convert::Infallible;

use ai_usage_config::catalogue::SourceId;
use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::machine::Machine;
use ai_usage_config::sections::source_policies::SourcePolicies;
use ai_usage_config::update::UpdateError;
use ai_usage_platform::clock::Clock;
use tokio::sync::Mutex;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ConfigurationError {
    #[error(transparent)]
    Refused(#[from] ConfigError),
    #[error("this engine cannot write that part of the configuration yet")]
    NotWritable,
    #[error("the configuration was not written to its end")]
    Unwritten,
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

/// Writes what commands change in the configuration.
pub(crate) struct ConfigurationWriter {
    clock: Clock,
    files: ConfigFiles,
    turn: Mutex<()>,
}

impl ConfigurationWriter {
    pub(crate) fn new(clock: Clock, files: ConfigFiles) -> Self {
        let turn = Mutex::default();
        Self { clock, files, turn }
    }

    /// Keeps whether a source is collected, then does what follows from it. Commands that change the same source beside
    /// each other are followed in the order in which they were kept.
    pub(crate) async fn keep_source_policy<T>(
        &self,
        source: SourceId,
        is_enabled: bool,
        follow: impl Future<Output = T>,
    ) -> Result<T, ConfigurationError> {
        let _turn = self.turn.lock().await;
        let (clock, files) = (self.clock, self.files.clone());
        let written = tokio::task::spawn_blocking(move || {
            files.update_home(&clock, |home| {
                home.set_source_enabled(source, is_enabled);
                Ok::<_, Infallible>(())
            })
        });
        match written.await {
            Ok(Ok(_)) => Ok(follow.await),
            Ok(Err(UpdateError::Config(error))) => Err(error.into()),
            Ok(Err(UpdateError::Refused(never))) => match never {},
            Err(_) => Err(ConfigurationError::Unwritten),
        }
    }

    /// Gives this machine another name. The rows of the store have the name too, and nothing gives them another one yet.
    #[expect(clippy::unused_self, reason = "it will write as the other one does")]
    pub(crate) fn write_machine_label(&self, _label: &str) -> Result<Machine, ConfigurationError> {
        Err(ConfigurationError::NotWritable)
    }
}
