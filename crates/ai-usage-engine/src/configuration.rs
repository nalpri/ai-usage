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

use crate::own_machine::{NotRenamed, OwnMachine};
use crate::store::{Store, WriteError};

#[derive(Debug, thiserror::Error)]
pub(crate) enum ConfigurationError {
    #[error(transparent)]
    Refused(#[from] ConfigError),
    #[error(transparent)]
    NameRefused(ConfigError),
    /// What the store holds has to follow the configuration, and could not.
    #[error(transparent)]
    Store(#[from] WriteError),
    #[error("the configuration was not written to its end")]
    Unwritten,
    /// The store and the configuration say different things, and nothing is written any more.
    #[error("the store does not follow the configuration")]
    Inconsistent,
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

    /// Gives this machine another name, here and on the rows of the store. The store waits meanwhile, also for another
    /// program that writes the configuration.
    pub(crate) async fn rename_machine(
        &self,
        machine: &OwnMachine,
        label: &str,
        store: &Store,
    ) -> Result<Machine, ConfigurationError> {
        let (clock, files) = (self.clock, self.files.clone());
        let (machine, label) = (machine.clone(), label.to_owned());
        let own_store = store.clone();
        let renamed = store.write(move |writer| match machine.rename(&label, writer, &files, &clock) {
            Ok(machine) => Ok(Ok(machine)),
            Err(NotRenamed::Store(error)) => Err(error),
            Err(NotRenamed::Refused(refused)) => Ok(Err(ConfigurationError::NameRefused(refused))),
            Err(NotRenamed::HalfWay) => {
                // Before anything that waits for the store has its turn.
                own_store.refuse_writes();
                Ok(Err(ConfigurationError::Inconsistent))
            }
        });
        renamed.await?
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;

    use rusqlite::Connection;

    use super::*;

    /// Nothing that waits for the store may write between the failure and the end of the schedule.
    #[tokio::test]
    async fn a_name_that_can_be_put_neither_forward_nor_back_closes_the_store() {
        let place = tempfile::tempdir().unwrap();
        let database = place.path().join("store/usage.sqlite");
        let clock = Clock::frozen("2026-07-15T10:00:00Z".parse().unwrap());
        let files = ConfigFiles::new(place.path(), place.path());
        let machine = OwnMachine::new(files.ensure_machine(&clock).unwrap());
        let store = Store::open(database.clone(), clock).await.unwrap();
        let own = machine.clone();
        store.write(move |writer| own.record(writer, &clock)).await.unwrap();
        let writer = ConfigurationWriter::new(clock, files.clone());

        // Nothing is written through a link.
        let elsewhere = place.path().join("machine.json");
        fs::rename(files.machine_file(), &elsewhere).unwrap();
        symlink(&elsewhere, files.machine_file()).unwrap();
        let refused = writer.rename_machine(&machine, "Desk", &store).await;
        assert!(
            matches!(refused, Err(ConfigurationError::NameRefused(_))),
            "{refused:?}"
        );
        store.write(|_| Ok(())).await.unwrap();

        let kept = "CREATE TRIGGER kept BEFORE UPDATE ON usage_local_machine WHEN OLD.machine_label = 'Desk'
                    BEGIN SELECT RAISE(ABORT, 'kept'); END";
        Connection::open(&database).unwrap().execute_batch(kept).unwrap();
        let half_way = writer.rename_machine(&machine, "Desk", &store).await;
        assert!(
            matches!(half_way, Err(ConfigurationError::Inconsistent)),
            "{half_way:?}"
        );
        assert_ne!(machine.current().label, "Desk");
        assert!(matches!(store.write(|_| Ok(())).await, Err(WriteError::Closed)));
        assert!(matches!(store.close().await, Err(WriteError::Closed)));
    }
}
