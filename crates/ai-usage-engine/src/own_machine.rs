//! The machine this engine runs on. It keeps its identity, and the operator may give it another name.

use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::machine::Machine;
use ai_usage_domain::stored_row::RowMachine;
use ai_usage_platform::clock::Clock;
use ai_usage_store::StoreError;
use ai_usage_store_writer::StoreWriter;
use ai_usage_store_writer::rows::relabel::update_machine_label;

#[derive(Clone)]
pub(crate) struct OwnMachine(Arc<Mutex<Machine>>);

impl OwnMachine {
    pub(crate) fn new(machine: Machine) -> Self {
        Self(Arc::new(Mutex::new(machine)))
    }

    pub(crate) fn current(&self) -> Machine {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// As the rows of the store name it.
    pub(crate) fn of_rows(&self) -> RowMachine {
        of_rows(&self.current())
    }

    /// Records whose store it is, and gives the name of this machine to the rows that have another one: somebody may
    /// have changed the configuration while no engine ran.
    pub(crate) fn record(&self, writer: &mut StoreWriter, clock: &Clock) -> Result<(), StoreError> {
        update_machine_label(writer, &self.of_rows(), clock.now()).map(drop)
    }

    /// Gives this machine another name, in the store and in its configuration. When the configuration refuses, the store
    /// gets the name before back.
    ///
    /// It runs on the thread of the store, so every collection has one name or the other, and none comes between.
    pub(crate) fn rename(
        &self,
        label: &str,
        writer: &mut StoreWriter,
        files: &ConfigFiles,
        clock: &Clock,
    ) -> Result<Machine, NotRenamed> {
        let before = self.current();
        let renamed = RowMachine {
            id: before.id.clone(),
            label: label.to_owned(),
        };
        update_machine_label(writer, &renamed, clock.now())?;
        let machine = match files.rename_machine(&before, label, clock) {
            Ok(machine) => machine,
            Err(refused) => {
                let is_restored = update_machine_label(writer, &of_rows(&before), clock.now()).is_ok();
                return Err(if is_restored {
                    NotRenamed::Refused(refused)
                } else {
                    NotRenamed::HalfWay
                });
            }
        };
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone_from(&machine);
        Ok(machine)
    }
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum NotRenamed {
    #[error(transparent)]
    Refused(#[from] ConfigError),
    #[error(transparent)]
    Store(#[from] StoreError),
    /// The store has the new name and the configuration the one before.
    #[error("the store and the configuration name this machine differently")]
    HalfWay,
}

fn of_rows(machine: &Machine) -> RowMachine {
    RowMachine {
        id: machine.id.clone(),
        label: machine.label.clone(),
    }
}
