//! The policy that delegated jobs and the reviews of sessions have in common. A review is judged as the delegation that it
//! would have been: the commit that is checked out, handed to that route. What keeps a job from a route keeps a review
//! from it, and both hold the same places.
//!
//! What a decision rests on is read here, at one moment: the settings, the store, the checkout and its commits. The
//! decision itself is `ai_usage_work::delegation::qualification`.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};

use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::sections::github::GithubAccount;
use ai_usage_control::command::QualificationPurpose;
use ai_usage_domain::delegation::{FactProvenance, FrozenBase};
use ai_usage_domain::executor::{ExecutorHarness, ExecutorObservation};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::review::{JobRefusal, JobState, ReleaseEvidence};
use ai_usage_domain::text::{is_blank, is_longer};
use ai_usage_platform::clock::Clock;
use ai_usage_platform::process::environment::Environment;
use ai_usage_platform::time_zone;
use ai_usage_sources::reviews::{self as clients, FrozenRevision, ProcessScan, Revision};
use ai_usage_store::delegations::{self as jobs, count_delegation_retry_chain, query_delegation_jobs};
use ai_usage_store::executors::{account_changes, observation_history};
use ai_usage_store::quota_read::{QuotaFilter, latest_observations};
use ai_usage_store::reviews::reservations::{
    Check, Family, Holder, Pool, Target, check_review_reservations, count_review_reservations_by_pool,
    describe_review_reservation, query_review_reservations,
};
use ai_usage_store::{StoreError, StoreSnapshot};
use ai_usage_store_writer::delegations::release_delegation_job_reservation;
use ai_usage_work::delegation::qualification::{
    AccountChange, Asked, Checkout, Controls, Qualification, Question, Refusal, Reservations, Route, TargetReservation,
};
use ai_usage_work::delegation::request::{ACTION, Request, Scope};
use ai_usage_work::delegation::revision::FrozenScope;
use ai_usage_work::delegation::rules::{CheckoutFacts, Fact};
use ai_usage_work::delegation::settings::{Settings, catalog_revision, policy_revision};
use ai_usage_work::issues::Here;
use ai_usage_work::routing::candidates::Known;
use ai_usage_work::routing::declarations::Declaration;
use ai_usage_work::routing::review_targets::ReviewTarget;
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::commands::CommandFailure;
use crate::events;
use crate::own_machine::OwnMachine;
use crate::runs::Runs;
use crate::store::{Store, WriteError};

/// Jobs that are read for one decision. The store itself looks at all of them before it lets one hold a place.
pub(super) const MAX_JOBS: usize = jobs::MAX_LIST_LIMIT;
/// Of the id of a machine, in UTF-16 units.
const MAX_ID: usize = 512;
/// Of the processes that a sentence names.
const MAX_NAMED: usize = 4;

/// Where clients are started that review something, and what they work with.
pub(crate) struct Host {
    pub(crate) clock: Clock,
    pub(crate) environment: Environment,
    pub(crate) files: ConfigFiles,
    /// The jobs that this engine follows.
    pub(crate) jobs: Runs,
    pub(crate) machine: OwnMachine,
    /// Where it is said what became of a review or a job.
    pub(crate) report: Report,
    pub(crate) store: Store,
}

/// Takes one line. None holds a word of a request or of an agent.
pub(crate) type Report = Box<dyn Fn(fmt::Arguments<'_>) + Send + Sync>;

/// What a client is held to by the way in which it is started, and what that does not cover.
const fn controls(harness: ExecutorHarness) -> Controls {
    match harness {
        ExecutorHarness::ClaudeCode => Controls {
            controls: &[
                "tools limited to Read, Grep and Glob",
                "no user, project or local settings (no hooks)",
                "safe mode (no plugins, skills, CLAUDE.md or MCP servers)",
                "plan permission mode",
                "no MCP servers",
            ],
            limits: &[
                "managed policy settings cannot be excluded",
                "turn cap not qualifiable from --help",
                "the harness writes its own session log",
                "reads are not confined to the checkout",
            ],
        },
        ExecutorHarness::Codex => Controls {
            controls: &[
                "Codex sandbox read-only",
                "approvals never",
                "user config and exec rules ignored",
                "no MCP servers",
                "web search disabled",
                "hooks and multi-agent disabled",
                "refuses a checkout carrying .codex/config.toml",
                "project instruction files (AGENTS.md) not loaded",
            ],
            limits: &[
                "-c overrides are not validated by the CLI",
                "no turn cap (the deadline bounds the run)",
                "account identity not observable",
                "the harness writes its own session log",
                "reads are not confined to the checkout",
            ],
        },
    }
}

/// What the home file says of who may review, and where. What is wrong in it allows nothing.
pub(crate) struct Rules {
    accounts: Vec<GithubAccount>,
    pub(super) catalog_revision: String,
    pub(crate) declarations: Vec<Declaration>,
    pub(super) policy_revision: String,
    settings: Settings,
    /// The checkouts that may be reviewed, with everything below them.
    pub(crate) targets: Vec<ReviewTarget>,
}

impl Rules {
    /// What does not name its machine is about the one that the files name by now, and about none when they name none. The
    /// engine goes on as the machine that it began as, so nothing of another one lets it review.
    fn read(files: &ConfigFiles) -> Result<Self, ConfigError> {
        let home = files.read_home()?;
        let machine = files.read_machine()?;
        let zone = time_zone::of_host();
        let here = Here {
            machine: machine.as_ref().map(|machine| &*machine.id),
            zone: &zone,
        };
        let catalog_revision = catalog_revision(home.delegation.as_ref());
        let policy_revision = policy_revision(home.document());
        let (settings, _) = Settings::read(home.delegation.as_ref(), here);
        let (executors, targets) = home.routing.map_or_else(Default::default, |routing| {
            (routing.executors, routing.review_targets.unwrap_or_default())
        });
        let (declarations, _) = Declaration::read_all(&executors, here);
        let (targets, _) = ReviewTarget::read_all(&targets);
        Ok(Self {
            accounts: home.github.and_then(|github| github.accounts).unwrap_or_default(),
            catalog_revision,
            declarations,
            policy_revision,
            settings,
            targets,
        })
    }
}

/// What the store knows that bears on every route.
struct Observed {
    account_changes: Vec<AccountChange>,
    /// The attempts at the job that is tried again, with that job.
    attempts_in_chain: u32,
    /// Every observation that is kept, and not only the last one of each client.
    executors: Vec<ExecutorObservation>,
    /// The reviews and the jobs that are not over.
    holders: Vec<Holder>,
    quotas: Vec<ProviderStatus>,
}

impl Observed {
    fn read(store: &StoreSnapshot, machine_id: &str, retry_of: Option<&str>) -> Result<Self, StoreError> {
        let zone = time_zone::of_host();
        let changes = account_changes(store, machine_id, &zone)?;
        let chain = count_delegation_retry_chain(store, retry_of)?;
        Ok(Self {
            account_changes: changes
                .into_iter()
                .map(|change| AccountChange {
                    changed_at: change.changed_at,
                    harness: change.harness,
                    machine_id: change.machine_id,
                })
                .collect(),
            attempts_in_chain: u32::try_from(chain.attempts).unwrap_or(u32::MAX),
            executors: observation_history(store, machine_id, &zone)?,
            holders: query_review_reservations(store, machine_id)?.holders,
            quotas: quotas(store, machine_id, &zone)?,
        })
    }

    /// Who is at it already, on every account of this machine and on these commits.
    fn reservations(
        &self,
        declarations: &[Declaration],
        machine_id: &str,
        target: Option<&Target<'_>>,
    ) -> Reservations {
        let here = declarations
            .iter()
            .filter(|declaration| declaration.machine_id == machine_id);
        let pools: Vec<(&str, String)> = here
            .map(|declaration| (declaration.harness.as_str(), pool_of(declaration)))
            .collect();
        let pools: Vec<Pool<'_>> = pools
            .iter()
            .map(|(harness, pool_id)| Pool { harness, pool_id })
            .collect();
        let live = count_review_reservations_by_pool(&self.holders, &pools);
        let count = |count: &Value| count.as_u64().and_then(|count| u32::try_from(count).ok());
        let holder = target.and_then(|target| self.holders.iter().find(|holder| holder.reserves(target)));
        Reservations {
            attempts_in_chain: self.attempts_in_chain,
            live_by_pool: live
                .iter()
                .map(|(pool, live)| (pool.clone(), count(live).unwrap_or(u32::MAX)))
                .collect::<HashMap<_, _>>(),
            target: holder.map(|holder| TargetReservation {
                is_delegation: holder.family == Family::Delegation,
                message: describe_review_reservation(holder),
            }),
        }
    }
}

/// What every route of a declared account draws on.
fn pool_of(declaration: &Declaration) -> String {
    let account = json!([declaration.machine_id, declaration.harness, declaration.account_scope]);
    format!("declared:{}", stringify(&account))
}

/// The limits of the accounts of a machine, as they were last read.
pub(crate) fn quotas(
    store: &StoreSnapshot,
    machine_id: &str,
    zone: &TimeZone,
) -> Result<Vec<ProviderStatus>, StoreError> {
    let filter = QuotaFilter {
        machine_id: Some(machine_id),
        provider_key: None,
    };
    let readings = latest_observations(store, filter, zone)?.observations;
    let shown = readings
        .into_iter()
        .map(|reading| ProviderStatus::of_latest(reading.observation, &reading.last_observed_at, zone));
    Ok(shown.collect())
}

/// Whether the rules can be asked about a machine of this name.
pub(crate) fn is_machine_id(id: &str) -> bool {
    !id.chars().all(is_blank) && !is_longer(id, MAX_ID)
}

/// The first processes of a list, as a sentence names them.
pub(crate) fn named(pids: &[u32]) -> String {
    let pids: Vec<String> = pids.iter().take(MAX_NAMED).map(u32::to_string).collect();
    pids.join(", ")
}

/// What looking for the process of a client gave, for whoever reads why its review or its job is lost.
pub(crate) fn told(scan: &ProcessScan) -> String {
    match scan {
        ProcessScan::Found { pids } => format!(
            "a process carrying its launch marker still runs (pid {}); it is not adopted or stopped, and the target stays \
             reserved",
            named(pids)
        ),
        ProcessScan::Unavailable { reason } => {
            format!("the process table is not readable ({reason}); the target stays reserved")
        }
        ProcessScan::Absent => "no process carries its launch marker, so the reservation is released".to_owned(),
    }
}

/// A request that was judged, with what it was judged on.
pub(crate) struct Assessment {
    /// Where it would run, once that was found.
    pub(crate) checkout: Option<Checkout>,
    declarations: Vec<Declaration>,
    holders: Vec<Holder>,
    pub(crate) qualification: Qualification,
    /// The commits, once they were found. Whoever starts a client gives it these, and never what is checked out by then.
    pub(crate) revision: Option<FrozenRevision>,
}

impl Assessment {
    pub(crate) fn scope(&self) -> Option<FrozenScope> {
        self.revision.as_ref().map(scope_of)
    }

    /// What was declared of the account that a route draws on.
    pub(crate) fn declaration_of(&self, route: &Route) -> Option<&Declaration> {
        let mut declarations = self.declarations.iter();
        declarations.find(|declaration| pool_of(declaration) == route.pool_id)
    }

    /// Who fills the pool of a route, as the store would say it. `None` when nobody does any more.
    pub(crate) fn who_fills_the_pool(&self, route: &Route) -> Option<String> {
        let (checkout, revision) = (self.checkout.as_ref()?, self.revision.as_ref()?);
        let pool = Pool {
            harness: route.harness.as_str(),
            pool_id: &route.pool_id,
        };
        let limit = usize::try_from(route.requirements.max_concurrent).ok()?;
        match check_review_reservations(&self.holders, limit, &pool, &target_of(checkout, revision)) {
            Check::PoolBusy { message, .. } => Some(message),
            Check::Free | Check::TargetReserved { .. } => None,
        }
    }
}

fn target_of<'a>(checkout: &'a Checkout, revision: &'a FrozenRevision) -> Target<'a> {
    Target {
        action: ACTION,
        base_sha: &revision.base_sha,
        checkout_path: &checkout.path,
        head_sha: &revision.head_sha,
    }
}

impl Host {
    pub(crate) fn now(&self) -> Instant {
        let now = self.clock.now();
        #[cfg(test)]
        let now = now + crate::reviews::tests::gone_by();
        Instant::from(now)
    }

    pub(crate) fn tell(&self, line: fmt::Arguments<'_>) {
        (self.report)(line);
    }

    pub(crate) async fn rules(&self) -> Result<Rules, CommandFailure> {
        let files = self.files.clone();
        let reading = tokio::task::spawn_blocking(move || Rules::read(&files));
        let rules = reading.await.map_err(|_| CommandFailure::Panicked)?;
        rules.map_err(|error| CommandFailure::ConfigurationRefused(events::of_configuration(&error)))
    }

    /// Reads the store as it is now.
    pub(crate) async fn look<T: Send + 'static>(
        &self,
        read: impl FnOnce(&StoreSnapshot) -> Result<T, StoreError> + Send + 'static,
    ) -> Result<T, WriteError> {
        let store = self.store.clone();
        let reading = tokio::task::spawn_blocking(move || read(&StoreSnapshot::open(store.database())?));
        Ok(reading.await.map_err(|_| WriteError::Closed)??)
    }

    /// Judges a request on what is known now. Nothing is written, and no client is asked anything.
    pub(crate) async fn assess(
        &self,
        machine_id: &str,
        request: &Request,
        purpose: QualificationPurpose,
        now: Instant,
    ) -> Result<Assessment, CommandFailure> {
        let rules = self.rules().await?;
        let (here, retry_of) = (machine_id.to_owned(), request.retry_of.clone());
        let observed = self
            .look(move |store| Observed::read(store, &here, retry_of.as_deref()))
            .await?;

        let targets = rules.targets.iter().map(|target| PathBuf::from(&target.checkout_path));
        let targets: Vec<PathBuf> = targets.collect();
        let found = clients::resolve_checkout(Path::new(&request.checkout), &targets, &self.environment).await;
        let (facts, revision) = match &found {
            Ok(found) => {
                let accounts = rules.accounts.iter();
                let accounts: Vec<_> = accounts.map(|account| (&*account.owner, &*account.gh_user)).collect();
                let asked = match &request.scope {
                    Scope::Commit { commit } => Revision::Commit(commit),
                    Scope::Range { base, head } => Revision::Range { base, head },
                };
                let (facts, revision) = tokio::join!(
                    clients::checkout_facts(&found.path, &accounts, &self.environment),
                    clients::freeze(&found.path, asked, &self.environment),
                );
                let revision = revision.map_err(|error| Refusal {
                    message: error.to_string(),
                    reason: JobRefusal::ScopeUnavailable,
                });
                (facts_of(facts), revision)
            }
            Err(_) => {
                let message = "the scope was not frozen because the checkout could not be resolved".to_owned();
                let reason = JobRefusal::ScopeUnavailable;
                (nothing_known(), Err(Refusal { message, reason }))
            }
        };
        let found = found.map(|found| Checkout {
            admitted_by: found.admitted_by.map(|path| path.to_string_lossy().into_owned()),
            path: found.path.to_string_lossy().into_owned(),
            project_label: found.project_label,
        });
        let found = found.map_err(|error| Refusal {
            message: error.to_string(),
            reason: JobRefusal::CheckoutUnavailable,
        });
        let scope = revision.as_ref().map(scope_of);
        let target = found.as_ref().ok().zip(revision.as_ref().ok());
        let target = target.map(|(checkout, revision)| target_of(checkout, revision));
        let qualification = Qualification::of(&Question {
            account_changes: &observed.account_changes,
            catalog_revision: rules.catalog_revision,
            checkout: found.as_ref().map_err(Clone::clone),
            checkout_facts: &facts,
            controls,
            known: Known {
                declarations: &rules.declarations,
                executors: &observed.executors,
                now,
                quotas: &observed.quotas,
            },
            machine_id,
            policy_revision: rules.policy_revision,
            purpose,
            qualification_id: Uuid::new_v4().to_string(),
            request: Asked {
                digest: &request.digest(),
                retry_of: request.retry_of.as_deref(),
                task_category: request.task_category,
            },
            reservations: &observed.reservations(&rules.declarations, machine_id, target.as_ref()),
            scope: scope.as_ref().map_err(|refused| (*refused).clone()),
            settings: &rules.settings,
        });
        // No route is judged for such a machine. What is refused before that is refused all the same.
        if qualification.refusal.is_none() && !is_machine_id(machine_id) {
            return Err(CommandFailure::NotAnswered);
        }
        Ok(Assessment {
            checkout: found.ok(),
            declarations: rules.declarations,
            holders: observed.holders,
            qualification,
            revision: revision.ok(),
        })
    }

    /// Lets go of what lost jobs still hold, as far as nothing carries their mark any more. One that this engine follows
    /// holds its place until its end is written.
    pub(crate) async fn settle_jobs(&self, machine_id: &str) -> Result<(), CommandFailure> {
        let query = jobs::Query {
            limit: Some(MAX_JOBS),
            machine_id: Some(machine_id.to_owned()),
            reserving: true,
            states: vec![JobState::Lost.as_str().to_owned()],
            ..jobs::Query::default()
        };
        let held = self.look(move |store| query_delegation_jobs(store, &query)).await?;
        for job in held.jobs.iter().chain(&held.unreadable) {
            let Some(id) = job["jobId"].as_str() else {
                continue;
            };
            if job["releasedAt"].is_null() && self.jobs.pid_of(id).is_none() {
                self.settle_job(id, job["launchMarker"].as_str()).await?;
            }
        }
        Ok(())
    }

    /// Looks for the process of a lost job. Says whether the job holds nothing any more, because no process carries its
    /// mark. One that cannot be looked for keeps its place, and so does one that still runs.
    pub(super) async fn settle_job(&self, id: &str, marker: Option<&str>) -> Result<bool, WriteError> {
        let Some(marker) = marker else {
            return Ok(false);
        };
        if self.look_for(marker).await != ProcessScan::Absent {
            return Ok(false);
        }
        let (job, at) = (id.to_owned(), self.now().to_string());
        let release = self.store.write(move |writer| {
            release_delegation_job_reservation(writer, &job, &at, ReleaseEvidence::ProcessAbsent, None)
        });
        release.await?;
        self.tell(format_args!(
            "usage-engine delegation=released job={id} evidence=process-absent"
        ));
        Ok(true)
    }

    /// Looks for the process of a job by its mark, which is in the arguments of the worker, whichever client that is.
    pub(super) async fn look_for(&self, marker: &str) -> ProcessScan {
        clients::find_processes(ExecutorHarness::ClaudeCode, marker, &self.environment).await
    }
}

pub(super) fn scope_of(revision: &FrozenRevision) -> FrozenScope {
    FrozenScope {
        base: match revision.base {
            clients::Base::EmptyTree => FrozenBase::EmptyTree,
            clients::Base::FirstParent => FrozenBase::FirstParent,
            clients::Base::RangeBase => FrozenBase::RangeBase,
        },
        base_ref: revision.base_ref.clone(),
        base_sha: revision.base_sha.clone(),
        commit_count: revision.commit_count,
        head_ref: revision.head_ref.clone(),
        head_sha: revision.head_sha.clone(),
    }
}

fn facts_of(facts: clients::CheckoutFacts) -> CheckoutFacts {
    CheckoutFacts {
        git_author_email: fact_of(facts.git_author_email),
        github_account: fact_of(facts.github_account),
        github_owners: fact_of(facts.github_owners),
        repositories: fact_of(facts.repositories),
    }
}

fn fact_of<T>(fact: clients::Fact<T>) -> Fact<T> {
    Fact {
        // A rule holds where a fact is unknown.
        provenance: FactProvenance::parse(fact.provenance).unwrap_or(FactProvenance::Unknown),
        source: fact.source,
        value: fact.value,
    }
}

fn nothing_known() -> CheckoutFacts {
    fn unknown<T>() -> Fact<T> {
        Fact {
            provenance: FactProvenance::Unknown,
            source: "not read: the checkout could not be resolved".to_owned(),
            value: None,
        }
    }
    CheckoutFacts {
        git_author_email: unknown(),
        github_account: unknown(),
        github_owners: unknown(),
        repositories: unknown(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_machine_has_a_name_that_the_rules_can_hold() {
        for (name, is_one) in [
            ("machine-one".to_owned(), true),
            ("é".repeat(MAX_ID), true),
            ("é".repeat(MAX_ID + 1), false),
            (String::new(), false),
            (" \u{feff}".to_owned(), false),
        ] {
            assert_eq!(is_machine_id(&name), is_one, "{name}");
        }
    }
}
