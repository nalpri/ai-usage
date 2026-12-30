//! What is known now of each route that the settings declare, whatever there is to review. A page shows it beside the
//! settings. Nothing is allowed by it: [`Qualification`](super::qualification::Qualification) says which routes a request
//! may take.

use ai_usage_control::routing::IdentityState;
use ai_usage_domain::delegation::{ModelProvider, RouteContext};
use ai_usage_domain::executor::{AuthState, ExecutorHarness};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::window::QuotaWindow;
use serde::Serialize;

use super::qualification::{MAX_ENTRIES, MAX_ROUTES, bounded, bounded_list, provider_of, scope_of};
use super::settings::RouteDeclaration;
use crate::routing::candidates::{Availability, Candidate, Freshness, Known, candidates_without_target};
use crate::routing::windows;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteStatus {
    pub account_scope: String,
    pub availability: ClientStatus,
    pub context: Option<RouteContext>,
    pub effort: Option<String>,
    pub harness: ExecutorHarness,
    pub identity: IdentityStatus,
    /// Whole. TypeScript cuts it at a length that its own contract refuses, so nobody ever sees it cut.
    pub label: String,
    pub last_checked_at: Option<Instant>,
    /// What somebody can do so that nothing is missing any more.
    pub missing: Vec<String>,
    pub model: Option<String>,
    /// What the routes that share the limits of one account have in common.
    pub pool_id: String,
    pub provider: ModelProvider,
    pub quota: QuotaStatus,
    pub route_id: String,
    /// `api` also for an account that is declared as a subscription, when its client says that it is paid by use.
    pub subscription: &'static str,
}

/// What was last seen of the client.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientStatus {
    pub auth_method: Option<String>,
    pub auth_state: Option<&'static str>,
    pub observed_at: Option<Instant>,
    pub provenance: &'static str,
    pub state: &'static str,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityStatus {
    pub declared: Option<String>,
    pub observed: Option<String>,
    pub observed_at: Option<Instant>,
    pub state: IdentityState,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaStatus {
    pub observed_at: Option<String>,
    pub provenance: &'static str,
    pub windows: Vec<WindowStatus>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowStatus {
    pub label: String,
    /// Below zero for an account that is over its limit. A qualification counts nothing left then.
    pub remaining_percent: Option<f64>,
    pub resets_at: Option<String>,
    pub scope: &'static str,
}

/// The declared routes in the order of their ids. `annotations` is what the settings say of the accounts behind them.
pub fn route_statuses(known: Known<'_>, annotations: &[RouteDeclaration]) -> Vec<RouteStatus> {
    candidates_without_target(known)
        .iter()
        .filter_map(|candidate| RouteStatus::of(candidate, annotations))
        .take(MAX_ROUTES)
        .collect()
}

impl RouteStatus {
    /// `None` for an account that nobody declared.
    fn of(candidate: &Candidate<'_>, annotations: &[RouteDeclaration]) -> Option<Self> {
        let declaration = candidate.declaration?;
        let account = candidate.account_scope?;
        let annotation = annotations.iter().find(|route| {
            route.harness == candidate.harness
                && route.account_scope == account
                && route.machine_id == candidate.machine_id
        });
        let harness = candidate.harness;
        let label = annotation.and_then(|route| route.label.clone()).unwrap_or_else(|| {
            let model = candidate.model.unwrap_or("default model");
            format!("{} · {account} · {model}", harness.as_str())
        });
        let is_paid_by_use = candidate.is_paid_by_use || !declaration.is_subscription;
        Some(Self {
            account_scope: account.to_owned(),
            availability: ClientStatus::of(candidate),
            context: annotation.map(|route| route.context),
            effort: declaration.effort.clone(),
            harness,
            identity: IdentityStatus {
                declared: candidate.identity.declared.clone(),
                observed: candidate.identity.observed.clone(),
                observed_at: candidate.identity.observed_at,
                state: candidate.identity.state,
            },
            label,
            last_checked_at: candidate.seen.map(|seen| seen.observed_at),
            missing: bounded_list(candidate.actions.clone()),
            model: candidate.model.map(str::to_owned),
            pool_id: candidate.resource.clone(),
            provider: provider_of(harness),
            quota: QuotaStatus::of(candidate),
            route_id: candidate.id.clone(),
            subscription: if is_paid_by_use { "api" } else { "verified" },
        })
    }
}

impl ClientStatus {
    fn of(candidate: &Candidate<'_>) -> Self {
        let seen = candidate.seen;
        Self {
            auth_method: seen.and_then(|seen| seen.auth_method.clone()),
            auth_state: seen.map(|seen| seen.auth_state).map(AuthState::as_str),
            observed_at: seen.map(|seen| seen.observed_at),
            provenance: provenance_of(candidate.availability_freshness),
            state: match candidate.availability {
                Availability::Available => "available",
                Availability::Unavailable => "unavailable",
                Availability::Unknown => "unknown",
            },
            version: seen.and_then(|seen| seen.version.clone()),
        }
    }
}

impl QuotaStatus {
    fn of(candidate: &Candidate<'_>) -> Self {
        let quota = candidate.quota;
        let windows = quota.into_iter().flat_map(|quota| &quota.windows);
        Self {
            observed_at: quota.map(|quota| quota.generated_at.clone()),
            provenance: provenance_of(candidate.quota_freshness),
            windows: windows
                .filter(|window| windows::applies(window, candidate.model))
                .take(MAX_ENTRIES)
                .map(WindowStatus::of)
                .collect(),
        }
    }
}

impl WindowStatus {
    fn of(window: &QuotaWindow) -> Self {
        let unused = || window.used_percent.map(|used| 100.0 - used);
        Self {
            label: bounded(&window.label),
            remaining_percent: window.remaining_percent.or_else(unused),
            resets_at: window.resets_at.clone(),
            scope: scope_of(window),
        }
    }
}

const fn provenance_of(freshness: Freshness) -> &'static str {
    match freshness {
        Freshness::Fresh => "observed-now",
        Freshness::Stale => "stale",
        Freshness::Unknown => "unknown",
    }
}
