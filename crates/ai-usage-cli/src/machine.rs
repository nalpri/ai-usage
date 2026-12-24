//! `machine`: who this machine is in the reports.

pub(crate) mod arguments;

use ai_usage_control::command::Command;
use ai_usage_control::output::Output as Answer;
use ai_usage_store::local_machine::{LocalMachine, local_machine};
use ai_usage_store::{StoreError, StoreErrorReason};

use crate::error::CliError;
use crate::output::Output;
use crate::program::Program;
use arguments::MachineArguments;

/// The engine answered with something else than what the command gives.
#[derive(Debug, Eq, PartialEq, thiserror::Error)]
pub(crate) enum MachineError {
    #[error("Usage engine publication result is invalid.")]
    NoPublication,
    #[error("Machine label result is invalid.")]
    NoMachine,
}

impl Program<'_> {
    pub(crate) async fn machine(&self, arguments: MachineArguments, output: &Output) -> Result<(), CliError> {
        let LocalMachine { id, label } = match arguments {
            MachineArguments::Show => self.known_machine().await?,
            MachineArguments::Rename(label) => self.rename_machine(label).await?,
        };
        output.tell(format!("Machine: {label}\nID: {id}\n")).await;
        Ok(())
    }

    /// The machine as the store has it. An engine that never published here is asked to do so first.
    async fn known_machine(&self) -> Result<LocalMachine, CliError> {
        match self.read_store(local_machine).await {
            Err(CliError::Store(error)) if is_not_published(&error) => {}
            read => return read,
        }
        let Answer::Publication { .. } = self.engine().run(Command::Publish, self.cancelled).await? else {
            return Err(MachineError::NoPublication.into());
        };
        self.read_store(local_machine).await
    }

    async fn rename_machine(&self, label: String) -> Result<LocalMachine, CliError> {
        let renaming = Command::SetMachineLabel { label };
        let Answer::Machine { machine } = self.engine().run(renaming, self.cancelled).await? else {
            return Err(MachineError::NoMachine.into());
        };
        Ok(LocalMachine {
            id: machine.id,
            label: machine.label,
        })
    }
}

fn is_not_published(error: &StoreError) -> bool {
    matches!(
        error.reason(),
        StoreErrorReason::MachineUnavailable | StoreErrorReason::SchemaTooOld | StoreErrorReason::StoreMissing
    )
}
