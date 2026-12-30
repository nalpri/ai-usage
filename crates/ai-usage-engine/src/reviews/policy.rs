//! The policy that reviews have in common with delegations. A review is judged as the delegation that it would have been:
//! the commit that is checked out, handed to that route. What keeps a delegation from a route keeps a review from it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use ai_usage_config::error::ConfigError;
use ai_usage_config::files::ConfigFiles;
use ai_usage_config::sections::github::GithubAccount;
use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::{AttemptRefusal, bound_message};
use ai_usage_domain::delegation::{FactProvenance, FrozenBase, RouteBlocker, TaskCategory};
use ai_usage_domain::executor::{ExecutorHarness, ExecutorObservation};
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::review::{JobRefusal, ReleaseEvidence};
use ai_usage_platform::time_zone;
use ai_usage_sources::reviews::{self as clients, FrozenRevision, ProcessScan, Revision};
use ai_usage_store::delegations::{self, query_delegation_jobs};
use ai_usage_store::executors::{account_changes, observation_history};
use ai_usage_store::reviews::reservations::{
    Check, Family, Holder, Pool, Target, check_review_reservations, count_review_reservations_by_pool,
    describe_review_reservation, query_review_reservations,
};
use ai_usage_store::{StoreError, StoreSnapshot};
use ai_usage_store_writer::delegations::{Outcome, release_delegation_job_reservation};
use ai_usage_store_writer::reviews::Reservation;
use ai_usage_work::delegation::qualification::{
    AccountChange, Asked, Checkout, Controls, Qualification, Question, Refusal as Refused, Reservations, Route,
    TargetReservation,
};
use ai_usage_work::delegation::request::{ACTION, Request, SCHEMA_VERSION};
use ai_usage_work::delegation::revision::FrozenScope;
use ai_usage_work::delegation::rules::{CheckoutFacts, Fact};
use ai_usage_work::delegation::settings::{Settings, catalog_revision, policy_revision};
use ai_usage_work::issues::Here;
use ai_usage_work::routing::candidates::Known;
use ai_usage_work::routing::declarations::Declaration;
use ai_usage_work::routing::review_targets::ReviewTarget;
use serde_json::{Value, json};
use uuid::Uuid;

use super::decision::refusal;
use super::{NotStarted, Reviews, quotas};
use crate::commands::CommandFailure;
use crate::report;

/// What a review is about, wherever its session was.
const REVISION: &str = "HEAD";
const OBJECTIVE: &str = "Read-only review of the checkout HEAD commit, adapted from a Work review attempt \
                         (start-review-attempt); the common delegation policy decides its admission.";
/// Lost jobs that are looked for before a review.
const MAX_JOBS: usize = delegations::MAX_LIST_LIMIT;

/// What a client is held to by the way in which a review starts it, and what that does not cover.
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
pub(super) struct Rules {
    accounts: Vec<GithubAccount>,
    catalog_revision: String,
    pub(super) declarations: Vec<Declaration>,
    policy_revision: String,
    settings: Settings,
    /// The checkouts that may be reviewed, with everything below them.
    pub(super) targets: Vec<ReviewTarget>,
}

impl Rules {
    /// What does not name its machine is about the one that the files name by now, and about none when they name none. The
    /// engine goes on as the machine that it began as, so nothing of another one lets it review.
    pub(super) fn read(files: &ConfigFiles) -> Result<Self, ConfigError> {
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
    /// Every observation that is kept, and not only the last one of each client.
    executors: Vec<ExecutorObservation>,
    /// The reviews and the delegations that are not over.
    holders: Vec<Holder>,
    quotas: Vec<ProviderStatus>,
}

impl Observed {
    fn read(store: &StoreSnapshot, machine_id: &str) -> Result<Self, StoreError> {
        let zone = time_zone::of_host();
        let changes = account_changes(store, machine_id, &zone)?;
        Ok(Self {
            account_changes: changes
                .into_iter()
                .map(|change| AccountChange {
                    changed_at: change.changed_at,
                    harness: change.harness,
                    machine_id: change.machine_id,
                })
                .collect(),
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
            .map(|declaration| {
                let account = json!([declaration.machine_id, declaration.harness, declaration.account_scope]);
                (
                    declaration.harness.as_str(),
                    format!("declared:{}", stringify(&account)),
                )
            })
            .collect();
        let pools: Vec<Pool<'_>> = pools
            .iter()
            .map(|(harness, pool_id)| Pool { harness, pool_id })
            .collect();
        let live = count_review_reservations_by_pool(&self.holders, &pools);
        let count = |count: &Value| count.as_u64().and_then(|count| u32::try_from(count).ok());
        let holder = target.and_then(|target| self.holders.iter().find(|holder| holder.reserves(target)));
        Reservations {
            attempts_in_chain: 0,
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

/// Where a review runs, on which commits, and what it holds there.
pub(super) struct Admission {
    /// The root of the checkout, without a link on the way.
    pub(super) checkout: PathBuf,
    pub(super) reservation: Reservation,
    pub(super) revision: FrozenRevision,
}

impl Reviews {
    pub(super) async fn admit(
        &self,
        machine_id: &str,
        route_id: &str,
        checkout: &str,
    ) -> Result<Admission, NotStarted> {
        let asked = Request::read(&json!({
            "action": ACTION,
            "checkout": { "path": checkout },
            "constraints": [],
            "criteria": [],
            "objective": OBJECTIVE,
            "schemaVersion": SCHEMA_VERSION,
            "scope": { "commit": REVISION, "kind": "commit" },
            "taskCategory": TaskCategory::GeneralReview,
        }));
        // Only the path is not from here, and it was read by the same rules.
        let asked = asked.map_err(|_| CommandFailure::NotAnswered)?;
        self.settle_delegations(machine_id).await?;
        let now = self.now();
        let rules = self.rules().await?;
        let here = machine_id.to_owned();
        let observed = self.look(move |store| Observed::read(store, &here)).await?;

        let targets = rules.targets.iter().map(|target| PathBuf::from(&target.checkout_path));
        let targets: Vec<PathBuf> = targets.collect();
        let found = clients::resolve_checkout(Path::new(&asked.checkout), &targets, &self.environment).await;
        let (facts, revision) = match &found {
            Ok(found) => {
                let accounts = rules.accounts.iter();
                let accounts: Vec<_> = accounts.map(|account| (&*account.owner, &*account.gh_user)).collect();
                let (facts, revision) = tokio::join!(
                    clients::checkout_facts(&found.path, &accounts, &self.environment),
                    clients::freeze(&found.path, Revision::Commit(REVISION), &self.environment),
                );
                let revision = revision.map_err(|error| Refused {
                    message: error.to_string(),
                    reason: JobRefusal::ScopeUnavailable,
                });
                (facts_of(facts), revision)
            }
            Err(_) => {
                let message = "the scope was not frozen because the checkout could not be resolved".to_owned();
                let reason = JobRefusal::ScopeUnavailable;
                (nothing_known(), Err(Refused { message, reason }))
            }
        };
        let found = found.map(|found| Checkout {
            admitted_by: found.admitted_by.map(|path| path.to_string_lossy().into_owned()),
            path: found.path.to_string_lossy().into_owned(),
            project_label: found.project_label,
        });
        let found = found.map_err(|error| Refused {
            message: error.to_string(),
            reason: JobRefusal::CheckoutUnavailable,
        });
        let scope = revision.as_ref().map(scope_of);
        let target = found
            .as_ref()
            .ok()
            .zip(scope.as_ref().ok())
            .map(|(checkout, scope)| Target {
                action: ACTION,
                base_sha: &scope.base_sha,
                checkout_path: &checkout.path,
                head_sha: &scope.head_sha,
            });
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
            purpose: QualificationPurpose::Delegation,
            qualification_id: Uuid::new_v4().to_string(),
            request: Asked {
                digest: &asked.digest(),
                retry_of: None,
                task_category: asked.task_category,
            },
            reservations: &observed.reservations(&rules.declarations, machine_id, target.as_ref()),
            scope: scope.as_ref().map_err(|refused| (*refused).clone()),
            settings: &rules.settings,
        });
        if let Some(refused) = qualification.refusal {
            return Err(refusal(reason_of_refusal(refused.reason), refused.message).into());
        }
        let route = qualification
            .routes
            .into_iter()
            .find(|route| route.route_id == route_id);
        let Some(route) = route else {
            let message = format!(
                "Route {route_id} is not a delegation route on this machine: only a declared Claude Code or Codex \
                 executor of routing.executors[] is one, and the delegation policy admits no other launch."
            );
            return Err(refusal(AttemptRefusal::PolicyRefused, message).into());
        };
        if !route.admissible {
            let reason = reason_of_blockers(&route.blockers);
            let busy = target
                .as_ref()
                .filter(|_| reason == AttemptRefusal::PoolBusy)
                .and_then(|target| who_fills_the_pool(&observed.holders, &route, target));
            let detail = busy.unwrap_or_else(|| {
                if route.exclusions.is_empty() {
                    "the route is not eligible".to_owned()
                } else {
                    route.exclusions.join(" ")
                }
            });
            let place = found.as_ref().map_or(checkout, |found| &found.path);
            let message = format!("The delegation policy does not admit route {route_id} for {place}: {detail}");
            return Err(refusal(reason, bound_message(&message)).into());
        }
        // A route is only judged when both are there.
        let (Ok(found), Ok(revision)) = (found, revision) else {
            return Err(CommandFailure::NotAnswered.into());
        };
        report::line(format_args!(
            "usage-engine delegation=admitted-review route={route_id} pool={} head={}",
            route.pool_id, revision.head_sha
        ));
        Ok(Admission {
            checkout: PathBuf::from(found.path),
            reservation: Reservation {
                base_sha: revision.base_sha.clone(),
                head_sha: revision.head_sha.clone(),
                max_concurrent: i64::from(route.requirements.max_concurrent),
                pool_id: route.pool_id,
            },
            revision,
        })
    }

    /// Lets go of what lost delegations still hold, as far as nothing carries their mark any more. Those that cannot be
    /// looked for keep their place, and so do those that still run.
    async fn settle_delegations(&self, machine_id: &str) -> Result<(), CommandFailure> {
        let query = delegations::Query {
            limit: Some(MAX_JOBS),
            machine_id: Some(machine_id.to_owned()),
            reserving: true,
            states: vec!["lost".to_owned()],
            ..delegations::Query::default()
        };
        let held = self.look(move |store| query_delegation_jobs(store, &query)).await?;
        for job in held.jobs.iter().chain(&held.unreadable) {
            let is_held = job["releasedAt"].is_null();
            let (Some(id), Some(marker)) = (job["jobId"].as_str(), job["launchMarker"].as_str()) else {
                continue;
            };
            // Its mark is in the arguments of the worker, whichever client that is.
            let harness = ExecutorHarness::ClaudeCode;
            if !is_held || clients::find_processes(harness, marker, &self.environment).await != ProcessScan::Absent {
                continue;
            }
            let (job, at) = (id.to_owned(), self.now().to_string());
            let release = self.store.write(move |writer| {
                let outcome: Option<&Outcome> = None;
                release_delegation_job_reservation(writer, &job, &at, ReleaseEvidence::ProcessAbsent, outcome)
            });
            release.await?;
            report::line(format_args!(
                "usage-engine delegation=released job={id} evidence=process-absent"
            ));
        }
        Ok(())
    }
}

/// Who fills the pool of a route, as the store would say it. `None` when nobody does any more.
fn who_fills_the_pool(holders: &[Holder], route: &Route, target: &Target<'_>) -> Option<String> {
    let pool = Pool {
        harness: route.harness.as_str(),
        pool_id: &route.pool_id,
    };
    let limit = usize::try_from(route.requirements.max_concurrent).ok()?;
    match check_review_reservations(holders, limit, &pool, target) {
        Check::PoolBusy { message, .. } => Some(message),
        Check::Free | Check::TargetReserved { .. } => None,
    }
}

/// Why no route is judged, in the words of a review.
const fn reason_of_refusal(reason: JobRefusal) -> AttemptRefusal {
    match reason {
        JobRefusal::CheckoutUnavailable | JobRefusal::CheckoutNotAdmitted => AttemptRefusal::TargetNotAllowed,
        JobRefusal::ScopeUnavailable | JobRefusal::ScopeUnsupported => AttemptRefusal::ScopeUnavailable,
        JobRefusal::TargetReserved => AttemptRefusal::TargetReserved,
        JobRefusal::InvalidRequest
        | JobRefusal::ActionUnsupported
        | JobRefusal::ScopeChanged
        | JobRefusal::NoAdmissibleRoute
        | JobRefusal::RouteNotAdmissible
        | JobRefusal::QualificationUnknown
        | JobRefusal::QualificationExpired
        | JobRefusal::QualificationMismatch
        | JobRefusal::PolicyChanged
        | JobRefusal::IdentityChanged
        | JobRefusal::PoolBusy
        | JobRefusal::AttemptsExhausted
        | JobRefusal::IdempotencyConflict
        | JobRefusal::ExecutorUnavailable
        | JobRefusal::RecursiveDelegation
        | JobRefusal::EngineStopping => AttemptRefusal::PolicyRefused,
    }
}

/// Why a route is not taken, in the words of a review. What may be over in a moment is told first.
fn reason_of_blockers(blockers: &[RouteBlocker]) -> AttemptRefusal {
    let told = [
        (RouteBlocker::PoolBusy, AttemptRefusal::PoolBusy),
        (RouteBlocker::IdentityChanged, AttemptRefusal::IdentityChanged),
        (RouteBlocker::Availability, AttemptRefusal::ExecutorUnavailable),
    ];
    let told = told.into_iter().find(|(blocker, _)| blockers.contains(blocker));
    told.map_or(AttemptRefusal::PolicyRefused, |(_, reason)| reason)
}

fn scope_of(revision: &FrozenRevision) -> FrozenScope {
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
    fn what_may_be_over_in_a_moment_is_told_before_what_somebody_has_to_change() {
        let blockers = [
            RouteBlocker::Quota,
            RouteBlocker::Availability,
            RouteBlocker::IdentityChanged,
            RouteBlocker::PoolBusy,
        ];
        let told = (1..=blockers.len()).map(|count| reason_of_blockers(&blockers[..count]));
        let expected = [
            AttemptRefusal::PolicyRefused,
            AttemptRefusal::ExecutorUnavailable,
            AttemptRefusal::IdentityChanged,
            AttemptRefusal::PoolBusy,
        ];
        assert_eq!(told.collect::<Vec<_>>(), expected);
    }
}
