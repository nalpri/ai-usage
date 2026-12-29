//! Whether a route can take a review now, and every reason why not.

use std::collections::{HashMap, HashSet};

use ai_usage_control::routing::IdentityState;
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::codex::is_availability_window;
use ai_usage_domain::quota::instant::instant_ms;
use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::status::{ProviderStatus, ProviderStatusSource};
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};

use super::candidates::{Availability, Candidate, Freshness, QUOTA_FRESH_MS, account_of, family_of, without_repeats};
use super::reading::is_sound;
use super::{Target, is_id, windows};

/// More are not judged at all: a part of them would look like the whole.
pub(crate) const MAX_CANDIDATES: usize = 128;
const MAX_WINDOWS: usize = 64;

/// What was found of a route. Nothing here allows anything: it says what stands against it.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Evaluation {
    /// Why it cannot take the review, in sentences. It can when there is none.
    pub exclusions: Vec<String>,
    /// What is not known, whether or not it stands in the way.
    pub missing: Vec<String>,
}

/// Judges every route, in their order, which is the one of their ids where [`candidates`](super::candidates::candidates)
/// finds them. When something is wrong with the question itself none of them is, and the sentences say what.
pub fn evaluate(candidates: &[Candidate<'_>], target: &Target, now: Instant) -> Result<Vec<Evaluation>, Vec<String>> {
    let refusals = refusals(candidates.len(), target);
    if !refusals.is_empty() {
        return Err(refusals);
    }
    let question = Question {
        now,
        repeated: repeated_ids(candidates),
        shared: shared_limits(candidates),
        target,
    };
    let evaluations = candidates.iter().map(|candidate| Evaluation::of(candidate, &question));
    Ok(evaluations.collect())
}

/// Why nothing is judged.
fn refusals(candidates: usize, target: &Target) -> Vec<String> {
    let mut refusals = Vec::new();
    if candidates > MAX_CANDIDATES {
        refusals.push(format!(
            "Routing accepts at most {MAX_CANDIDATES} candidates; no subset was silently selected."
        ));
    }
    if !target.is_named() {
        refusals.push(
            "The request must name one exact session or checkout and require a review-capable read-only review."
                .to_owned(),
        );
    }
    refusals
}

/// What is asked of each route, with what only shows when they are seen together.
struct Question<'q> {
    now: Instant,
    /// The ids of more than one route. None of them is taken: nothing says which one is meant.
    repeated: HashSet<&'q str>,
    /// The limits that more than one account would have for itself.
    shared: HashSet<Limits<'q>>,
    target: &'q Target,
}

/// Whose limits a reading tells: the machine, the provider and the account.
type Limits<'q> = (&'q str, &'q str, Option<&'q str>);

fn limits_of(quota: &ProviderStatus) -> Limits<'_> {
    let (family, account) = account_of(quota);
    (&quota.machine_id, family, account)
}

fn repeated_ids<'q>(candidates: &'q [Candidate<'_>]) -> HashSet<&'q str> {
    let mut seen = HashSet::new();
    let ids = candidates.iter().map(|candidate| candidate.id.as_str());
    ids.filter(|id| !seen.insert(*id)).collect()
}

/// The models of one account are one owner.
fn shared_limits<'q>(candidates: &'q [Candidate<'_>]) -> HashSet<Limits<'q>> {
    let mut owners = HashMap::new();
    let owned = candidates.iter().filter_map(|candidate| {
        let limits = limits_of(candidate.quota?);
        let first = *owners.entry(limits).or_insert(&candidate.resource);
        (*first != candidate.resource).then_some(limits)
    });
    owned.collect()
}

impl Evaluation {
    fn of(candidate: &Candidate<'_>, question: &Question<'_>) -> Self {
        let mut found = Self::default();
        found.look_at_route(candidate, question);
        found.look_at_identity(candidate);
        found.look_at_quota(candidate, question.now);
        Self {
            exclusions: without_repeats(found.exclusions),
            missing: without_repeats(found.missing),
        }
    }

    pub fn is_eligible(&self) -> bool {
        self.exclusions.is_empty()
    }

    fn exclude(&mut self, reason: impl Into<String>) {
        self.exclusions.push(reason.into());
    }

    fn miss(&mut self, what: impl Into<String>) {
        self.missing.push(what.into());
    }

    /// Something that a review cannot do without.
    fn need(&mut self, is_known: bool, what: &str) {
        if !is_known {
            self.miss(what);
            self.exclude(format!("{what} is not established."));
        }
    }

    fn look_at_route(&mut self, candidate: &Candidate<'_>, question: &Question<'_>) {
        let declaration = candidate.declaration;
        if !is_id(&candidate.id) || question.repeated.contains(candidate.id.as_str()) {
            self.exclude("Candidate identity is invalid or duplicated.");
        }
        self.need(is_id(candidate.machine_id), "Candidate machine");
        if candidate.machine_id != question.target.machine_id {
            self.exclude("Candidate machine cannot access this machine-scoped session.");
        }
        if declaration.is_some_and(|declaration| !declaration.is_allowed) {
            self.exclude("Read-only review is forbidden for this candidate.");
        } else {
            self.need(declaration.is_some(), "Review authorization");
        }
        let authorized = candidate.authorized_target.as_ref();
        self.need(authorized.is_some(), "Authorization bound to a target");
        if authorized.is_some_and(|authorized| !authorized.is_same_as(question.target)) {
            self.exclude("Authorization belongs to a different target.");
        }
        if candidate.is_paid_by_use {
            self.exclude(
                "API billing observed from the CLI sign-in contradicts the declared subscription; outside the \
                 subscription-only policy.",
            );
        } else if declaration.is_some_and(|declaration| !declaration.is_subscription) {
            self.exclude("API billing is outside the subscription-only policy.");
        } else {
            self.need(declaration.is_some(), "Verified subscription billing");
        }
        if candidate.availability == Availability::Unavailable {
            self.exclude("Candidate is unavailable.");
        } else {
            self.need(
                candidate.availability == Availability::Available,
                "Candidate availability",
            );
        }
        self.need(
            declaration.is_some_and(|declaration| declaration.can_review),
            "Read-only review capability",
        );
        self.need(declaration.is_some(), "Review-capable quality");
        let evidence = &candidate.evidence;
        self.need(is_id(&evidence.source), "Candidate evidence source");
        self.need(evidence.said_at.is_some(), "Candidate evidence observation time");
        if evidence.said_at.is_some_and(|at| at > question.now) {
            self.exclude("Candidate evidence is dated after the reference time.");
        }
        if candidate.model.is_none() {
            self.miss("Model was not observed (optional for global quota windows).");
        }
        if declaration.is_none_or(|declaration| declaration.effort.is_none()) {
            self.miss("Effort was not observed (optional).");
        }
        let limits = candidate.quota.map(limits_of);
        if limits.is_some_and(|limits| question.shared.contains(&limits)) {
            self.exclude("Quota scope is attributed to multiple candidates; attribution is ambiguous.");
        }
    }

    /// An account that is declared has to be the one that is signed in, and one that the client tells has to be declared.
    fn look_at_identity(&mut self, candidate: &Candidate<'_>) {
        if candidate.declaration.is_none() {
            return;
        }
        let identity = &candidate.identity;
        let observed = identity.observed.as_deref().unwrap_or_default();
        match identity.state {
            IdentityState::Confirmed => {}
            IdentityState::Contradicted => self.exclude(format!(
                "Account identity contradicts the declaration: the CLI reports account {observed} (observed {}), the \
                 declaration pins {}.",
                identity.observed_at.map(|at| at.to_string()).unwrap_or_default(),
                identity.declared.as_deref().unwrap_or_default()
            )),
            // Without a fresh look at the client, its availability names what is missing already.
            IdentityState::Unobserved if candidate.availability_freshness == Freshness::Fresh => {
                self.need(false, "Account identity observation for the pinned account");
            }
            IdentityState::Unobserved => self.miss("Account identity awaits a current executor observation."),
            IdentityState::Unpinned => {
                self.miss("Account identity pin");
                self.exclude(format!(
                    "Account identity {observed} is observed but not pinned by the declaration; nothing ties the \
                     signed-in account to this route."
                ));
            }
            IdentityState::NotObservable => self.miss(
                "Account identity is not observable for this harness; the binding rests on the single declaration.",
            ),
        }
    }

    fn look_at_quota(&mut self, candidate: &Candidate<'_>, now: Instant) {
        let Some(quota) = candidate.quota else {
            self.need(false, "Quota observation");
            return;
        };
        if quota.windows.len() > MAX_WINDOWS || !is_sound(quota, now) {
            self.exclude("Quota observation is invalid or exceeds the window budget.");
            return;
        }
        let read_at = Instant::parse(&quota.generated_at);
        self.need(read_at.is_some(), "Valid quota observation time");
        if read_at.is_some_and(|at| at > now) {
            self.exclude("Quota observation is dated after the reference time.");
        }
        let (family, account) = account_of(quota);
        if family != family_of(candidate.harness) {
            self.exclude("Quota provider does not match the candidate harness.");
        }
        if quota.machine_id != candidate.machine_id {
            self.exclude("Quota machine does not match the candidate machine.");
        }
        self.look_at_account(candidate, account);
        let is_read = matches!(
            quota.source,
            ProviderStatusSource::LiveApi | ProviderStatusSource::LocalHistory
        );
        if !is_read {
            self.exclude("Quota source is not an observed provider or session-log reading.");
        }
        let state = state_at(quota, now);
        // A provider is partly known when one of its windows is blocked or cannot be judged. Each window is looked at
        // below, so that one of a single model leaves the others of the account.
        let is_codex = family == family_of(ExecutorHarness::Codex);
        let is_of_window = |window: &QuotaWindow| window.blocked || (is_codex && is_availability_window(&window.id));
        let is_partly_known = state == QuotaState::Partial && quota.windows.iter().any(is_of_window);
        if state != QuotaState::Ok && !is_partly_known {
            self.exclude(format!(
                "Quota observation is {}; current capacity is not established.",
                state.as_str()
            ));
        }
        self.need(!quota.windows.is_empty(), "Usable quota windows");
        let mut seen = HashSet::new();
        for window in &quota.windows {
            if !seen.insert(&window.id) {
                self.exclude("Quota observation contains duplicate window identities.");
            }
            self.look_at_window(window, candidate.model, now);
        }
    }

    /// Limits that name no account are bound by a declaration alone, and those that name one are of that one.
    fn look_at_account(&mut self, candidate: &Candidate<'_>, of_limits: Option<&str>) {
        let own = candidate.account_scope.filter(|account| is_id(account));
        let is_bound = own.is_some() && (of_limits.is_some() || candidate.declaration.is_some());
        self.need(is_bound, "Known account scope for quota attribution");
        if is_bound && of_limits.is_some() && of_limits != own {
            self.exclude("Quota account scope does not match the candidate account.");
        }
    }

    fn look_at_window(&mut self, window: &QuotaWindow, model: Option<&str>, now: Instant) {
        let label = format!("Quota window {}", window.label);
        let is_of_model = window.scope == QuotaWindowScope::Model;
        match model.filter(|model| !model.is_empty()) {
            Some(model) if is_of_model && !windows::model_words(window).is_empty() => {
                if !windows::names(window, model) {
                    self.miss(format!("{label} applies to another model than {model}; not counted."));
                    return;
                }
            }
            _ if is_of_model || window.scope == QuotaWindowScope::Unknown => {
                self.need(false, &format!("{label} applicability to this model"));
            }
            _ => {}
        }
        let used = window
            .used_percent
            .or_else(|| window.remaining_percent.map(|left| 100.0 - left));
        self.need(used.is_some(), &format!("{label} capacity"));
        if window.blocked || used.is_some_and(|used| used >= 100.0) {
            self.exclude(format!("{label} is exhausted or blocked."));
        }
        let both = window.used_percent.zip(window.remaining_percent);
        if both.is_some_and(|(used, left)| (used + left - 100.0).abs() > 0.001) {
            self.exclude(format!("{label} has contradictory used and remaining percentages."));
        }
        let reset = window.resets_at.as_deref().and_then(Instant::parse);
        self.need(reset.is_some(), &format!("{label} reset time"));
        if reset.is_some_and(|reset| reset <= now) {
            self.exclude(format!(
                "{label} has crossed its observed reset; a new observation is required."
            ));
        }
    }
}

/// What a reading is worth by now. One that said why there is nothing to know keeps its reason.
fn state_at(quota: &ProviderStatus, now: Instant) -> QuotaState {
    let has_age = matches!(
        quota.source,
        ProviderStatusSource::LiveApi | ProviderStatusSource::LocalHistory
    ) && matches!(quota.state, QuotaState::Ok | QuotaState::Partial);
    let read_at = instant_ms(&quota.generated_at).filter(|_| has_age);
    if read_at.is_some_and(|at| now.ms() - at > QUOTA_FRESH_MS) {
        QuotaState::Stale
    } else {
        quota.state
    }
}
