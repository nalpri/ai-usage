//! `sync.fleet` and `sync.setMachineLabel`.

use ai_usage_contract::number::Count;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::sync as contract;
use ai_usage_contract::text::Instant;
use ai_usage_control::command::Command;
use ai_usage_control::execution::Execution;
use ai_usage_control::output::Output;
use ai_usage_store::local_machine::local_machine;
use ai_usage_store::machine_fleet::{FleetMachine, machine_fleet};
use ai_usage_store::schema::USAGE_STORE_SCHEMA_VERSION;
use ai_usage_store::{StoreError, StoreErrorReason};
use tokio_util::sync::CancellationToken;

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;

impl Answer<contract::Fleet> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::Fleet>, Failure> {
        let read = self
            .read_served(|snapshot| {
                let machine = local_machine(snapshot)?;
                Ok((machine, machine_fleet(snapshot, contract::MAX_MACHINES)))
            })
            .await?;
        let (machine, fleet) = read.map_err(|error: StoreError| refusal_of(error.reason()))?;
        let fleet = fleet.map_err(|error| {
            // The application reads it all the same, and has no answer for it.
            if error.reason() == StoreErrorReason::Corrupt {
                return Failure::new(unavailable(), "the store holds a machine of another type");
            }
            refusal_of(error.reason()).into()
        })?;
        let answer = || {
            Some(contract::MachineFleet {
                current_machine: machine_of(machine.id, machine.label)?,
                machines: fleet.machines.into_iter().map(listed).collect::<Option<_>>()?,
                omitted_machines: Count::new(fleet.omitted)?,
                skipped: Count::new(fleet.skipped)?,
            })
        };
        let answer =
            answer().ok_or_else(|| Failure::new(unavailable(), "the store holds a machine that no answer can name"))?;
        Encoded::of(&answer)
    }
}

fn listed(machine: FleetMachine) -> Option<contract::FleetMachine> {
    Some(contract::FleetMachine {
        has_local_observed_rows: machine.is_observed_here,
        has_portable_rows: machine.is_imported,
        id: contract::MachineId::new(machine.id)?,
        label: contract::MachineLabel::new(machine.label)?,
        last_seen_at: Instant::parse(&machine.last_seen_at)?,
        newest_session_at: match machine.newest_session_at {
            Some(newest) => Some(Instant::parse(&newest)?),
            None => None,
        },
        session_count: Count::new(machine.session_count)?,
    })
}

fn machine_of(id: String, label: String) -> Option<contract::UsageMachine> {
    Some(contract::UsageMachine {
        id: contract::MachineId::new(id)?,
        label: contract::MachineLabel::new(label)?,
    })
}

fn refusal_of(reason: StoreErrorReason) -> Refusal {
    match reason {
        StoreErrorReason::MigrationFailure | StoreErrorReason::SchemaTooNew | StoreErrorReason::SchemaTooOld => {
            Refusal::of_operation::<contract::Fleet>(
                Family::IncompatibleStore,
                "Stored usage data is incompatible with this web application.",
                Some("incompatible-store"),
            )
        }
        StoreErrorReason::Busy
        | StoreErrorReason::Corrupt
        | StoreErrorReason::InvalidInput
        | StoreErrorReason::MachineUnavailable
        | StoreErrorReason::PreviewStale
        | StoreErrorReason::PreviewUnavailable
        | StoreErrorReason::RevisionExpired
        | StoreErrorReason::RevisionUnavailable
        | StoreErrorReason::SelfImport
        | StoreErrorReason::StorageFailure
        | StoreErrorReason::StoreMissing => unavailable(),
    }
}

fn unavailable() -> Refusal {
    Refusal::of_operation::<contract::Fleet>(
        Family::Unavailable,
        "Sync fleet data could not be read safely.",
        Some("sync-fleet-unavailable"),
    )
}

impl Answer<contract::SetMachineLabel> for Services {
    /// The engine owns the name, so the answer is the machine as it is after the command and never the name that was sent.
    async fn answer(
        &self,
        request: contract::MachineLabelRequest,
    ) -> Result<Encoded<contract::SetMachineLabel>, Failure> {
        let label = request.label.into_text();
        let renaming = Execution::new(
            Command::SetMachineLabel { label },
            USAGE_STORE_SCHEMA_VERSION.unsigned_abs(),
        );
        // Who leaves takes the command back: a dropped wait alone would leave it running.
        let is_left = CancellationToken::new();
        let _leaves = is_left.clone().drop_guard();
        let engine = self.engine.clone();
        let completed = tokio::spawn(async move { engine.complete(&renaming, &is_left).await })
            .await
            .map_err(|error| Failure::new(not_renamed(), error))?
            .map_err(|error| Failure::new(not_renamed(), error))?;
        let Output::Machine { machine } = completed.output else {
            return Err(Failure::new(
                not_renamed(),
                "the engine answered with something else than a machine",
            ));
        };
        let machine = machine_of(machine.id, machine.label)
            .ok_or_else(|| Failure::new(not_renamed(), "the engine names a machine that no answer can name"))?;
        Encoded::of(&contract::RenamedMachine { machine })
    }
}

fn not_renamed() -> Refusal {
    Refusal::of_operation::<contract::SetMachineLabel>(
        Family::EngineUnavailable,
        "The machine could not be renamed.",
        Some("machine-label-unavailable"),
    )
}
