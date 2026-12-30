//! `workRouting.context`, and what the answers about reviews, delegations and open work have in common.

pub(crate) mod qualify;

use std::error::Error;

use ai_usage_config::config::Config;
use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_contract::bounds;
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;
use ai_usage_contract::work_routing as contract;
use ai_usage_domain::executor::{ExecutorHarness, ExecutorObservation};
use ai_usage_domain::instant::Instant;
use ai_usage_platform::event_log::Cause;
use ai_usage_store::executors::{self, LatestObservations};
use ai_usage_store::native_sessions::NativeSession;
use ai_usage_store::{StoreError, StoreErrorReason};
use ai_usage_work::delegation::settings::Settings;
use ai_usage_work::issues::{Here, Issue};
use ai_usage_work::routing::declarations::Declaration;
use ai_usage_work::routing::review_targets::ReviewTarget;
use jiff::tz::TimeZone;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::operation::{Answer, Encoded, Failure};
use crate::output::tell_failure;
use crate::services::Services;

impl Answer<contract::Context> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::Context>, Failure> {
        let declared = self.declared().await?.map_err(|_| unread())?;
        let machine = declared.machine_id.clone();
        let zone = self.zone.clone();
        let read = self
            .read_served(move |snapshot| executors::latest_observations(snapshot, machine.as_deref(), &zone))
            .await?;
        let latest = match read {
            Err(error) if error.reason() == StoreErrorReason::StoreMissing => LatestObservations::default(),
            read => read.map_err(|error| Failure::new(unread(), Named::store(error)))?,
        };
        let context = context_of(&declared, &latest, self.clock.now().into());
        fitting(context, |unfit| Failure::new(unread(), unfit))
    }
}

fn context_of(declared: &Declared, latest: &LatestObservations, now: Instant) -> Value {
    let told = |issues: &[Issue]| -> Vec<String> {
        issues
            .iter()
            .map(|issue| format!("{}: {}", issue.path, issue.reason))
            .collect()
    };
    json!({
        "configPath": declared.config_path,
        "declarationErrors": told(&declared.executor_issues),
        "declarations": declared.executors(),
        "executorObservations": latest.observations.iter().map(observation_of).collect::<Vec<_>>(),
        "generatedAt": now,
        "machineId": declared.machine_id,
        "observationRead": { "skipped": latest.skipped, "truncated": latest.truncated },
        "reviewTargetErrors": told(&declared.review_target_issues),
        "reviewTargets": declared.review_targets,
    })
}

fn observation_of(seen: &ExecutorObservation) -> Value {
    let mut told = json!({
        "authEvidence": seen.auth_evidence,
        "authMethod": seen.auth_method,
        "authState": seen.auth_state.as_str(),
        "binaryPath": seen.binary_path,
        "harness": seen.harness,
        "machineId": seen.machine_id,
        "observedAt": seen.observed_at,
        "outcome": seen.outcome.as_str(),
        "version": seen.version,
    });
    if let Some(account) = &seen.account_fingerprint {
        told["accountFingerprint"] = json!(account);
    }
    told
}

fn unread() -> Refusal {
    Refusal::of_operation::<contract::Context>(
        Family::Unavailable,
        "Review routing context could not be read safely.",
        Some("work-routing-context-unavailable"),
    )
}

/// What the settings say of the accounts, of the checkouts and of the delegations. The engine may have written the file
/// since the last request, so it is read for each. What is wrong in it is left out, and told in the issues.
pub(crate) struct Declared {
    pub(crate) config_path: String,
    /// `None` before the engine gave the machine an identity.
    pub(crate) machine_id: Option<String>,
    pub(crate) executors: Vec<Declaration>,
    pub(crate) executor_issues: Vec<Issue>,
    pub(crate) review_targets: Vec<ReviewTarget>,
    pub(crate) review_target_issues: Vec<Issue>,
    pub(crate) policy: Settings,
    pub(crate) policy_issues: Vec<Issue>,
    pub(crate) config: Config,
}

impl Declared {
    fn read(files: &ConfigFiles, zone: &TimeZone) -> Result<Self, ConfigError> {
        let config = files.read_home()?;
        let machine_id = files.read_machine()?.map(|machine| machine.id);
        let here = Here {
            machine: machine_id.as_deref(),
            zone,
        };
        let routing = config.routing.as_ref();
        let accounts = routing.map_or(&[][..], |routing| &routing.executors);
        let targets = routing.and_then(|routing| routing.review_targets.as_deref());
        let (executors, executor_issues) = Declaration::read_all(accounts, here);
        let (review_targets, review_target_issues) = ReviewTarget::read_all(targets.unwrap_or_default());
        let (policy, policy_issues) = Settings::read(config.delegation.as_ref(), here);
        Ok(Self {
            config_path: files.home_config().to_string_lossy().into_owned(),
            executors,
            executor_issues,
            review_targets,
            review_target_issues,
            policy,
            policy_issues,
            machine_id,
            config,
        })
    }

    /// The accounts, with what holds for them when nothing is said.
    pub(crate) fn executors(&self) -> Vec<Value> {
        self.executors.iter().map(Declaration::to_value).collect()
    }
}

impl Services {
    pub(crate) async fn declared(&self) -> Result<Result<Declared, ConfigError>, Failure> {
        let files = self.configuration.clone();
        let zone = self.zone.clone();
        tokio::task::spawn_blocking(move || Declared::read(&files, &zone))
            .await
            .map_err(|error| Failure::new(Refusal::not_run(), error))
    }
}

/// The session that a client opened for a review or for a delegation, as the store has it. `None` for one that opened none.
pub(crate) fn native_session<'a>(started: &'a Value, machine: &'a str) -> Option<NativeSession<'a>> {
    Some(NativeSession {
        harness: ExecutorHarness::parse(started["executorHarness"].as_str()?)?,
        id: started["nativeSessionId"].as_str()?,
        machine,
    })
}

/// What a page is told of a store that this version cannot read. `None` for any other failure.
pub(crate) fn incompatibility(error: &StoreError) -> Option<&'static str> {
    match error.reason() {
        StoreErrorReason::SchemaTooOld => Some(
            "The usage store has not been upgraded for this version yet; the engine upgrades it when it next starts.",
        ),
        StoreErrorReason::Corrupt | StoreErrorReason::SchemaTooNew => {
            Some("The usage store is not compatible with this version of the application.")
        }
        StoreErrorReason::Busy
        | StoreErrorReason::InvalidInput
        | StoreErrorReason::MachineUnavailable
        | StoreErrorReason::MigrationFailure
        | StoreErrorReason::PreviewStale
        | StoreErrorReason::PreviewUnavailable
        | StoreErrorReason::RevisionExpired
        | StoreErrorReason::RevisionUnavailable
        | StoreErrorReason::SelfImport
        | StoreErrorReason::StorageFailure
        | StoreErrorReason::StoreMissing => None,
    }
}

/// Writes what was read, unless the contract does not allow it: then the page is told what `refused` makes of that. The
/// output of the server names the member that is too long, and never anything that is in the store or in the settings.
pub(crate) fn fitting<O>(answer: Value, refused: impl Fn(Unfit) -> Failure) -> Result<Encoded<O>, Failure>
where
    O: Operation,
    O::Answer: DeserializeOwned,
{
    let told = |cause: &str| {
        tell_failure(O::ID, cause);
        refused(Unfit)
    };
    let answer: O::Answer =
        serde_json::from_value(answer).map_err(|_| told("something that was read is not what the contract allows"))?;
    bounds::check(&answer).map_err(|unbound| told(&unbound.to_string()))?;
    Encoded::of(&answer)
}

/// What was read is not what the contract allows.
#[derive(Debug, thiserror::Error)]
#[error("the answer does not fit its contract")]
pub(crate) struct Unfit;

/// An error, with the name that the log of events has for it.
#[derive(Debug, thiserror::Error)]
#[error("{error}")]
pub(crate) struct Named {
    cause: Cause,
    #[source]
    error: Box<dyn Error + Send + Sync>,
}

impl Named {
    pub(crate) fn new(cause: Cause, error: impl Into<Box<dyn Error + Send + Sync>>) -> Self {
        Self {
            cause,
            error: error.into(),
        }
    }

    /// A failure of the store that the page is told nothing more of.
    pub(crate) fn store(error: StoreError) -> Self {
        let cause = Cause::new("UsageStoreError")
            .with_code(error.reason().as_str())
            .with_operation(error.operation());
        Self::new(cause, error)
    }

    pub(crate) const fn cause(&self) -> Cause {
        self.cause
    }
}
