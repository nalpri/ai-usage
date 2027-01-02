//! Which routes a delegation may take, and why not the others: the constraints of any review, and those that the settings
//! add for work that is handed over.
//!
//! The same facts always give the same answer, and nothing begins here. [`decide`] says whether a choice that was made
//! from an earlier answer still holds.

use std::cmp::Ordering;
use std::collections::HashMap;

use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::{JobRefusal, QualificationOutcome};
use ai_usage_control::routing::IdentityState;
use ai_usage_domain::delegation::{IdentityEvidence, ModelProvider, RouteBlocker, RouteContext, TaskCategory};
use ai_usage_domain::executor::{ExecutorHarness, ExecutorObservation};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::{stringify, to_vec};
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
use ai_usage_domain::text::{cut, is_longer, utf16_order};
use serde::Serialize;
use serde_json::Value;

use super::request::is_checkout_path;
use super::revision::FrozenScope;
use super::rules::{AppliedRule, CheckoutFacts, Holding, RouteFacts, RouteRequirements, is_same_text};
use super::selection::{Choice, Selection};
use super::settings::{Model, RouteDeclaration, Settings};
use crate::routing::candidates::{Candidate, EXECUTOR_FRESH_MS, Known, QUOTA_FRESH_MS, candidates};
use crate::routing::evaluation::{Evaluation, MAX_CANDIDATES, evaluate};
use crate::routing::recommendation::Unsettled;
use crate::routing::{Target, TargetKind, windows};

/// Of the whole answer. Half of a character that a cut left in it counts three bytes here, and six in the TypeScript
/// application, which can therefore leave out one more route at this very size.
pub(super) const MAX_BYTES: usize = 48 * 1024;
/// Of a list of a route.
pub(super) const MAX_ENTRIES: usize = 12;
pub(super) const MAX_ROUTES: usize = 32;
pub(super) const MAX_RULES: usize = 64;
/// One for each rule, and the sentence about the order.
pub(super) const MAX_ASSUMPTIONS: usize = MAX_RULES + 1;
pub(super) const MAX_TEXT: usize = 300;
const ORDER: &str =
    "orderHint is a deterministic tie-break from preferences, not a judgment of the task; choose by the task";

/// A checkout that was looked up on this machine.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    /// The entry of the settings that lets it be reviewed.
    pub admitted_by: Option<String>,
    pub path: String,
    pub project_label: String,
}

/// Why there is no route at all, as one word and as a sentence.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Refusal {
    pub message: String,
    pub reason: JobRefusal,
}

/// What others do already.
#[derive(Clone, Debug, Default)]
pub struct Reservations {
    /// The attempts at the job that is tried again, with that job.
    pub attempts_in_chain: u32,
    /// The reviews that are not over, for each account.
    pub live_by_pool: HashMap<String, u32>,
    pub target: Option<TargetReservation>,
}

/// Who reviews the same commits of the same checkout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TargetReservation {
    pub is_delegation: bool,
    pub message: String,
}

/// What a client is held to by the way in which it is started, and what that does not cover.
#[derive(Clone, Copy, Debug)]
pub struct Controls {
    pub controls: &'static [&'static str],
    pub limits: &'static [&'static str],
}

/// The moment at which another account was signed in, as the store remembers it. Of several for one client of one machine,
/// the last one counts.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountChange {
    pub changed_at: Option<Instant>,
    pub harness: ExecutorHarness,
    pub machine_id: String,
}

/// Everything that a qualification rests on.
#[derive(Debug)]
pub struct Question<'a> {
    pub account_changes: &'a [AccountChange],
    pub catalog_revision: String,
    pub checkout: Result<&'a Checkout, Refusal>,
    pub checkout_facts: &'a CheckoutFacts,
    pub controls: fn(ExecutorHarness) -> Controls,
    /// Of the clients, all observations that are kept, and not only the last one of each.
    pub known: Known<'a>,
    pub machine_id: &'a str,
    pub policy_revision: String,
    pub purpose: QualificationPurpose,
    pub qualification_id: String,
    pub request: Asked<'a>,
    pub reservations: &'a Reservations,
    pub scope: Result<&'a FrozenScope, Refusal>,
    pub settings: &'a Settings,
}

#[derive(Clone, Copy, Debug)]
pub struct Asked<'a> {
    pub digest: &'a str,
    /// The job that is tried again.
    pub retry_of: Option<&'a str>,
    pub task_category: TaskCategory,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Qualification {
    pub admissible_route_ids: Vec<String>,
    pub applied_rules: Vec<AppliedRule>,
    pub assumptions: Vec<String>,
    pub checkout: Option<Checkout>,
    pub checkout_facts: Option<CheckoutFacts>,
    /// Those that are left out so that the answer stays small.
    pub omitted_routes: usize,
    pub outcome: QualificationOutcome,
    pub purpose: QualificationPurpose,
    pub qualification_id: String,
    pub qualified_at: Instant,
    pub refusal: Option<Refusal>,
    pub request: QualifiedRequest,
    pub routes: Vec<Route>,
    pub schema_version: u8,
    pub scope: Option<FrozenScope>,
    /// Until the first of the facts behind it is too old.
    pub valid_until: Instant,
    pub versions: Versions,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QualifiedRequest {
    pub action: &'static str,
    pub digest: String,
    pub task_category: TaskCategory,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Versions {
    pub catalog_revision: String,
    pub policy_revision: String,
    pub qualifier: &'static str,
    pub selector_contract: &'static str,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub account_scope: Option<String>,
    pub admissible: bool,
    pub advantages: Vec<String>,
    /// Why it is not, as words of a closed list. `exclusions` has the sentences.
    pub blockers: Vec<RouteBlocker>,
    pub context: Option<RouteContext>,
    pub effort: Option<String>,
    pub exclusions: Vec<String>,
    pub harness: ExecutorHarness,
    pub identity: Option<RouteIdentity>,
    pub label: String,
    pub limits: Vec<String>,
    pub live_jobs_in_pool: u32,
    pub missing: Vec<String>,
    pub model: Option<String>,
    /// Its place among the admissible ones.
    pub order_hint: Option<usize>,
    pub pool_id: String,
    pub provider: ModelProvider,
    pub quota: Vec<QuotaFact>,
    pub requirements: RouteRequirements,
    pub route_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct RouteIdentity {
    pub declared: Option<String>,
    pub observed: Option<String>,
    pub state: IdentityState,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaFact {
    pub label: String,
    pub observed_at: Option<String>,
    pub remaining_percent: Option<f64>,
    pub resets_at: Option<String>,
    pub scope: &'static str,
}

/// A route with what orders it among others.
struct Draft {
    /// When the facts behind it are too old, and when its limits begin anew.
    expiries: Vec<i64>,
    harness_rank: usize,
    model_rank: usize,
    next_reset: i64,
    route: Route,
}

impl Qualification {
    pub fn of(question: &Question<'_>) -> Self {
        let checkout = match &question.checkout {
            Ok(checkout) => *checkout,
            Err(refusal) => return Self::refused(question, refusal, None, None),
        };
        let scope = question.scope.as_ref().ok().copied();
        let refuse = |reason: JobRefusal, message: String, checkout: Option<&Checkout>| {
            Self::refused(question, &Refusal { message, reason }, checkout, scope)
        };
        let path = &checkout.path;
        if checkout.admitted_by.is_none() {
            let message = format!(
                "Checkout {path} is not admitted by routing.reviewTargets[]: add {{ checkoutPath: '{path}' }} (or an \
                 ancestor) to routing.reviewTargets in the home config."
            );
            return refuse(JobRefusal::CheckoutNotAdmitted, message, Some(checkout));
        }
        if !is_checkout_path(path) {
            let message = "The resolved checkout path is not canonical (absolute, without . or .. segments, duplicate \
                           or trailing slashes).";
            return refuse(JobRefusal::CheckoutUnavailable, message.to_owned(), None);
        }
        if let Err(refusal) = &question.scope {
            return Self::refused(question, refusal, Some(checkout), None);
        }
        if let Some(holder) = &question.reservations.target {
            let place = if holder.is_delegation {
                "with delegation status"
            } else {
                "in the Work view"
            };
            let message = format!("{}; follow it {place} instead of starting another.", holder.message);
            return refuse(JobRefusal::TargetReserved, message, Some(checkout));
        }
        Self::with_routes(question, checkout, scope)
    }

    fn refused(
        question: &Question<'_>,
        refusal: &Refusal,
        checkout: Option<&Checkout>,
        scope: Option<&FrozenScope>,
    ) -> Self {
        let mut empty = Self::empty(question, checkout, scope);
        empty.refusal = Some(Refusal {
            message: bounded(&refusal.message),
            reason: refusal.reason,
        });
        empty
    }

    fn empty(question: &Question<'_>, checkout: Option<&Checkout>, scope: Option<&FrozenScope>) -> Self {
        Self {
            admissible_route_ids: Vec::new(),
            applied_rules: Vec::new(),
            assumptions: Vec::new(),
            checkout_facts: checkout.map(|_| question.checkout_facts.clone()),
            checkout: checkout.cloned(),
            omitted_routes: 0,
            outcome: QualificationOutcome::Refused,
            purpose: question.purpose,
            qualification_id: question.qualification_id.clone(),
            qualified_at: question.known.now,
            refusal: None,
            request: QualifiedRequest {
                action: "read-only-review",
                digest: question.request.digest.to_owned(),
                task_category: question.request.task_category,
            },
            routes: Vec::new(),
            schema_version: 1,
            scope: scope.cloned(),
            valid_until: question.known.now,
            versions: Versions {
                catalog_revision: question.catalog_revision.clone(),
                policy_revision: question.policy_revision.clone(),
                qualifier: "delegation-qualifier/1",
                selector_contract: "delegation-selection/1",
            },
        }
    }

    fn with_routes(question: &Question<'_>, checkout: &Checkout, scope: Option<&FrozenScope>) -> Self {
        let target = Target {
            kind: TargetKind::Checkout {
                path: checkout.path.clone(),
            },
            machine_id: question.machine_id.to_owned(),
            project: Some(checkout.project_label.clone()),
        };
        let mut found = candidates(question.known, &target);
        found.retain(|candidate| candidate.machine_id == question.machine_id);
        let left_out = found.len().saturating_sub(MAX_CANDIDATES);
        found.truncate(MAX_CANDIDATES);
        let holding = Holding::of(&question.settings.rules, &checkout.path, question.checkout_facts);
        let mut pools: HashMap<&str, usize> = HashMap::new();
        for candidate in &found {
            *pools.entry(&candidate.resource).or_default() += 1;
        }
        // They are none when the id of the machine is no id, and then no route is admissible.
        let evaluations = evaluate(&found, &target, question.known.now).unwrap_or_default();
        let ids = found.iter().map(|candidate| candidate.id.as_str());
        let evaluations: HashMap<&str, &Evaluation> = ids.zip(&evaluations).collect();
        let mut drafts: Vec<Draft> = found
            .iter()
            .map(|candidate| {
                let judge = Judge {
                    candidate,
                    question,
                    shares_with: pools.get(candidate.resource.as_str()).map_or(0, |models| models - 1),
                };
                if candidate.declaration.is_some() {
                    judge.declared(evaluations.get(candidate.id.as_str()).copied(), &holding)
                } else {
                    judge.only_observed()
                }
            })
            .collect();
        drafts.sort_by(Draft::order);
        let is_any = drafts.first().is_some_and(|draft| draft.route.admissible);

        let mut qualification = Self::empty(question, Some(checkout), scope);
        let lasts = i64::from(question.settings.defaults.qualification_ttl_seconds) * 1000;
        let expiries = drafts
            .iter()
            .filter(|draft| draft.route.admissible)
            .flat_map(|draft| &draft.expiries);
        let until = expiries.copied().fold(question.known.now.ms() + lasts, i64::min);
        qualification.valid_until = Instant::from_ms(until).unwrap_or(question.known.now);
        let rules = holding.applied.into_iter().take(MAX_RULES).map(|rule| AppliedRule {
            reason: bounded(&rule.reason),
            ..rule
        });
        qualification.applied_rules = rules.collect();
        let order = is_any.then(|| ORDER.to_owned());
        let assumptions = holding.assumptions.into_iter().chain(order).take(MAX_ASSUMPTIONS);
        qualification.assumptions = assumptions.map(|assumption| bounded(&assumption)).collect();
        qualification.omitted_routes = left_out;
        let hinted = drafts.into_iter().enumerate().map(|(place, draft)| Route {
            order_hint: draft.route.admissible.then_some(place),
            ..draft.route
        });
        qualification.routes = hinted.collect();
        qualification.keep_small();
        qualification
    }

    /// Leaves out the last routes: those that are not admissible first, and then the last choices.
    fn keep_small(&mut self) {
        let too_many = self.routes.len().saturating_sub(MAX_ROUTES);
        self.routes.truncate(MAX_ROUTES);
        self.omitted_routes += too_many;
        self.tell_routes();
        while to_vec(self).is_ok_and(|text| text.len() > MAX_BYTES) && self.routes.pop().is_some() {
            self.omitted_routes += 1;
            self.tell_routes();
        }
    }

    fn tell_routes(&mut self) {
        let admissible = self.routes.iter().filter(|route| route.admissible);
        self.admissible_route_ids = admissible.map(|route| route.route_id.clone()).collect();
        self.outcome = if self.admissible_route_ids.is_empty() {
            QualificationOutcome::NoAdmissibleRoute
        } else {
            QualificationOutcome::RoutesAvailable
        };
    }
}

impl Draft {
    /// The admissible ones in the order of preference, and then the others by their ids.
    fn order(one: &Self, other: &Self) -> Ordering {
        let by_id = || utf16_order(&one.route.route_id, &other.route.route_id);
        match (one.route.admissible, other.route.admissible) {
            (true, false) => Ordering::Less,
            (false, true) => Ordering::Greater,
            (false, false) => by_id(),
            (true, true) => (one.model_rank, one.harness_rank, one.next_reset)
                .cmp(&(other.model_rank, other.harness_rank, other.next_reset))
                .then_with(by_id),
        }
    }
}

/// One route while it is judged.
struct Judge<'q, 'a> {
    candidate: &'q Candidate<'a>,
    question: &'q Question<'a>,
    /// How many other models share its limits.
    shares_with: usize,
}

/// The words and the sentences against a route.
#[derive(Default)]
struct Against {
    blockers: Vec<RouteBlocker>,
    exclusions: Vec<String>,
}

impl Against {
    fn add(&mut self, blocker: RouteBlocker, sentence: impl Into<String>) {
        if !self.blockers.contains(&blocker) {
            self.blockers.push(blocker);
        }
        self.exclusions.push(sentence.into());
    }
}

impl Judge<'_, '_> {
    /// Its limits are known, and nothing allows it. It is told so that somebody can declare it.
    fn only_observed(&self) -> Draft {
        let candidate = self.candidate;
        let mut exclusions =
            vec!["Not declared in routing.executors[]; a quota observation alone never authorizes.".to_owned()];
        exclusions.extend(candidate.actions.first().cloned());
        let defaults = &self.question.settings.defaults;
        let requirements = RouteRequirements {
            identity_evidence: defaults.identity_evidence,
            max_attempts: defaults.max_attempts,
            max_concurrent: defaults.max_concurrent_per_pool,
            reserve_percent: defaults.reserve_percent,
        };
        let scope = candidate.account_scope.unwrap_or("unknown account");
        let mut route = self.route(requirements);
        route.blockers = vec![RouteBlocker::Authorization];
        route.exclusions = bounded_list(exclusions);
        route.label = bounded(&format!("{} · {scope} (observed only)", candidate.harness.as_str()));
        Draft {
            expiries: Vec::new(),
            harness_rank: usize::MAX,
            model_rank: usize::MAX,
            next_reset: i64::MAX,
            route,
        }
    }

    /// What does not depend on whether it is declared.
    fn route(&self, requirements: RouteRequirements) -> Route {
        let candidate = self.candidate;
        let identity = &candidate.identity;
        let pool = &candidate.resource;
        Route {
            account_scope: candidate.account_scope.map(str::to_owned),
            admissible: false,
            advantages: Vec::new(),
            blockers: Vec::new(),
            context: None,
            effort: None,
            exclusions: Vec::new(),
            harness: candidate.harness,
            identity: Some(RouteIdentity {
                declared: identity.declared.clone(),
                observed: identity.observed.clone(),
                state: identity.state,
            }),
            label: String::new(),
            limits: Vec::new(),
            live_jobs_in_pool: self.question.reservations.live_by_pool.get(pool).copied().unwrap_or(0),
            missing: Vec::new(),
            model: candidate.model.map(bounded),
            order_hint: None,
            pool_id: pool.clone(),
            provider: provider_of(candidate.harness),
            quota: self
                .windows()
                .take(MAX_ENTRIES)
                .map(|window| self.quota_fact(window))
                .collect(),
            requirements,
            route_id: candidate.id.clone(),
        }
    }

    /// Those that limit this route.
    fn windows(&self) -> impl Iterator<Item = &QuotaWindow> {
        let model = self.candidate.model;
        let windows = self.candidate.quota.into_iter().flat_map(|quota| &quota.windows);
        windows.filter(move |window| windows::applies(window, model))
    }

    fn quota_fact(&self, window: &QuotaWindow) -> QuotaFact {
        QuotaFact {
            label: bounded(&window.label),
            observed_at: self.candidate.quota.map(|quota| quota.generated_at.clone()),
            remaining_percent: left(window),
            resets_at: window.resets_at.clone(),
            scope: scope_of(window),
        }
    }

    fn declared(&self, evaluation: Option<&Evaluation>, holding: &Holding<'_>) -> Draft {
        let (candidate, question) = (self.candidate, self.question);
        let annotation = self.annotation();
        let mut against = Against::default();
        for reason in evaluation.into_iter().flat_map(|found| &found.exclusions) {
            against.add(blocker_of(reason, candidate.identity.state), reason);
        }
        if evaluation.is_none() {
            against.add(RouteBlocker::Other, "The route was not evaluated.");
        }
        let unsettled: Vec<&str> = Unsettled::of(candidate).into_iter().map(Unsettled::label).collect();
        if !unsettled.is_empty() {
            against.add(
                RouteBlocker::UnsettledFact,
                format!("Missing or stale: {}.", unsettled.join(", ")),
            );
        }
        let facts = RouteFacts {
            account_scope: candidate.account_scope,
            context: annotation.map(|route| route.context),
            harness: candidate.harness,
            provider: provider_of(candidate.harness),
        };
        let policy = holding.judge(facts, annotation, &question.settings.defaults);
        for (blocker, sentence) in policy.blockers.iter().zip(&policy.exclusions) {
            against.add(*blocker, sentence);
        }
        let mut route = self.route(policy.requirements);
        self.add_demands(&route, &mut against);
        route.admissible = against.blockers.is_empty();
        route.blockers = against.blockers;
        route.exclusions = bounded_list(against.exclusions);
        route.context = facts.context;
        route.effort = candidate
            .declaration
            .and_then(|declaration| declaration.effort.as_deref())
            .map(bounded);
        route.label = bounded(&annotation.and_then(|route| route.label.clone()).unwrap_or_else(|| {
            format!(
                "{} · {} · {}",
                candidate.harness.as_str(),
                candidate.account_scope.unwrap_or("unknown account"),
                candidate.model.unwrap_or("default model")
            )
        }));
        let unknown = evaluation.into_iter().flat_map(|found| found.missing.iter().cloned());
        let missing = unsettled.into_iter().map(str::to_owned).chain(unknown);
        route.missing = bounded_list(missing.collect());
        let (advantages, limits) = self.for_and_against(route.provider);
        route.advantages = bounded_list(advantages);
        route.limits = bounded_list(limits);
        self.draft(route)
    }

    /// What the rules ask of the route beyond being a sound one: who is signed in, what is left, and who else is at it.
    fn add_demands(&self, route: &Route, against: &mut Against) {
        let (candidate, question, asked) = (self.candidate, self.question, route.requirements);
        let state = candidate.identity.state;
        if asked.identity_evidence == IdentityEvidence::Observed && state != IdentityState::Confirmed {
            against.add(
                RouteBlocker::IdentityEvidence,
                format!(
                    "Policy requires an observed account identity; this route's identity is {}.",
                    state.as_str()
                ),
            );
        }
        if state == IdentityState::Contradicted && !against.blockers.contains(&RouteBlocker::IdentityChanged) {
            against.add(
                RouteBlocker::IdentityChanged,
                "The signed-in account contradicts the pinned declaration.",
            );
        }
        for window in self.windows() {
            if let Some(left) = left(window).filter(|left| *left < asked.reserve_percent) {
                against.add(
                    RouteBlocker::Reserve,
                    format!(
                        "Quota window {}: {}% remaining is below the {}% reserve.",
                        window.label,
                        number(left),
                        number(asked.reserve_percent)
                    ),
                );
            }
        }
        let read_at = self.quota_read_at();
        if let Some((read_at, changed_at)) = read_at.zip(self.account_changed_at())
            && read_at < changed_at
        {
            against.add(
                RouteBlocker::QuotaBeforeAccountChange,
                format!(
                    "Quota observed {read_at} predates the account change observed {changed_at}; a new quota observation \
                     is required."
                ),
            );
        }
        if route.live_jobs_in_pool >= asked.max_concurrent {
            against.add(
                RouteBlocker::PoolBusy,
                format!(
                    "Pool {} runs {} reserving job(s); the limit is {}.",
                    route.pool_id, route.live_jobs_in_pool, asked.max_concurrent
                ),
            );
        }
        let attempts = question.reservations.attempts_in_chain;
        if let Some(job) = question.request.retry_of
            && attempts >= asked.max_attempts
        {
            against.add(
                RouteBlocker::AttemptsExhausted,
                format!(
                    "The retry chain of {job} already counts {attempts} attempt(s); the limit is {}.",
                    asked.max_attempts
                ),
            );
        }
    }
}

impl<'a> Judge<'_, 'a> {
    /// What the settings say of the account behind the route.
    fn annotation(&self) -> Option<&'a RouteDeclaration> {
        let candidate = self.candidate;
        self.question.settings.routes.iter().find(|route| {
            route.harness == candidate.harness
                && Some(route.account_scope.as_str()) == candidate.account_scope
                && route.machine_id == candidate.machine_id
        })
    }

    /// The entry of the catalogue about its model.
    fn model(&self, provider: ModelProvider) -> Option<&'a Model> {
        let model = self.candidate.model?;
        let is_same = |name: &str| is_same_text(name, model);
        self.question.settings.models.iter().find(|entry| {
            entry.provider == provider
                && (is_same(&entry.native_id) || is_same(&entry.id) || entry.alias.as_deref().is_some_and(is_same))
        })
    }

    fn quota_read_at(&self) -> Option<Instant> {
        Instant::parse(&self.candidate.quota?.generated_at)
    }

    /// The later one, as they are written, of what the kept observations show and what the store remembers.
    fn account_changed_at(&self) -> Option<Instant> {
        let (candidate, question) = (self.candidate, self.question);
        let is_same =
            |harness: ExecutorHarness, machine: &str| harness == candidate.harness && machine == candidate.machine_id;
        let remembered = question
            .account_changes
            .iter()
            .rfind(|change| is_same(change.harness, &change.machine_id))
            .and_then(|change| change.changed_at);
        let observations = question.known.executors.iter();
        let observed = observed_change(observations.filter(|one| is_same(one.harness, &one.machine_id)));
        [observed, remembered]
            .into_iter()
            .flatten()
            .max_by_key(ToString::to_string)
    }

    fn for_and_against(&self, provider: ModelProvider) -> (Vec<String>, Vec<String>) {
        let (candidate, question) = (self.candidate, self.question);
        let (mut advantages, mut limits) = (Vec::new(), Vec::new());
        let task = question.request.task_category;
        if let Some(model) = self.model(provider) {
            if model.recommended_for.contains(&task) {
                advantages.push(declared(model, "recommended for", task));
            }
            if model.discouraged_for.contains(&task) {
                limits.push(declared(model, "discouraged for", task));
            }
        }
        let identity = &candidate.identity;
        if identity.state == IdentityState::Confirmed {
            let at = identity
                .observed_at
                .map_or_else(|| "unknown time".to_owned(), |at| at.to_string());
            advantages.push(format!("Account identity confirmed by the current observation ({at})"));
        }
        for (window, _) in self.near_resets() {
            let at = window.resets_at.as_deref().unwrap_or_default();
            advantages.push(format!("observed reset of {} at {at}; preference", window.label));
        }
        if self.shares_with > 0 {
            limits.push(format!(
                "Shares pool {} with {} other model route(s): models of one account share one quota resource",
                candidate.resource, self.shares_with
            ));
        }
        let held = (question.controls)(candidate.harness);
        advantages.extend(
            held.controls
                .iter()
                .map(|control| format!("Read-only control: {control}")),
        );
        limits.extend(held.limits.iter().map(|limit| (*limit).to_owned()));
        if identity.state == IdentityState::NotObservable {
            limits.push("Account identity not observable for this harness; bound by the declaration only".to_owned());
        }
        (advantages, limits)
    }

    /// The windows that begin anew after now, and when.
    fn resets(&self) -> impl Iterator<Item = (&QuotaWindow, i64)> {
        let now = self.question.known.now.ms();
        self.windows().filter_map(move |window| {
            let at = Instant::parse(window.resets_at.as_deref()?)?.ms();
            (at > now).then_some((window, at))
        })
    }

    /// Those that do so soon enough for the settings to prefer the route.
    fn near_resets(&self) -> impl Iterator<Item = (&QuotaWindow, i64)> {
        let minutes = self.question.settings.preferences.near_reset_minutes;
        let now = self.question.known.now.ms();
        self.resets()
            .filter(move |(_, at)| minutes.is_some_and(|minutes| is_within(minutes, now, *at)))
    }

    fn draft(&self, route: Route) -> Draft {
        let (candidate, question) = (self.candidate, self.question);
        let preferences = &question.settings.preferences;
        let observed = question
            .known
            .executors
            .iter()
            .filter(|one| one.harness == candidate.harness && one.machine_id == candidate.machine_id)
            .map(|one| one.observed_at)
            .max_by_key(ToString::to_string);
        let first_reset = self.resets().map(|(_, at)| at).min();
        let expiries = [
            observed.map(|at| at.ms() + EXECUTOR_FRESH_MS),
            self.quota_read_at().map(|at| at.ms() + QUOTA_FRESH_MS),
            first_reset,
        ];
        Draft {
            expiries: expiries.into_iter().flatten().collect(),
            harness_rank: place(&preferences.harnesses, |one| *one == candidate.harness),
            model_rank: candidate.model.map_or(usize::MAX, |model| {
                place(&preferences.models, |one| is_same_text(one, model))
            }),
            next_reset: self.near_resets().map(|(_, at)| at).min().unwrap_or(i64::MAX),
            route,
        }
    }
}

/// The first observation of the account that is signed in now, when another one was seen before it. They are put in the
/// order in which their dates are written: one after the year 9999 comes first.
fn observed_change<'o>(observations: impl Iterator<Item = &'o ExecutorObservation>) -> Option<Instant> {
    let mut sorted: Vec<&ExecutorObservation> = observations.collect();
    sorted.sort_by_cached_key(|one| one.observed_at.to_string());
    let account = |one: &&ExecutorObservation| one.account_fingerprint.clone();
    let current = sorted.last().and_then(account)?;
    let is_current = |one: &&ExecutorObservation| one.account_fingerprint.as_ref() == Some(&current);
    let start = sorted.iter().rposition(|one| !is_current(one))? + 1;
    let was_other = sorted[..start].iter().filter_map(account).any(|other| other != current);
    was_other.then(|| sorted[start].observed_at)
}

fn declared(model: &Model, what: &str, task: TaskCategory) -> String {
    format!(
        "Declared {what} {} (operator declaration, declaredAt {}; resolved version {})",
        task.as_str(),
        model.declared_at,
        model.resolved_version.as_deref().unwrap_or("unknown")
    )
}

/// Whether something happens at most that many minutes after `now`. The end is a date, so it is rounded as one: a part of
/// a millisecond that is lost there is not looked for.
#[expect(clippy::cast_precision_loss, reason = "a date is within the exact doubles")]
fn is_within(minutes: f64, now: i64, at: i64) -> bool {
    at as f64 <= now as f64 + minutes * 60_000.0
}

/// A number as the clients write it, `1e-7` for one ten-millionth.
fn number(number: f64) -> String {
    stringify(&Value::from(number))
}

/// How early something stands in a list of preferences.
fn place<T>(preferred: &[T], is_it: impl Fn(&T) -> bool) -> usize {
    preferred.iter().position(is_it).unwrap_or(usize::MAX)
}

/// What a limit is about, as the pages tell it.
pub(super) const fn scope_of(window: &QuotaWindow) -> &'static str {
    match window.scope {
        QuotaWindowScope::Model => "model",
        QuotaWindowScope::Unknown => "unknown",
        QuotaWindowScope::Global | QuotaWindowScope::Provider => "account",
    }
}

/// How much of a limit is left, in percent.
fn left(window: &QuotaWindow) -> Option<f64> {
    window
        .remaining_percent
        .or_else(|| window.used_percent.map(|used| (100.0 - used).max(0.0)))
}

/// The word for a reason that the constraints of any review give as a sentence.
fn blocker_of(reason: &str, identity: IdentityState) -> RouteBlocker {
    let reason = reason.to_lowercase();
    let says = |words: &[&str]| words.iter().any(|word| reason.contains(word));
    if says(&["account identity"]) {
        return match identity {
            IdentityState::Contradicted => RouteBlocker::IdentityChanged,
            IdentityState::Confirmed
            | IdentityState::NotObservable
            | IdentityState::Unobserved
            | IdentityState::Unpinned => RouteBlocker::Identity,
        };
    }
    if says(&["authorization", "forbidden"]) {
        return RouteBlocker::Authorization;
    }
    if says(&["subscription", "billing"]) {
        return RouteBlocker::Subscription;
    }
    if says(&["availab"]) {
        return RouteBlocker::Availability;
    }
    if says(&["capability", "quality"]) {
        return RouteBlocker::Capability;
    }
    if says(&["quota", "account scope"]) {
        return RouteBlocker::Quota;
    }
    RouteBlocker::Other
}

pub(super) const fn provider_of(harness: ExecutorHarness) -> ModelProvider {
    match harness {
        ExecutorHarness::ClaudeCode => ModelProvider::Anthropic,
        ExecutorHarness::Codex => ModelProvider::OpenAi,
    }
}

pub(super) fn bounded(text: &str) -> String {
    if is_longer(text, MAX_TEXT) {
        format!("{}…", cut(text, MAX_TEXT - 1))
    } else {
        text.to_owned()
    }
}

/// Each once, the first ones, and none too long.
pub(super) fn bounded_list(values: Vec<String>) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    for value in values {
        if kept.len() < MAX_ENTRIES && !kept.contains(&value) {
            kept.push(value);
        }
    }
    kept.iter().map(|value| bounded(value)).collect()
}

/// What becomes of a choice that somebody made.
#[derive(Clone, Debug, PartialEq)]
pub enum Decision {
    Abstained,
    Allowed(Box<Route>),
    Refused(Refusal),
}

/// Whether the choice `selection` may begin at `now`. `cited` is the qualification that it names, as it was stored, and
/// `fresh` one of the same request that was made just now. `request_digest` is the one of the request that would begin.
///
/// The digest and the time are not taken from `fresh`, which cannot vouch for itself. A route that the cited one never
/// offered is refused, whatever the fresh one says.
///
/// What was stored is not judged here. Whoever reads it refuses what the TypeScript application does not read again, such
/// as an id of a route or a declared path of more than 300 characters.
pub fn decide(
    selection: &Selection,
    cited: Option<&Qualification>,
    fresh: &Qualification,
    request_digest: &str,
    now: Instant,
) -> Decision {
    let cited = cited.map(|q| Citation {
        purpose: q.purpose,
        digest: &q.request.digest,
        qualification_id: &q.qualification_id,
        valid_until: q.valid_until,
        admissible_route_ids: q.admissible_route_ids.iter().map(String::as_str).collect(),
        policy_revision: &q.versions.policy_revision,
        commits: commits(q),
    });
    decide_cited(selection, cited.as_ref(), fresh, request_digest, now)
}

/// The facts a launch uses from either a new qualification or a checked copy from storage.
pub(super) struct Citation<'a> {
    pub purpose: QualificationPurpose,
    pub digest: &'a str,
    pub qualification_id: &'a str,
    pub valid_until: Instant,
    pub admissible_route_ids: Vec<&'a str>,
    pub policy_revision: &'a str,
    pub commits: Option<(&'a str, &'a str)>,
}

fn commits(of: &Qualification) -> Option<(&str, &str)> {
    of.scope
        .as_ref()
        .map(|scope| (scope.base_sha.as_str(), scope.head_sha.as_str()))
}

pub(super) fn decide_cited(
    selection: &Selection,
    cited: Option<&Citation<'_>>,
    fresh: &Qualification,
    request_digest: &str,
    now: Instant,
) -> Decision {
    let refuse = |reason: JobRefusal, message: String| Decision::Refused(Refusal { message, reason });
    let Selection::Choice(Choice {
        qualification_id,
        route_id,
        ..
    }) = selection
    else {
        return Decision::Abstained;
    };
    let Some(cited) = cited else {
        let message = format!("No qualification {qualification_id} is known on this machine; qualify first.");
        return refuse(JobRefusal::QualificationUnknown, message);
    };
    if cited.purpose != QualificationPurpose::Delegation {
        let message = "The cited qualification was a simulation; a launch needs a qualification made for delegation.";
        return refuse(JobRefusal::QualificationMismatch, message.to_owned());
    }
    if cited.digest != request_digest || cited.qualification_id != *qualification_id {
        let message = "The cited qualification was made for another request or is not the one the selection names.";
        return refuse(JobRefusal::QualificationMismatch, message.to_owned());
    }
    // The launch contract orders canonical strings, even for signed years where time runs in a different order.
    let until = cited.valid_until.to_string();
    if now.to_string() > until {
        let message = format!("The cited qualification expired at {until}; qualify again.");
        return refuse(JobRefusal::QualificationExpired, message);
    }
    if !cited.admissible_route_ids.contains(&route_id.as_str()) {
        let message = format!("Route {route_id} was not offered by the cited qualification.");
        return refuse(JobRefusal::RouteNotAdmissible, message);
    }
    if let Some(refusal) = &fresh.refusal {
        return Decision::Refused(refusal.clone());
    }
    if fresh.versions.policy_revision != cited.policy_revision {
        let message = "The routing or delegation configuration changed since the qualification; qualify again.";
        return refuse(JobRefusal::PolicyChanged, message.to_owned());
    }
    if commits(fresh).is_none() || commits(fresh) != cited.commits {
        let message = "The revisions no longer resolve to the frozen scope of the qualification; qualify again.";
        return refuse(JobRefusal::ScopeChanged, message.to_owned());
    }
    let Some(route) = fresh.routes.iter().find(|route| route.route_id == *route_id) else {
        let message = format!("Route {route_id} is no longer listed for this request.");
        return refuse(JobRefusal::RouteNotAdmissible, message);
    };
    if route.admissible {
        return Decision::Allowed(Box::new(route.clone()));
    }
    let exclusions = route.exclusions.join(" ");
    let reason = match route.blockers[..] {
        [RouteBlocker::AttemptsExhausted] => JobRefusal::AttemptsExhausted,
        [RouteBlocker::IdentityChanged] => JobRefusal::IdentityChanged,
        [RouteBlocker::PoolBusy] => JobRefusal::PoolBusy,
        _ => {
            let message = format!("Route {route_id} is no longer admissible: {exclusions}");
            return refuse(JobRefusal::RouteNotAdmissible, message);
        }
    };
    refuse(reason, exclusions)
}
