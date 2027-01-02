//! A synthetic store for the browser suites, written by the functions that the engine writes its own with.
//!
//! The steps are done one after the other, and what each function answered is the answer to its step. One that is refused
//! ends the run: what the steps before it stored stays.

mod desktop;
mod pull_requests;
mod skills;

use std::path::PathBuf;

use ai_usage_config::files::ConfigFiles;
use ai_usage_config::paths::RuntimePaths;
use ai_usage_control::command::Command;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::stored_row::RowMachine;
use ai_usage_domain::usage_row::UsageRow;
use ai_usage_platform::clock::Clock;
use ai_usage_store::peer_bundle::PeerBundle;
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::{StoreError, StoreSnapshot};
use ai_usage_store_writer::delegations::{self, NewDelegationJob, NewEvaluation};
use ai_usage_store_writer::reviews::{self, NewReviewAttempt};
use ai_usage_store_writer::served::{Findings, PublishError, ReportSettings, publish};
use ai_usage_store_writer::{StoreWriter, desktop_sessions, merge, pull_requests as looks, quota, rows, work};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{ImportedItem, SeamError, batch_of};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WriteStore {
    db_path: PathBuf,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(
    tag = "step",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Step {
    /// Says whose store it is. Without it no report can be made.
    NameMachine {
        machine: Machine,
        updated_at: Timestamp,
    },
    /// Rows that this machine read.
    ImportRows {
        imported_at: Timestamp,
        machine: Machine,
        rows: Vec<Value>,
    },
    /// The file of another machine, previewed and confirmed at once.
    MergeBundle {
        bundle: Value,
        confirmed_at: Timestamp,
        local_machine: String,
    },
    /// A report of what the store holds by now, with the configuration of the home and the installation that the
    /// environment names, as for the engine.
    PublishReport {
        published_at: Timestamp,
    },
    ImportQuota {
        imported_at: Timestamp,
        items: Vec<ImportedItem>,
    },
    ImportSkills(skills::Pass),
    ImportPullRequests {
        observations: Vec<pull_requests::Observation>,
    },
    ImportDesktopSessions(desktop::Sweep),
    /// What a person asks of a task, as the browser sends it.
    ChangeTask {
        command: Value,
        machine_id: String,
        now: Instant,
    },
    RequestReview {
        attempt: NewReviewAttempt,
    },
    ChangeReview {
        attempt_id: String,
        change: reviews::Transition,
    },
    RequestDelegation {
        job: Box<NewDelegationJob>,
        limits: delegations::Limits,
    },
    ChangeDelegation {
        change: delegations::Transition,
        job_id: String,
    },
    EvaluateDelegation {
        evaluation: NewEvaluation,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Machine {
    id: String,
    label: String,
}

impl From<Machine> for RowMachine {
    fn from(Machine { id, label }: Machine) -> Self {
        Self { id, label }
    }
}

/// Why a step gave no answer.
#[derive(Debug, thiserror::Error)]
enum Stopped {
    /// The function refused what it was given.
    #[error("UsageStoreError: {0}")]
    Refused(#[from] StoreError),
    /// The function was not reached.
    #[error(transparent)]
    Unreached(#[from] SeamError),
}

pub(crate) fn write_store(WriteStore { db_path, steps }: WriteStore, clock: &Clock) -> Result<Value, SeamError> {
    let mut answers = Vec::with_capacity(steps.len());
    let mut store = match StoreWriter::open(&db_path, clock) {
        Ok(store) => store,
        Err(error) => return Ok(json!({ "failure": Stopped::from(error).to_string() })),
    };
    for step in steps {
        match step.carry_out(&mut store) {
            Ok(answer) => answers.push(answer),
            Err(Stopped::Unreached(error)) => return Err(error),
            Err(refused @ Stopped::Refused(_)) => {
                return Ok(json!({ "failure": refused.to_string(), "step": answers.len() }));
            }
        }
    }
    Ok(json!({ "answers": answers }))
}

impl Step {
    fn carry_out(self, store: &mut StoreWriter) -> Result<Value, Stopped> {
        match self {
            Self::NameMachine { machine, updated_at } => {
                let named = rows::relabel::update_machine_label(store, &machine.into(), updated_at)?;
                Ok(json!({ "changed": named.is_changed }))
            }
            Self::ImportRows {
                imported_at,
                machine,
                rows,
            } => {
                let rows = rows.iter().map(|row| UsageRow::from_stored(&row.to_string()));
                let rows = rows.collect::<Result<_, _>>().map_err(SeamError::from)?;
                let import = rows::import::import_batch(store, &machine.into(), rows, imported_at)?;
                Ok(json!({ "inserted": import.inserted, "unchanged": import.unchanged, "updated": import.updated }))
            }
            Self::MergeBundle {
                bundle,
                confirmed_at,
                local_machine,
            } => merge_bundle(store, &bundle, &local_machine, confirmed_at),
            Self::PublishReport { published_at } => publish_report(store, published_at),
            Self::ImportQuota { imported_at, items } => {
                let import = quota::import_batch(store, &batch_of(items, imported_at))?;
                Ok(json!({ "inserted": import.inserted, "unchanged": import.unchanged }))
            }
            Self::ImportSkills(pass) => Ok(json!({ "changed": pass.record(store)? })),
            Self::ImportPullRequests { observations } => {
                let observations: Vec<_> = observations
                    .into_iter()
                    .map(TryInto::try_into)
                    .collect::<Result<_, _>>()?;
                looks::import_looks(store, &observations)?;
                Ok(json!({ "stored": observations.len() }))
            }
            Self::ImportDesktopSessions(sweep) => {
                let (machine_id, sessions, coverage, collected_at) = sweep.read()?;
                desktop_sessions::import_sweep(store, &machine_id, (&sessions, &coverage), collected_at)?;
                Ok(json!({ "stored": sessions.len() }))
            }
            Self::ChangeTask {
                command,
                machine_id,
                now,
            } => {
                let asked = Command::read_from_web(&json!({ "command": "work-thread", "input": command }));
                let Command::WorkThread { input } = asked.map_err(|error| SeamError::Step(error.to_string()))? else {
                    return Err(SeamError::Step("the command is about no task".to_owned()).into());
                };
                written(&work::carry_out(store, &machine_id, &input, now)?)
            }
            Self::RequestReview { attempt } => written(&reviews::request_review_attempt(store, &attempt)?),
            Self::ChangeReview { attempt_id, change } => {
                Ok(reviews::transition_review_attempt(store, &attempt_id, &change)?)
            }
            Self::RequestDelegation { job, limits } => {
                written(&delegations::request_delegation_job(store, &job, limits)?)
            }
            Self::ChangeDelegation { change, job_id } => {
                Ok(delegations::transition_delegation_job(store, &job_id, &change)?)
            }
            Self::EvaluateDelegation { evaluation } => {
                Ok(delegations::record_delegation_evaluation(store, &evaluation)?)
            }
        }
    }
}

fn written(answer: &impl Serialize) -> Result<Value, Stopped> {
    Ok(serde_json::to_value(answer).map_err(SeamError::from)?)
}

fn merge_bundle(
    store: &mut StoreWriter,
    bundle: &Value,
    local_machine: &str,
    now: Timestamp,
) -> Result<Value, Stopped> {
    let order = TextOrder::new().map_err(|error| SeamError::Step(error.to_string()))?;
    let bundle = PeerBundle::read(&bundle.to_string(), &order).map_err(|error| SeamError::Step(error.to_string()))?;
    let database = store.path().to_path_buf();
    let preview = merge::preview(&StoreSnapshot::open(&database)?, &bundle, local_machine, now)?;
    let counts = merge::confirm(
        store,
        &database,
        &bundle,
        local_machine,
        &preview.confirmation_token,
        now,
    )?;
    Ok(json!({ "inserted": counts.inserted }))
}

fn publish_report(store: &mut StoreWriter, now: Timestamp) -> Result<Value, Stopped> {
    let paths = RuntimePaths::from_environment(None).map_err(|error| SeamError::Step(error.to_string()))?;
    let files = ConfigFiles::of(&paths);
    let read_settings = || files.read_effective().map(|config| ReportSettings::of(&config));
    match publish(store, read_settings, now, &mut Findings::default()) {
        Ok(publication) => Ok(json!({ "revision": publication.revision, "rowCount": publication.row_count })),
        Err(PublishError::Settings(error)) => Err(SeamError::Step(error.to_string()).into()),
        Err(PublishError::Store(error)) => Err(error.into()),
    }
}
