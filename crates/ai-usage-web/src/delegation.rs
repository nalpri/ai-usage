//! `delegation.settings` and `delegation.jobs`, and the commands about delegations.

mod commands;

use std::sync::Arc;

use ai_usage_contract::answer::to_json;
use ai_usage_contract::delegation::{self as contract, JobQuery};
use ai_usage_contract::operation::Operation;
use ai_usage_contract::refusal::{Family, Refusal};
use ai_usage_contract::request::EmptyRequest;
use ai_usage_domain::executor::ExecutorObservation;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::review::JobState;
use ai_usage_store::delegations::{
    self, CatalogEntry, query_delegation_catalog_tally, query_delegation_evaluations, query_delegation_jobs,
    query_delegation_model_tally,
};
use ai_usage_store::quota_read::{self, QuotaFilter};
use ai_usage_store::{StoreError, StoreErrorReason, StoreSnapshot, executors, native_sessions};
use ai_usage_work::delegation::route_status::route_statuses;
use ai_usage_work::delegation::settings::{catalog_revision, policy_revision};
use ai_usage_work::delegation::view::{ViewError, project};
use ai_usage_work::issues::Issue;
use ai_usage_work::routing::candidates::Known;
use jiff::tz::TimeZone;
use serde_json::{Value, json};

use crate::operation::{Answer, Encoded, Failure};
use crate::services::Services;
use crate::work_routing::{Declared, Named, fitting, incompatibility, native_session};

/// How many delegations an answer has when nobody says it.
const DEFAULT_LIMIT: u32 = 20;
/// The most JSON that the delegations of one answer have together.
const MAX_JOBS_BYTES: usize = 512 * 1024;
/// The most entries of the settings that an answer says something wrong of, for each list.
const MAX_ISSUES: usize = 256;
/// The most models that delegations asked for.
const MAX_OBSERVED_MODELS: usize = 50;

const LIVE: [JobState; 3] = [JobState::Requested, JobState::Starting, JobState::Running];

impl Answer<contract::Settings> for Services {
    async fn answer(&self, _request: EmptyRequest) -> Result<Encoded<contract::Settings>, Failure> {
        let declared = self.declared().await?.map_err(|_| unread_settings())?;
        let declared = Arc::new(declared);
        let asked = Arc::clone(&declared);
        let (clock, zone) = (self.clock, self.zone.clone());
        let read = self.read_served(move |snapshot| {
            let seen = Seen::read(snapshot, asked.machine_id.as_deref(), &zone)?;
            // Only what is said of the delegations is sorted before the page is told that it is missing.
            Ok(match Tallies::read(snapshot, &asked) {
                // What was seen is as old as it is once it is read. The read may have waited for its turn.
                Ok(tallies) => settings_of(&asked, &seen, &tallies, clock.now().into()),
                Err(error) => Err(unread_jobs::<contract::Settings>(&error)),
            })
        });
        let read: Result<_, StoreError> = read.await?;
        match read {
            Err(error) if error.reason() == StoreErrorReason::StoreMissing => {
                settings_of(&declared, &Seen::default(), &Tallies::default(), clock.now().into())
            }
            read => read.map_err(|error| Failure::new(unread_settings(), Named::store(error)))?,
        }
    }
}

/// What was last seen of the clients and of the limits. Nothing, before the machine has a store.
#[derive(Default)]
struct Seen {
    executors: Vec<ExecutorObservation>,
    quotas: Vec<ProviderStatus>,
}

impl Seen {
    fn read(snapshot: &StoreSnapshot, machine: Option<&str>, zone: &TimeZone) -> Result<Self, StoreError> {
        let of_machine = QuotaFilter {
            machine_id: machine,
            provider_key: None,
        };
        Ok(Self {
            executors: executors::latest_observations(snapshot, machine, zone)?.observations,
            quotas: quota_read::latest_observations(snapshot, of_machine, zone)?
                .observations
                .into_iter()
                .map(|stored| ProviderStatus::of_latest(stored.observation, &stored.last_observed_at, zone))
                .collect(),
        })
    }
}

/// How many delegations asked for each model, and ran it. None, before the machine has a store.
#[derive(Default)]
struct Tallies {
    /// `null` for none.
    asked: Value,
    /// In the order of the models that are declared.
    declared: Vec<Option<Value>>,
}

impl Tallies {
    fn read(snapshot: &StoreSnapshot, declared: &Declared) -> Result<Self, StoreError> {
        let entries: Vec<CatalogEntry> = declared
            .policy
            .models
            .iter()
            .map(|model| CatalogEntry {
                alias: model.alias.clone(),
                harnesses: model
                    .harnesses
                    .iter()
                    .map(|harness| harness.as_str().to_owned())
                    .collect(),
                native_id: model.native_id.clone(),
            })
            .collect();
        Ok(Self {
            asked: query_delegation_model_tally(snapshot)?,
            declared: query_delegation_catalog_tally(snapshot, &entries)?,
        })
    }
}

/// The settings hold more than what is told here, and none of the rest leaves.
fn settings_of(
    declared: &Declared,
    seen: &Seen,
    tallies: &Tallies,
    now: Instant,
) -> Result<Encoded<contract::Settings>, Failure> {
    let first = |issues: &[Issue]| json!(issues.iter().take(MAX_ISSUES).collect::<Vec<_>>());
    let accounts = declared
        .config
        .github
        .as_ref()
        .and_then(|github| github.accounts.as_ref());
    let accounts: Vec<Value> = accounts
        .into_iter()
        .flatten()
        .map(|account| json!({ "ghUser": account.gh_user, "owner": account.owner }))
        .collect();
    let policy = &declared.policy;
    let models: Vec<Value> = policy
        .models
        .iter()
        .enumerate()
        .map(|(index, entry)| json!({ "entry": entry, "observed": tallies.declared.get(index) }))
        .collect();
    let asked = tallies.asked["rows"].as_array().map_or(&[][..], Vec::as_slice);
    let (told, untold) = asked.split_at(asked.len().min(MAX_OBSERVED_MODELS));
    let count = |member: &str| tallies.asked[member].as_u64().unwrap_or_default();
    let omitted = count("omitted") + count("skipped") + u64::try_from(untold.len()).unwrap_or_default();
    let routes = route_statuses(
        Known {
            declarations: &declared.executors,
            executors: &seen.executors,
            now,
            quotas: &seen.quotas,
        },
        &policy.routes,
    );
    let answer = json!({
        "catalogRevision": catalog_revision(declared.config.delegation.as_ref()),
        "configPath": declared.config_path,
        "delegation": { "config": policy, "issues": first(&declared.policy_issues) },
        "executors": { "declarations": declared.executors(), "issues": first(&declared.executor_issues) },
        "githubAccounts": accounts,
        "harnesses": harnesses(),
        "machineId": declared.machine_id,
        "models": models,
        "observedModels": told,
        "omittedObservedModels": omitted,
        "reviewTargets": { "issues": first(&declared.review_target_issues), "targets": declared.review_targets },
        "revision": policy_revision(declared.config.document()),
        "routes": routes,
    });
    fitting(answer, |unfit| Failure::new(unread_settings(), unfit))
}

/// What this version does with each client it knows. Any client that speaks MCP can hand work over.
fn harnesses() -> Vec<Value> {
    let known = [
        (
            "claude-code",
            "supported",
            "read-only enforced by harness controls: tools Read, Grep and Glob only, safe mode, plan mode, no settings \
             sources, no MCP servers, no web",
        ),
        (
            "codex",
            "supported",
            "read-only enforced by harness controls: sandbox read-only, approvals never, no MCP servers, no web search",
        ),
        (
            "opencode",
            "not-supported",
            "no per-invocation read-only mode in this version",
        ),
        (
            "cursor",
            "not-supported",
            "no per-invocation read-only mode in this version",
        ),
    ];
    known
        .iter()
        .map(|(harness, executor, reason)| {
            json!({ "caller": "any MCP client", "executor": executor, "harness": harness, "reason": reason })
        })
        .collect()
}

fn unread_settings() -> Refusal {
    Refusal::of_operation::<contract::Settings>(
        Family::Unavailable,
        "Delegation settings could not be read safely.",
        Some("delegation-settings-unavailable"),
    )
}

impl Answer<contract::Jobs> for Services {
    async fn answer(&self, request: JobQuery) -> Result<Encoded<contract::Jobs>, Failure> {
        let clock = self.clock;
        let states: &[JobState] = if request.live_only == Some(true) { &LIVE } else { &[] };
        let query = delegations::Query {
            limit: usize::try_from(request.limit.unwrap_or(DEFAULT_LIMIT)).ok(),
            states: states.iter().map(|state| state.as_str().to_owned()).collect(),
            ..delegations::Query::default()
        };
        let read = self.read_served(move |snapshot| {
            let page = query_delegation_jobs(snapshot, &query)?;
            let ids: Vec<&str> = page.jobs.iter().filter_map(|job| job["jobId"].as_str()).collect();
            let said = query_delegation_evaluations(snapshot, &ids)?;
            let sessions: Vec<_> = page
                .jobs
                .iter()
                .map(|job| native_session(job, job["machineId"].as_str()?))
                .collect();
            let rows = native_sessions::row_ids(snapshot, &sessions)?;
            Ok(views(&page.jobs, &rows, &said.evaluations, clock.now().into())
                .map_err(|error| Failure::new(refused_jobs(), error))
                .and_then(|views| jobs_of(views, page.skipped + said.skipped)))
        });
        let read: Result<_, StoreError> = read.await?;
        match read {
            Err(error) if error.reason() == StoreErrorReason::StoreMissing => jobs_of(Vec::new(), 0),
            read => read.map_err(|error| unread_jobs::<contract::Jobs>(&error))?,
        }
    }
}

/// Each delegation as a page has it, with the row of the report for the session of its client. That row counts against the
/// length of the view.
fn views(jobs: &[Value], rows: &[Option<String>], said: &[Value], now: Instant) -> Result<Vec<Value>, ViewError> {
    jobs.iter()
        .zip(rows)
        .map(|(job, row)| {
            let row = json!(row);
            let reserved = format!(r#","nativeSessionRowId":{row}"#).len();
            let mut view = project(job, said, now, i64::try_from(reserved).unwrap_or(i64::MAX))?;
            view["nativeSessionRowId"] = row;
            Ok(view)
        })
        .collect()
}

/// The first views, which are those of the last delegations, for as long as there is room. The others are counted.
fn jobs_of(mut views: Vec<Value>, skipped: usize) -> Result<Encoded<contract::Jobs>, Failure> {
    let mut room = MAX_JOBS_BYTES - "[]".len();
    let fitting_views = views.iter().take_while(|view| {
        // A comma comes with each.
        let left = to_json(view, room)
            .ok()
            .and_then(|json| room.checked_sub(json.len() + 1));
        room = left.unwrap_or(0);
        left.is_some()
    });
    let kept = fitting_views.count();
    let omitted = views.len() - kept;
    views.truncate(kept);
    let answer = json!({ "jobs": views, "omitted": omitted, "skipped": skipped });
    fitting(answer, |unfit| Failure::new(refused_jobs(), unfit))
}

fn refused_jobs() -> Refusal {
    Refusal::of_operation::<contract::Jobs>(
        Family::Unavailable,
        "Delegation jobs could not be read safely.",
        Some("delegation-jobs-unavailable"),
    )
}

/// What a page is told when the store does not give the delegations.
fn unread_jobs<O: Operation>(error: &StoreError) -> Failure {
    let refusal = match incompatibility(error) {
        Some(message) => Refusal::of_operation::<O>(Family::IncompatibleStore, message, Some("incompatible-store")),
        None => Refusal::of_operation::<O>(
            Family::Unavailable,
            "Delegation jobs could not be read from the usage store.",
            Some("usage-store-unavailable"),
        ),
    };
    refusal.into()
}
