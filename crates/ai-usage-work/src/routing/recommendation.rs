//! Which route a review would take by itself, and whether everything that this rests on is known now.

use ai_usage_control::bounds;
use ai_usage_control::routing as told;
use ai_usage_control::routing::IdentityState;
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output;
use ai_usage_domain::quota::window::QuotaWindowScope;
use ai_usage_domain::text::{cut, is_longer};

use super::candidates::{Candidate, Freshness, Known, candidates};
use super::evaluation::Evaluation;
use super::{Target, is_id};

/// More are not judged at all: a part of them would look like the whole.
pub(crate) const MAX_CANDIDATES: usize = 128;
const PREFERRED: ExecutorHarness = ExecutorHarness::ClaudeCode;
/// Of what is told.
const MAX_TOLD: usize = 8;
const MAX_ENTRIES: usize = 12;
const MAX_TEXT: usize = 480;

/// A fact that a route rests on, and that is not known or not known any more.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Unsettled {
    AccountScope,
    Authorization,
    Subscription,
    Availability,
    Capabilities,
    Quality,
    Quota,
    Identity,
    /// The client tells its account, and the declaration does not name it.
    IdentityPin,
}

impl Unsettled {
    /// In the order in which they are told.
    pub(crate) fn of(candidate: &Candidate<'_>) -> Vec<Self> {
        let is_declared = candidate.declaration.is_some();
        let is_fresh = |freshness: Freshness| freshness == Freshness::Fresh;
        let identity = match candidate.identity.state {
            _ if !is_declared => None,
            IdentityState::Unpinned => Some(Self::IdentityPin),
            IdentityState::Unobserved => is_fresh(candidate.availability_freshness).then_some(Self::Identity),
            IdentityState::Confirmed | IdentityState::Contradicted | IdentityState::NotObservable => None,
        };
        let facts = [
            (candidate.account_scope.is_some(), Self::AccountScope),
            (is_declared, Self::Authorization),
            // What a client says of how it is paid was seen now.
            (is_declared, Self::Subscription),
            (is_fresh(candidate.availability_freshness), Self::Availability),
            (is_declared, Self::Capabilities),
            (is_declared, Self::Quality),
            (is_fresh(candidate.quota_freshness), Self::Quota),
        ];
        let unsettled = facts
            .into_iter()
            .filter(|(is_settled, _)| !is_settled)
            .map(|(_, fact)| fact);
        unsettled.chain(identity).collect()
    }

    pub(crate) const fn label(self) -> &'static str {
        match self {
            Self::AccountScope => "account scope",
            Self::Authorization => "authorization declaration",
            Self::Subscription => "subscription declaration",
            Self::Availability => "executor availability observation",
            Self::Capabilities => "capability declaration",
            Self::Quality => "quality declaration",
            Self::Quota => "quota observation",
            Self::Identity => "account identity observation",
            Self::IdentityPin => "account identity pin (routing.executors[].accountFingerprint)",
        }
    }

    /// Whether a reason against a route comes of this fact alone, as far as its words say.
    fn explains(self, reason: &str) -> bool {
        let reason = reason.to_lowercase();
        let words: &[&str] = match self {
            Self::AccountScope => &["account scope"],
            Self::Authorization => &["authorization", "forbidden"],
            Self::Subscription => &["subscription", "billing"],
            Self::Availability => &["availab"],
            Self::Capabilities => &["capability"],
            Self::Quality => &["quality"],
            Self::Quota => &["quota"],
            Self::Identity | Self::IdentityPin => &["account identity"],
        };
        words.iter().any(|word| reason.contains(word))
    }
}

/// The route that a review would take, with every other one and why it does not.
#[derive(Debug)]
pub struct Recommendation<'a> {
    /// In the order of their ids. When something is wrong with the question itself, none of them is judged.
    routes: Vec<(Candidate<'a>, Option<Evaluation>)>,
    chosen: Option<usize>,
    now: Instant,
    /// In sentences that a person reads.
    reasons: Vec<String>,
}

impl<'a> Recommendation<'a> {
    pub fn of(known: Known<'a>, target: &Target) -> Self {
        let candidates = candidates(known, target);
        let refusals = refusals(candidates.len(), target);
        let is_refused = !refusals.is_empty();
        let routes: Vec<_> = candidates
            .into_iter()
            .map(|candidate| {
                let evaluation = (!is_refused).then(|| Evaluation::of(&candidate, target, known.now));
                (candidate, evaluation)
            })
            .collect();
        let mut recommendation = Self {
            chosen: None,
            now: known.now,
            reasons: refusals,
            routes,
        };
        if !is_refused {
            recommendation.choose();
        }
        recommendation
    }

    /// The preferred client first, then the order of the ids.
    fn choose(&mut self) {
        let eligible = || {
            self.routes
                .iter()
                .enumerate()
                .filter(|(_, (_, evaluation))| is_eligible(evaluation.as_ref()))
        };
        let preferred = eligible().find(|(_, (candidate, _))| candidate.harness == PREFERRED);
        let chosen = preferred.or_else(|| eligible().next());
        let mut reasons = vec!["Simulation only: no harness is started and no permission is granted.".to_owned()];
        if let Some((_, (candidate, _))) = chosen {
            reasons.push(format!(
                "Selected {}: all authorization, target, subscription, availability, capability, quality and quota \
                 constraints passed.",
                candidate.id
            ));
            reasons.push(format!(
                "Preference order: {}, then stable candidate identity.",
                PREFERRED.as_str()
            ));
            reasons.push(
                "Quota percentages are checked only against their own windows; offers are never compared by \
                 percentage."
                    .to_owned(),
            );
            reasons.extend(self.of_one_account(candidate));
        } else if self.routes.is_empty() {
            reasons.push(
                "No observed candidates are available; machine, account and execution qualification are missing."
                    .to_owned(),
            );
        } else {
            reasons.push(
                "No candidate satisfies every constraint and the explicit policy. See exclusions and missing data."
                    .to_owned(),
            );
        }
        self.chosen = chosen.map(|(index, _)| index);
        self.reasons = reasons;
    }

    fn of_one_account(&self, chosen: &Candidate<'_>) -> Option<String> {
        let models: Vec<&str> = self
            .routes
            .iter()
            .filter(|(candidate, _)| candidate.resource == chosen.resource)
            .map(|(candidate, _)| candidate.model.unwrap_or("unknown model"))
            .collect();
        if models.len() < 2 {
            return None;
        }
        let windows = chosen.quota.into_iter().flat_map(|quota| &quota.windows);
        let shared: Vec<&str> = windows
            .filter(|window| window.scope != QuotaWindowScope::Model)
            .map(|window| window.label.as_str())
            .collect();
        let bound = if shared.is_empty() {
            "No account-wide window was observed".to_owned()
        } else {
            format!(
                "The account-wide windows ({}) bound every model whichever runs",
                shared.join(", ")
            )
        };
        Some(format!(
            "{} are models of one account ({}): one quota resource, not separate reserves. {bound}; a model window \
             bounds only its own model.",
            models.join(", "),
            chosen.account_scope.unwrap_or("unknown")
        ))
    }

    pub fn chosen(&self) -> Option<&Candidate<'a>> {
        self.chosen
            .and_then(|index| self.routes.get(index))
            .map(|(candidate, _)| candidate)
    }

    /// A route with what stands against it.
    pub fn route(&self, id: &str) -> Option<(&Candidate<'a>, Option<&Evaluation>)> {
        let (candidate, evaluation) = self.routes.iter().find(|(candidate, _)| candidate.id == id)?;
        Some((candidate, evaluation.as_ref()))
    }

    pub fn reasons(&self) -> &[String] {
        &self.reasons
    }

    /// A choice is real when everything it rests on is declared or was seen lately. Without a choice, the first route
    /// that lacks one single fact is named with it: it may be the one once that is known.
    pub fn assess(&self) -> told::Recommendation {
        let named = |candidate: &Candidate<'_>, missing: Option<&str>| told::Recommendation {
            candidate_id: Some(candidate.id.clone()),
            kind: if missing.is_none() {
                told::RecommendationKind::Real
            } else {
                told::RecommendationKind::Conditional
            },
            missing: missing.map(str::to_owned),
        };
        if let Some(chosen) = self.chosen() {
            let missing = Unsettled::of(chosen).first().map(|fact| fact.label());
            return named(chosen, missing);
        }
        for (candidate, evaluation) in &self.routes {
            if let [fact] = Unsettled::of(candidate)[..]
                && let Some(evaluation) = evaluation
                && !evaluation.exclusions.is_empty()
                && evaluation.exclusions.iter().all(|reason| fact.explains(reason))
            {
                return named(candidate, Some(fact.label()));
            }
        }
        told::Recommendation {
            candidate_id: None,
            kind: told::RecommendationKind::None,
            missing: None,
        }
    }

    /// What is told of it, within the bounds of an answer. The chosen route comes first, and those that are left out are
    /// counted.
    pub fn tell(&self, executors: told::Executors) -> told::RoutingQualification {
        let chosen = self.chosen().map(|candidate| candidate.id.as_str());
        let mut ordered: Vec<_> = self
            .routes
            .iter()
            .filter(|(candidate, _)| is_id(&candidate.id))
            .collect();
        ordered.sort_by_key(|(candidate, _)| chosen != Some(candidate.id.as_str()));
        ordered.truncate(MAX_TOLD);
        let left_out = |kept: usize| self.routes.len().saturating_sub(kept) as u64;
        let recommendation = self.assess();
        let mut told = told::RoutingQualification {
            omitted_candidates: left_out(ordered.len()),
            candidates: ordered
                .into_iter()
                .map(|(candidate, evaluation)| tell(candidate, evaluation.as_ref()))
                .collect(),
            chosen_candidate_id: chosen.map(str::to_owned),
            executors,
            qualified_at: self.now.into(),
            reasons: bounded_list(&self.reasons),
            recommendation: told::Recommendation {
                missing: recommendation.missing.as_deref().map(bounded),
                ..recommendation
            },
        };
        while told.candidates.len() > 1 && is_too_large(&told) {
            told.candidates.pop();
            told.omitted_candidates = left_out(told.candidates.len());
        }
        told
    }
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

fn is_too_large(told: &told::RoutingQualification) -> bool {
    json_output::to_vec(told).is_ok_and(|text| text.len() > bounds::QUALIFICATION)
}

fn is_eligible(evaluation: Option<&Evaluation>) -> bool {
    evaluation.is_some_and(Evaluation::is_eligible)
}

fn tell(candidate: &Candidate<'_>, evaluation: Option<&Evaluation>) -> told::Candidate {
    let identity = &candidate.identity;
    let list =
        |texts: fn(&Evaluation) -> &Vec<String>| evaluation.map(|found| bounded_list(texts(found))).unwrap_or_default();
    told::Candidate {
        account_scope: candidate.account_scope.map(str::to_owned),
        actions: bounded_list(&candidate.actions),
        candidate_id: candidate.id.clone(),
        eligible: is_eligible(evaluation),
        exclusion_reasons: list(|found| &found.exclusions),
        harness: match candidate.harness {
            ExecutorHarness::ClaudeCode => told::ExecutorHarness::ClaudeCode,
            ExecutorHarness::Codex => told::ExecutorHarness::Codex,
        },
        identity: Some(told::CandidateIdentity {
            declared: identity.declared.clone(),
            observed: identity.observed.clone(),
            observed_at: identity.observed_at.map(Into::into),
            state: identity.state,
        }),
        missing_data: list(|found| &found.missing),
        model: candidate.model.map(bounded),
    }
}

fn bounded(text: &str) -> String {
    if is_longer(text, MAX_TEXT) {
        format!("{}…", cut(text, MAX_TEXT - 1))
    } else {
        text.to_owned()
    }
}

fn bounded_list(texts: &[String]) -> Vec<String> {
    texts.iter().take(MAX_ENTRIES).map(|text| bounded(text)).collect()
}
