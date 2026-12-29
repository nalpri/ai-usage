//! The routes that a review could take: one for each model that is declared, and one for each account whose limits are
//! known without a declaration.

use std::collections::HashMap;

use ai_usage_control::routing::IdentityState;
use ai_usage_domain::executor::{AuthState, ExecutorHarness, ExecutorObservation, ObservationOutcome};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::quota::observation::QuotaState;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::quota::window::QuotaWindowScope;
use ai_usage_domain::text::{trimmed, utf16_order};
use serde_json::{Value, json};

use super::declarations::{Declaration, DeclaredTarget};
use super::{Target, windows};

/// How long an observation of a client says something of now: twice the time between two.
///
/// This time and the next one are fixed. The TypeScript application has a `freshness` for them, and no caller gives it.
pub(crate) const EXECUTOR_FRESH_MS: i64 = 30 * 60 * 1000;
/// The same for a reading of the limits.
pub(crate) const QUOTA_FRESH_MS: i64 = 15 * 60 * 1000;

const READ_QUOTAS: &str = "Refresh quota observations (ai-usage quota --json or wait for the 5-minute source)";
const LOOK_AT_CLIENTS: &str =
    "Refresh executor observations: run executors.capabilities from /sources (15-minute cadence)";
const PIN: &str = "routing.executors[].accountFingerprint";

/// What is known at one time.
#[derive(Clone, Copy, Debug)]
pub struct Known<'a> {
    pub declarations: &'a [Declaration],
    pub executors: &'a [ExecutorObservation],
    pub now: Instant,
    pub quotas: &'a [ProviderStatus],
}

/// Whether something that has to be observed was, and lately.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Freshness {
    Fresh,
    Stale,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Availability {
    Available,
    Unavailable,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Identity {
    pub declared: Option<String>,
    pub observed: Option<String>,
    pub observed_at: Option<Instant>,
    pub state: IdentityState,
}

/// What a route rests on.
#[derive(Clone, Debug)]
pub(crate) struct Evidence {
    /// When it was said: the declaration, else the reading of the limits.
    pub(crate) said_at: Option<Instant>,
    /// Where it comes from, in words that a person reads.
    pub(crate) source: String,
}

/// One route. The models of one account are routes of their own that share its limits.
#[derive(Clone, Debug)]
pub struct Candidate<'a> {
    pub account_scope: Option<&'a str>,
    /// What somebody can do so that nothing is missing any more.
    pub actions: Vec<String>,
    /// The only thing that it may review: what it was made for, when the declaration admits that.
    pub(crate) authorized_target: Option<Target>,
    pub(crate) availability: Availability,
    pub(crate) availability_freshness: Freshness,
    /// `None` for an account that is only known by its limits. Nothing allows a review with it.
    pub declaration: Option<&'a Declaration>,
    pub(crate) evidence: Evidence,
    pub harness: ExecutorHarness,
    pub id: String,
    pub identity: Identity,
    /// Whether the client says that it is paid by use, against the declaration.
    pub(crate) is_paid_by_use: bool,
    pub machine_id: &'a str,
    pub model: Option<&'a str>,
    pub quota: Option<&'a ProviderStatus>,
    pub(crate) quota_freshness: Freshness,
    /// What the routes that share the limits of one account have in common.
    pub resource: String,
    /// What was last seen of its client, however long ago.
    pub(crate) seen: Option<&'a ExecutorObservation>,
}

/// The readings of the limits of one account.
struct Stream<'a> {
    account: Option<&'a str>,
    harness: ExecutorHarness,
    key: String,
    machine: &'a str,
    /// More than one when they contradict each other, and then none of them is believed.
    readings: Vec<&'a ProviderStatus>,
}

impl<'a> Stream<'a> {
    /// In the order of their keys.
    fn of(quotas: &'a [ProviderStatus]) -> Vec<Self> {
        let mut streams: Vec<Self> = Vec::new();
        for quota in quotas {
            let (family, account) = account_of(quota);
            let Some(harness) = ExecutorHarness::ALL
                .into_iter()
                .find(|harness| family_of(*harness) == family)
            else {
                continue;
            };
            let key = stringify(&json!([quota.machine_id, family, account]));
            if let Some(stream) = streams.iter_mut().find(|stream| stream.key == key) {
                stream.readings.push(quota);
            } else {
                streams.push(Self {
                    account,
                    harness,
                    key,
                    machine: &quota.machine_id,
                    readings: vec![quota],
                });
            }
        }
        streams.sort_by(|one, other| utf16_order(&one.key, &other.key));
        streams
    }

    fn reading(&self) -> Option<&'a ProviderStatus> {
        match self.readings[..] {
            [reading] => Some(reading),
            _ => None,
        }
    }
}

/// The provider that a key names, and the account when it names one.
pub(super) fn account_of(quota: &ProviderStatus) -> (&str, Option<&str>) {
    match quota.key.split_once(':') {
        Some((family, account)) => (family, Some(account).filter(|account| !account.is_empty())),
        None => (&quota.key, None),
    }
}

/// How the limits of a client are called.
pub(crate) const fn family_of(harness: ExecutorHarness) -> &'static str {
    match harness {
        ExecutorHarness::ClaudeCode => "claude",
        ExecutorHarness::Codex => "codex",
    }
}

const fn label_of(harness: ExecutorHarness) -> &'static str {
    match harness {
        ExecutorHarness::ClaudeCode => "Claude Code",
        ExecutorHarness::Codex => "Codex",
    }
}

const fn sign_in(harness: ExecutorHarness) -> &'static str {
    match harness {
        ExecutorHarness::ClaudeCode => "auth login",
        ExecutorHarness::Codex => "login",
    }
}

const fn sign_in_state(harness: ExecutorHarness) -> &'static str {
    match harness {
        ExecutorHarness::ClaudeCode => "auth status",
        ExecutorHarness::Codex => "login status",
    }
}

/// What the last observation of a client says of using it now.
struct Client<'a> {
    action: Option<String>,
    availability: Availability,
    freshness: Freshness,
    observation: Option<&'a ExecutorObservation>,
}

impl<'a> Client<'a> {
    fn of(known: Known<'a>, machine: &str, harness: ExecutorHarness) -> Self {
        let mut last: Option<&ExecutorObservation> = None;
        for observation in known.executors {
            let is_of_it = observation.machine_id == machine && observation.harness == harness;
            // The dates are compared as they are written, so one after the year 9999 comes before the others.
            if is_of_it && last.is_none_or(|last| observation.observed_at.to_string() > last.observed_at.to_string()) {
                last = Some(observation);
            }
        }
        let command = family_of(harness);
        let Some(seen) = last else {
            return Self {
                action: Some(format!(
                    "{LOOK_AT_CLIENTS}: no observation of {command} on machine {machine}"
                )),
                availability: Availability::Unknown,
                freshness: Freshness::Unknown,
                observation: None,
            };
        };
        let (availability, freshness, action) = if known.now.ms() - seen.observed_at.ms() > EXECUTOR_FRESH_MS {
            let action = format!("{LOOK_AT_CLIENTS}; {command} was last observed {}", seen.observed_at);
            (Availability::Unknown, Freshness::Stale, Some(action))
        } else if seen.binary_path.is_none() || seen.outcome == ObservationOutcome::Unavailable {
            let action = format!("Install the {} CLI ({command}) on machine {machine}", label_of(harness));
            (Availability::Unavailable, Freshness::Fresh, Some(action))
        } else {
            match seen.auth_state {
                AuthState::LoggedIn => (Availability::Available, Freshness::Fresh, None),
                AuthState::LoggedOut => {
                    let action = format!("Sign in the {} CLI ({command} {})", label_of(harness), sign_in(harness));
                    (Availability::Unavailable, Freshness::Fresh, Some(action))
                }
                AuthState::Unknown => {
                    let action = format!(
                        "Check `{command} {}` on machine {machine}: the collector could not read the sign-in state ({})",
                        sign_in_state(harness),
                        seen.auth_evidence
                    );
                    (Availability::Unknown, Freshness::Unknown, Some(action))
                }
            }
        };
        Self {
            action,
            availability,
            freshness,
            observation: last,
        }
    }

    fn identity(&self, declared: Option<&str>) -> Identity {
        let seen = self.observation.filter(|seen| seen.account_fingerprint.is_some());
        let observed = seen.and_then(|seen| seen.account_fingerprint.as_deref());
        let state = match (declared, observed) {
            (None, None) => IdentityState::NotObservable,
            (None, Some(_)) => IdentityState::Unpinned,
            (Some(declared), Some(observed)) if self.freshness == Freshness::Fresh => {
                if declared == observed {
                    IdentityState::Confirmed
                } else {
                    IdentityState::Contradicted
                }
            }
            (Some(_), _) => IdentityState::Unobserved,
        };
        Identity {
            declared: declared.map(str::to_owned),
            observed: observed.map(str::to_owned),
            observed_at: seen.map(|seen| seen.observed_at),
            state,
        }
    }

    /// A way to sign in that is paid by use, by the word of the client.
    fn key_method(&self) -> Option<&ExecutorObservation> {
        self.observation.filter(|seen| {
            let method = seen.auth_method.as_deref().map(|method| trimmed(method).to_lowercase());
            self.freshness == Freshness::Fresh
                && method.is_some_and(|method| method == "console" || method.contains("api"))
        })
    }
}

/// The limits of a declared account, or why it is not known which ones are its own.
struct Binding<'s, 'a> {
    action: Option<String>,
    stream: Option<&'s Stream<'a>>,
}

/// The accounts that are declared for one client of one machine.
#[derive(Clone, Copy, Default)]
struct Peers {
    confirmed: usize,
    total: usize,
}

impl<'s, 'a> Binding<'s, 'a> {
    fn of(declaration: &Declaration, state: IdentityState, streams: &'s [Stream<'a>], peers: Peers) -> Self {
        let to = |stream: &'s Stream<'a>| Self {
            action: None,
            stream: Some(stream),
        };
        let because = |action: String| Self {
            action: Some(action),
            stream: None,
        };
        let of_client: Vec<&Stream<'a>> = streams
            .iter()
            .filter(|stream| stream.machine == declaration.machine_id && stream.harness == declaration.harness)
            .collect();
        let is_exact = |stream: &&&Stream<'a>| stream.account == Some(declaration.account_scope.as_str());
        if let Some(exact) = of_client.iter().find(is_exact) {
            return to(exact);
        }
        let machine = &declaration.machine_id;
        let family = family_of(declaration.harness);
        let without_account = of_client.iter().find(|stream| stream.account.is_none());
        let accounts: Vec<&str> = of_client.iter().filter_map(|stream| stream.account).collect();
        if let Some(only) = without_account.filter(|_| accounts.is_empty()) {
            // The limits are those of whoever is signed in.
            if peers.total == 1 || (peers.confirmed == 1 && state == IdentityState::Confirmed) {
                return to(only);
            }
            if peers.confirmed == 1 {
                let own = if state == IdentityState::Contradicted {
                    "this entry pins another account"
                } else {
                    "this entry pins no confirmed account: pin its accountFingerprint or remove it"
                };
                return because(format!(
                    "The quota stream for {family} on machine {machine} belongs to the signed-in account, which another \
                     routing.executors[] entry pins; {own}"
                ));
            }
        }
        if without_account.is_some() && peers.total > 1 {
            return because(format!(
                "Quota attribution is ambiguous: {} routing.executors[] entries for {family} on machine {machine} share \
                 one quota stream without an account suffix; keep one entry, or pin each entry's accountFingerprint so \
                 the signed-in account selects one",
                peers.total
            ));
        }
        if accounts.is_empty() {
            return Self {
                action: None,
                stream: None,
            };
        }
        because(format!(
            "Quota streams for {family} on machine {machine} are account-scoped ({}); set \
             routing.executors[].accountScope to one of them",
            accounts.join(", ")
        ))
    }
}

/// Every route, in the order of their ids.
pub fn candidates<'a>(known: Known<'a>, target: &Target) -> Vec<Candidate<'a>> {
    routes(known, Some(target))
}

/// The same when nothing is to be reviewed. None of them may review anything, and each one says first that it lacks that.
pub(crate) fn candidates_without_target(known: Known<'_>) -> Vec<Candidate<'_>> {
    routes(known, None)
}

fn routes<'a>(known: Known<'a>, target: Option<&Target>) -> Vec<Candidate<'a>> {
    let streams = Stream::of(known.quotas);
    let mut declared: Vec<(String, &Declaration, Client<'a>, Identity)> = known
        .declarations
        .iter()
        .map(|declaration| {
            let client = Client::of(known, &declaration.machine_id, declaration.harness);
            let identity = client.identity(declaration.account_fingerprint.as_deref());
            let (machine, harness, account) = declaration.id();
            let resource = resource_of(machine, harness.as_str(), account);
            (resource, declaration, client, identity)
        })
        .collect();
    declared.sort_by(|(one, ..), (other, ..)| utf16_order(one, other));
    let mut peers: HashMap<(&str, ExecutorHarness), Peers> = HashMap::new();
    for (_, declaration, _, identity) in &declared {
        let peers = peers.entry((&declaration.machine_id, declaration.harness)).or_default();
        peers.confirmed += usize::from(identity.state == IdentityState::Confirmed);
        peers.total += 1;
    }

    let mut candidates = Vec::new();
    let mut bound: Vec<&str> = Vec::new();
    for (resource, declaration, client, identity) in &declared {
        let peers = peers
            .get(&(declaration.machine_id.as_str(), declaration.harness))
            .copied()
            .unwrap_or_default();
        let binding = Binding::of(declaration, identity.state, &streams, peers);
        bound.extend(binding.stream.map(|stream| stream.key.as_str()));
        let route = Route {
            binding,
            client,
            declaration,
            identity,
            resource,
        };
        route.add_models(known.now, target, &mut candidates);
    }
    let unbound = streams.iter().filter(|stream| !bound.contains(&stream.key.as_str()));
    candidates.extend(unbound.map(|stream| only_observed(stream, known)));
    candidates.sort_by(|one, other| utf16_order(&one.id, &other.id));
    candidates
}

fn resource_of(machine: &str, harness: &str, account: &str) -> String {
    format!("declared:{}", stringify(&json!([machine, harness, account])))
}

/// The id of the route with one of the declared models. The preferred one goes by the account alone.
fn declared_id(resource: &str, index: usize, model: Option<&str>) -> String {
    match model.filter(|_| index > 0) {
        Some(alternate) => format!("{resource}:model:{index}:{alternate}"),
        None => resource.to_owned(),
    }
}

/// The model that the route `id` goes with. `declaration` is the one behind it, as a review keeps both. `None` when the
/// client took its own model, and when that declaration has no such route.
pub fn declared_model<'a>(declaration: &'a Value, id: &str) -> Option<&'a str> {
    let text = |member: &str| declaration[member].as_str();
    let resource = resource_of(text("machineId")?, text("harness")?, text("accountScope")?);
    let alternates = declaration["alternateModels"].as_array().into_iter().flatten();
    std::iter::once(&declaration["model"])
        .chain(alternates)
        .map(Value::as_str)
        .enumerate()
        .find(|(index, model)| declared_id(&resource, *index, *model) == id)?
        .1
}

/// A declared account with what is known of it.
struct Route<'r, 'a> {
    binding: Binding<'r, 'a>,
    client: &'r Client<'a>,
    declaration: &'a Declaration,
    identity: &'r Identity,
    resource: &'r str,
}

impl<'a> Route<'_, 'a> {
    /// A route for each model that is declared.
    fn add_models(&self, now: Instant, target: Option<&Target>, candidates: &mut Vec<Candidate<'a>>) {
        let declaration = self.declaration;
        let scope = format!("{}:{}", family_of(declaration.harness), declaration.account_scope);
        let quota = self.binding.stream.and_then(Stream::reading);
        let quota_freshness = quota.map_or(Freshness::Unknown, |quota| freshness_of(quota, now));
        let authorized_target = target.filter(|target| {
            declaration.targets.iter().any(|declared| match declared {
                DeclaredTarget::AnyLocalSession => true,
                DeclaredTarget::Project(project) => target.project.as_ref() == Some(project),
            })
        });
        let paid_by_use = self.client.key_method().filter(|_| declaration.is_subscription);
        let mut common = Vec::new();
        if authorized_target.is_none() {
            common.push(not_admitted(target, &scope));
        }
        common.extend(self.actions(&scope, paid_by_use, quota.is_some()));
        for (index, model) in declaration.models().enumerate() {
            let mut actions = common.clone();
            if let Some(quota) = quota {
                actions.extend(quota_actions(quota, quota_freshness, now, model));
                actions.extend(model_action(quota, model, &scope));
            } else if self.binding.stream.is_none() && self.binding.action.is_none() {
                actions.push(READ_QUOTAS.to_owned());
            }
            if declaration.declared_at > now {
                actions.push(format!(
                    "declaredAt {} for {scope} is in the future; correct it",
                    declaration.declared_at
                ));
            }
            candidates.push(Candidate {
                account_scope: Some(&declaration.account_scope),
                actions: without_repeats(actions),
                authorized_target: authorized_target.cloned(),
                availability: self.client.availability,
                availability_freshness: self.client.freshness,
                declaration: Some(declaration),
                evidence: self.evidence(&scope, index, quota),
                harness: declaration.harness,
                id: declared_id(self.resource, index, model),
                identity: self.identity.clone(),
                is_paid_by_use: paid_by_use.is_some(),
                machine_id: &declaration.machine_id,
                model,
                quota,
                quota_freshness,
                resource: self.resource.to_owned(),
                seen: self.client.observation,
            });
        }
    }

    /// `index` is the place of the model among those that are declared.
    fn evidence(&self, scope: &str, index: usize, quota: Option<&ProviderStatus>) -> Evidence {
        let declared_at = self.declaration.declared_at;
        let not_observed = || "not observed".to_owned();
        let model = if index == 0 {
            String::new()
        } else {
            format!(", alternate model {index} of {scope}")
        };
        let client = self
            .client
            .observation
            .map_or_else(not_observed, |seen| format!("observed {}", seen.observed_at));
        let limits = quota.map_or_else(not_observed, |quota| {
            format!("stored {} observation {}", quota.source.as_str(), quota.generated_at)
        });
        Evidence {
            said_at: Some(declared_at),
            source: format!(
                "Declared in routing.executors[] (declaredAt {declared_at}){model}; executor {client}; quota {limits}"
            ),
        }
    }

    /// What can be done whichever model is taken, and whatever is to be reviewed.
    fn actions(&self, scope: &str, paid_by_use: Option<&ExecutorObservation>, has_quota: bool) -> Vec<String> {
        let declaration = self.declaration;
        let client = family_of(declaration.harness);
        let mut actions = Vec::new();
        if !declaration.is_subscription {
            actions.push(format!(
                "Declared subscription 'api' for {scope} is outside the subscription-only policy; declare 'verified' \
                 only if the account is on a subscription"
            ));
        } else if let Some(seen) = paid_by_use {
            actions.push(format!(
                "subscription: declared verified, but the CLI reports API-key authentication (authMethod {} observed \
                 {}); sign {client} in with the subscription account or declare 'api'",
                seen.auth_method.as_deref().unwrap_or("unknown"),
                seen.observed_at
            ));
        }
        if !declaration.can_review {
            actions.push(format!(
                "Add 'read-only-review' to routing.executors[].capabilities for {scope}"
            ));
        }
        actions.extend(self.identity.action(declaration.harness, scope));
        if self.binding.stream.is_some() && !has_quota {
            actions.push(format!(
                "Quota observations for {scope} on machine {} are ambiguous (several stored readings for one scope); \
                 {READ_QUOTAS}",
                declaration.machine_id
            ));
        }
        actions.extend(self.binding.action.clone());
        actions.extend(self.client.action.clone());
        actions
    }
}

/// What can be done so that a declaration admits something.
fn not_admitted(target: Option<&Target>, scope: &str) -> String {
    let Some(target) = target else {
        return "Select a session with a machine and native identity to bind the authorization to a target".to_owned();
    };
    let project = target.project.as_deref();
    format!(
        "Declared targets do not admit this {} (project '{}'): add {{kind:'project', projectLabel:'{}'}} or \
         {{kind:'any-local-session'}} to routing.executors[] for {scope}",
        target.noun(),
        project.unwrap_or("unknown"),
        project.unwrap_or("<project>")
    )
}

impl Identity {
    /// Both are only told when they are there, as the state says.
    fn action(&self, harness: ExecutorHarness, scope: &str) -> Option<String> {
        let observed = self.observed.as_deref().unwrap_or_default();
        let declared = self.declared.as_deref().unwrap_or_default();
        let at = self.observed_at.map(|at| at.to_string()).unwrap_or_default();
        match self.state {
            IdentityState::Confirmed | IdentityState::NotObservable => None,
            IdentityState::Unpinned => Some(format!(
                "Pin the signed-in account: add \"accountFingerprint\": \"{observed}\" to routing.executors[] for {scope} \
                 (observed {at}); a later change of account then invalidates this route instead of passing unnoticed"
            )),
            IdentityState::Contradicted => Some(format!(
                "{} is signed in to another account (fingerprint {observed} observed {at}) than {scope} pins ({declared}): \
                 sign {} back in to that account, or re-declare {PIN} and declaredAt for the new one",
                label_of(harness),
                family_of(harness)
            )),
            IdentityState::Unobserved => Some(format!(
                "{PIN} is pinned for {scope} but no current observation reports the signed-in account; {LOOK_AT_CLIENTS}"
            )),
        }
    }
}

/// An account whose limits are known, and that nobody declared.
fn only_observed<'a>(stream: &Stream<'a>, known: Known<'a>) -> Candidate<'a> {
    let client = Client::of(known, stream.machine, stream.harness);
    let identity = client.identity(None);
    let quota = stream.reading();
    let quota_freshness = quota.map_or(Freshness::Unknown, |quota| freshness_of(quota, known.now));
    let family = family_of(stream.harness);
    let pin = identity.observed.as_ref().map_or_else(String::new, |observed| {
        format!(", accountFingerprint \"{observed}\" (the signed-in account)")
    });
    let mut actions = vec![format!(
        "Add routing.executors[] for {family}:{} with authorization 'allowed', targets [{{kind:'any-local-session'}}], \
         subscription 'verified', declaredAt{pin}",
        stream.account.unwrap_or("<accountScope>")
    )];
    actions.extend(client.action);
    match quota {
        Some(quota) => actions.extend(quota_actions(quota, quota_freshness, known.now, None)),
        None => actions.push(format!(
            "Ambiguous stored quota observations for this scope; {READ_QUOTAS}"
        )),
    }
    let id = format!("observed:{}", stream.key);
    Candidate {
        account_scope: stream.account,
        actions: without_repeats(actions),
        authorized_target: None,
        availability: client.availability,
        availability_freshness: client.freshness,
        declaration: None,
        evidence: Evidence {
            said_at: quota.and_then(|quota| Instant::parse(&quota.generated_at)),
            source: quota.map_or_else(
                || "Ambiguous stored quota observations for this scope".to_owned(),
                |quota| format!("Stored {} quota", quota.source.as_str()),
            ),
        },
        harness: stream.harness,
        resource: id.clone(),
        id,
        identity,
        is_paid_by_use: false,
        machine_id: stream.machine,
        model: None,
        quota,
        quota_freshness,
        seen: client.observation,
    }
}

fn freshness_of(quota: &ProviderStatus, now: Instant) -> Freshness {
    match Instant::parse(&quota.generated_at) {
        None => Freshness::Unknown,
        Some(at) if quota.state == QuotaState::Stale || now.ms() - at.ms() > QUOTA_FRESH_MS => Freshness::Stale,
        Some(_) => Freshness::Fresh,
    }
}

fn quota_actions(quota: &ProviderStatus, freshness: Freshness, now: Instant, model: Option<&str>) -> Vec<String> {
    let mut actions = Vec::new();
    if freshness == Freshness::Stale {
        actions.push(format!("{READ_QUOTAS}; last observed {}", quota.generated_at));
    }
    // The window of another model is not what this review uses.
    for window in quota.windows.iter().filter(|window| windows::applies(window, model)) {
        let resets_at = window.resets_at.as_deref();
        if resets_at.and_then(Instant::parse).is_some_and(|reset| reset <= now) {
            actions.push(format!(
                "Quota window {} crossed its reset: a new observation is required",
                window.label
            ));
        } else if window.blocked || window.used_percent.is_some_and(|used| used >= 100.0) {
            let at = resets_at
                .filter(|at| !at.is_empty())
                .map(|at| format!(" at {at}"))
                .unwrap_or_default();
            actions.push(format!(
                "Quota window {} is exhausted; wait for its reset{at}",
                window.label
            ));
        }
    }
    actions
}

/// The windows of models limit a review only when its model is known.
fn model_action(quota: &ProviderStatus, model: Option<&str>, scope: &str) -> Option<String> {
    let of_models: Vec<&str> = quota
        .windows
        .iter()
        .filter(|window| window.scope == QuotaWindowScope::Model)
        .map(|window| window.id.as_str())
        .collect();
    (model.is_none() && !of_models.is_empty()).then(|| {
        format!(
            "Declare routing.executors[].model for {scope}: the quota reports model-scoped windows ({}) that cannot be \
             attributed without it",
            of_models.join(", ")
        )
    })
}

/// The first of each, in their order.
pub(super) fn without_repeats(texts: Vec<String>) -> Vec<String> {
    let mut kept: Vec<String> = Vec::with_capacity(texts.len());
    for text in texts {
        if !kept.contains(&text) {
            kept.push(text);
        }
    }
    kept
}
