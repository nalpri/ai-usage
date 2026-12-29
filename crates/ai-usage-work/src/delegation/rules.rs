//! Which rules hold for a checkout, and what they leave of a route.

use ai_usage_domain::delegation::{
    FactProvenance, IdentityEvidence, ModelProvider, RouteBlocker, RouteContext, RuleEffect,
};
use ai_usage_domain::executor::ExecutorHarness;
use serde::Serialize;

use super::settings::{Defaults, RouteDeclaration, RouteSelector, Rule};

/// Something that is known of a checkout, and where from.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Fact<T> {
    pub provenance: FactProvenance,
    /// In words that a person reads.
    pub source: String,
    pub value: Option<T>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutFacts {
    pub git_author_email: Fact<String>,
    pub github_account: Fact<String>,
    pub github_owners: Fact<Vec<String>>,
    pub repositories: Fact<Vec<String>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Applies {
    /// Something that the rule asks for is not known. It holds all the same, so that nothing is allowed by mistake.
    Assumed,
    Yes,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct AppliedRule {
    pub applies: Applies,
    pub effect: RuleEffect,
    pub id: String,
    pub reason: String,
}

/// The rules that hold for a checkout, in the order in which they are declared.
#[derive(Debug, Default)]
pub struct Holding<'a> {
    pub applied: Vec<AppliedRule>,
    /// What was taken for granted, in words that a person reads.
    pub assumptions: Vec<String>,
    rules: Vec<&'a Rule>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Outcome {
    No,
    /// It is not among those that are known, and there may be others.
    Partial,
    Unknown,
    Yes,
}

struct Condition<'a> {
    name: &'static str,
    outcome: Outcome,
    source: Option<&'a str>,
    text: String,
}

impl<'a> Holding<'a> {
    pub fn of(rules: &'a [Rule], checkout: &str, facts: &CheckoutFacts) -> Self {
        let mut holding = Self::default();
        for rule in rules {
            let conditions = conditions(rule, checkout, facts);
            if conditions.iter().any(|condition| condition.outcome == Outcome::No) {
                continue;
            }
            let open: Vec<_> = conditions
                .iter()
                .filter(|condition| condition.outcome != Outcome::Yes)
                .map(|condition| {
                    let name = format!("{} ({})", condition.name, condition.source.unwrap_or("no source"));
                    (name, condition.outcome == Outcome::Partial)
                })
                .collect();
            let reason = if conditions.is_empty() {
                "applies everywhere (no match condition)".to_owned()
            } else if open.is_empty() {
                format!(
                    "matches {}",
                    listed(&conditions, ", ", |condition| condition.text.clone())
                )
            } else {
                let told = listed(&open, ", ", |(name, is_partial)| {
                    format!("{name} {}", if *is_partial { "partly identified" } else { "unknown" })
                });
                format!("assumed to apply: {told}")
            };
            if !open.is_empty() {
                let told = listed(&open, " and ", |(name, is_partial)| {
                    format!(
                        "{name} is {}",
                        if *is_partial {
                            "only partly identified"
                        } else {
                            "unknown"
                        }
                    )
                });
                holding.assumptions.push(format!(
                    "Rule {} ({}) is assumed to apply because {told}; a known fact that contradicts it would lift the \
                     rule.",
                    rule.id,
                    rule.effect.as_str()
                ));
            }
            holding.applied.push(AppliedRule {
                applies: if open.is_empty() {
                    Applies::Yes
                } else {
                    Applies::Assumed
                },
                effect: rule.effect,
                id: rule.id.clone(),
                reason,
            });
            holding.rules.push(rule);
        }
        holding
    }
}

fn listed<T>(items: &[T], separator: &str, text: impl Fn(&T) -> String) -> String {
    items.iter().map(text).collect::<Vec<_>>().join(separator)
}

fn conditions<'a>(rule: &Rule, checkout: &str, facts: &'a CheckoutFacts) -> Vec<Condition<'a>> {
    let asked = &rule.conditions;
    let mut conditions = Vec::new();
    if let Some(directory) = &asked.checkout_path {
        conditions.push(Condition {
            name: "checkoutPath",
            outcome: if is_below(checkout, directory) {
                Outcome::Yes
            } else {
                Outcome::No
            },
            source: None,
            text: format!("checkoutPath under {directory}"),
        });
    }
    let one_of = |names: &Vec<String>, asked: &str| names.iter().any(|name| is_same_text(name, asked));
    let is = |name: &String, asked: &str| is_same_text(name, asked);
    if let Some(repository) = &asked.repository {
        conditions.push(Condition::of("repository", repository, &facts.repositories, one_of));
    }
    if let Some(owner) = &asked.github_owner {
        conditions.push(Condition::of("githubOwner", owner, &facts.github_owners, one_of));
    }
    if let Some(account) = &asked.github_account {
        conditions.push(Condition::of("githubAccount", account, &facts.github_account, is));
    }
    if let Some(address) = &asked.git_author_email {
        conditions.push(Condition::of("gitAuthorEmail", address, &facts.git_author_email, is));
    }
    conditions
}

impl<'a> Condition<'a> {
    fn of<T>(name: &'static str, asked: &str, fact: &'a Fact<T>, holds: impl Fn(&T, &str) -> bool) -> Self {
        let outcome = match &fact.value {
            None => Outcome::Unknown,
            Some(value) if holds(value, asked) => Outcome::Yes,
            Some(_) if fact.provenance == FactProvenance::Partial => Outcome::Partial,
            Some(_) => Outcome::No,
        };
        Self {
            name,
            outcome,
            source: Some(&fact.source),
            text: format!("{name} {asked}"),
        }
    }
}

pub(super) fn is_same_text(one: &str, other: &str) -> bool {
    one.to_lowercase() == other.to_lowercase()
}

/// Whether a path is the directory or something below it. Both are without slashes that say nothing.
pub(super) fn is_below(path: &str, directory: &str) -> bool {
    path.strip_prefix(directory)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/') || directory == "/")
}

/// The route of a review, as far as rules look at it.
#[derive(Clone, Copy, Debug)]
pub struct RouteFacts<'a> {
    pub account_scope: Option<&'a str>,
    pub context: Option<RouteContext>,
    pub harness: ExecutorHarness,
    pub provider: ModelProvider,
}

/// What a route has to keep to.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteRequirements {
    pub identity_evidence: IdentityEvidence,
    pub max_attempts: u32,
    pub max_concurrent: u32,
    pub reserve_percent: f64,
}

/// What the rules say of a route.
#[derive(Clone, Debug, PartialEq)]
pub struct RoutePolicy {
    /// Why it is not allowed, as words of a closed list and as sentences for a person.
    pub blockers: Vec<RouteBlocker>,
    pub exclusions: Vec<String>,
    pub requirements: RouteRequirements,
}

pub(super) const CONTEXT_UNDECLARED: &str =
    "Declare the context (professional or personal) of this route in Delegation › Routes";

impl Holding<'_> {
    pub fn judge(
        &self,
        route: RouteFacts<'_>,
        declared: Option<&RouteDeclaration>,
        defaults: &Defaults,
    ) -> RoutePolicy {
        let mut blockers = Vec::new();
        let mut exclusions = Vec::new();
        let mut exclude = |blocker: RouteBlocker, sentence: String| {
            blockers.push(blocker);
            exclusions.push(sentence);
        };
        let with = |effect: RuleEffect| self.rules.iter().copied().filter(move |rule| rule.effect == effect);
        if declared.is_none() || route.context.is_none() {
            exclude(RouteBlocker::ContextUndeclared, CONTEXT_UNDECLARED.to_owned());
        }
        let forbidding: Vec<&Rule> = with(RuleEffect::Forbid).filter(|rule| rule.is_about(route)).collect();
        if !forbidding.is_empty() {
            exclude(
                RouteBlocker::ForbiddenByRule,
                format!("Forbidden by rule {}", listed(&forbidding, ", ", |rule| rule.label())),
            );
        }
        let restricting: Vec<&Rule> = with(RuleEffect::Restrict).collect();
        if let Some((one, other)) = first_apart(&restricting) {
            exclude(
                RouteBlocker::IncompatibleRules,
                format!(
                    "Incompatible rules {}, {}: no route satisfies both restrictions",
                    one.id, other.id
                ),
            );
        } else {
            let outside: Vec<&Rule> = restricting.into_iter().filter(|rule| !rule.is_about(route)).collect();
            if !outside.is_empty() {
                exclude(
                    RouteBlocker::OutsideRestriction,
                    format!(
                        "Outside the restriction of rule {}",
                        listed(&outside, ", ", |rule| rule.label())
                    ),
                );
            }
        }

        let mut requirements = RouteRequirements {
            identity_evidence: defaults.identity_evidence,
            max_attempts: defaults.max_attempts,
            max_concurrent: defaults.max_concurrent_per_pool,
            reserve_percent: defaults.reserve_percent,
        };
        requirements.keep_to(None, None, declared.and_then(|route| route.max_concurrent), {
            declared.and_then(|route| route.reserve_percent)
        });
        for rule in with(RuleEffect::Require).filter(|rule| rule.is_about(route)) {
            if let Some(asked) = rule.requirements {
                requirements.keep_to(
                    asked.identity_evidence,
                    asked.max_attempts,
                    asked.max_concurrent,
                    asked.reserve_percent,
                );
            }
        }
        RoutePolicy {
            blockers,
            exclusions,
            requirements,
        }
    }
}

impl RouteRequirements {
    /// Of two demands the stricter one holds.
    fn keep_to(
        &mut self,
        evidence: Option<IdentityEvidence>,
        attempts: Option<u32>,
        concurrent: Option<u32>,
        reserve: Option<f64>,
    ) {
        if evidence == Some(IdentityEvidence::Observed) {
            self.identity_evidence = IdentityEvidence::Observed;
        }
        self.max_attempts = attempts.map_or(self.max_attempts, |most| most.min(self.max_attempts));
        self.max_concurrent = concurrent.map_or(self.max_concurrent, |most| most.min(self.max_concurrent));
        self.reserve_percent = reserve.map_or(self.reserve_percent, |least| least.max(self.reserve_percent));
    }
}

impl Rule {
    fn is_about(&self, route: RouteFacts<'_>) -> bool {
        self.routes.as_ref().is_none_or(|selector| selector.holds(route))
    }

    fn label(&self) -> String {
        match &self.description {
            Some(description) => format!("{} ({description})", self.id),
            None => self.id.clone(),
        }
    }
}

impl RouteSelector {
    fn holds(&self, route: RouteFacts<'_>) -> bool {
        fn has<T: PartialEq<U>, U: ?Sized>(list: Option<&Vec<T>>, value: Option<&U>) -> bool {
            list.is_none_or(|list| value.is_some_and(|value| list.iter().any(|entry| entry == value)))
        }
        has(self.contexts.as_ref(), route.context.as_ref())
            && has(self.harnesses.as_ref(), Some(&route.harness))
            && has(self.providers.as_ref(), Some(&route.provider))
            && has(self.account_scopes.as_ref(), route.account_scope)
    }

    /// Whether no route can be meant by both, by one of the lists alone.
    fn is_apart_from(&self, other: &Self) -> bool {
        fn are_apart<T: PartialEq>(one: Option<&Vec<T>>, other: Option<&Vec<T>>) -> bool {
            one.zip(other)
                .is_some_and(|(one, other)| !one.iter().any(|entry| other.contains(entry)))
        }
        are_apart(self.account_scopes.as_ref(), other.account_scopes.as_ref())
            || are_apart(self.contexts.as_ref(), other.contexts.as_ref())
            || are_apart(self.harnesses.as_ref(), other.harnesses.as_ref())
            || are_apart(self.providers.as_ref(), other.providers.as_ref())
    }
}

/// The first two restrictions that no route can keep to at once.
fn first_apart<'a>(rules: &[&'a Rule]) -> Option<(&'a Rule, &'a Rule)> {
    rules.iter().enumerate().find_map(|(index, one)| {
        let selector = one.routes.as_ref()?;
        let other = rules
            .iter()
            .skip(index + 1)
            .find(|other| other.routes.as_ref().is_some_and(|other| selector.is_apart_from(other)))?;
        Some((*one, *other))
    })
}
