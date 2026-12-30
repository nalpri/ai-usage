//! What the settings say of the accounts that may take work, and what is known of each account now.

use ai_usage_domain::delegation;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

use super::{ExecutorHarness, READ_FAMILIES, RouteContext};
use crate::number::{Count, Percent};
use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::{EmptyRequest, not_null};
use crate::text::Instant;
use crate::word::Word;
use crate::work_routing::forms::{AbsolutePath, Positive, Whole, forms, texts};
use crate::work_routing::{AuthState, ExecutorDeclaration, ReviewTarget};

type IdentityEvidence = Word<delegation::IdentityEvidence>;
type ModelProvider = Word<delegation::ModelProvider>;
type RuleEffect = Word<delegation::RuleEffect>;
type TaskCategory = Word<delegation::TaskCategory>;

/// The settings, read again at each request.
#[derive(Clone, Copy, Debug)]
pub struct Settings;

impl Operation for Settings {
    const ID: &'static str = "delegation.settings";
    const SUMMARY: &'static str =
        "The rules and the models that the settings declare for delegations, and what is known now of each account.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = READ_FAMILIES;

    type Request = EmptyRequest;
    type Answer = DelegationSettings;
}

/// What is wrong in the settings is left out, and told in the `issues` of its section.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DelegationSettings {
    /// Another one when the models that are declared change.
    #[schema(min_length = 1, max_length = 64)]
    pub catalog_revision: String,
    /// The file of the settings, for whoever wants to change them.
    #[schema(min_length = 1, max_length = 4096)]
    pub config_path: String,
    pub delegation: DelegationSection,
    pub executors: ExecutorSection,
    /// Which account of GitHub each owner is looked at with.
    #[schema(max_items = 16)]
    pub github_accounts: Vec<GithubAccount>,
    /// What this program can do with each client.
    #[schema(max_items = 4)]
    pub harnesses: Vec<HarnessSupport>,
    /// This machine. Null before its engine ran for the first time.
    #[schema(required, min_length = 1, max_length = 256)]
    pub machine_id: Option<String>,
    /// The models that are declared, in the order of the settings.
    #[schema(max_items = 64)]
    pub models: Vec<CatalogModel>,
    /// The models that delegations asked for. Their order is no ranking.
    #[schema(max_items = 50)]
    pub observed_models: Vec<RequestedModel>,
    /// Those that are left out of `observedModels`.
    pub omitted_observed_models: Count,
    pub review_targets: ReviewTargetSection,
    /// Another one when a rule, an account or a checkout changes.
    #[schema(min_length = 1, max_length = 64)]
    pub revision: String,
    /// The accounts that are declared, each with one of its models.
    #[schema(max_items = 32)]
    pub routes: Vec<RouteStatus>,
}

/// Something wrong in the settings, and never what it is.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct SettingIssue {
    /// Its place.
    #[schema(min_length = 1, max_length = 512)]
    pub path: String,
    #[schema(min_length = 1, max_length = 512)]
    pub reason: String,
}

/// The section `delegation`.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DelegationSection {
    /// What is used of it, with what holds when nothing is said.
    pub config: DelegationPolicy,
    #[schema(max_items = 256)]
    pub issues: Vec<SettingIssue>,
}

/// The list `routing.executors`.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ExecutorSection {
    #[schema(max_items = 64)]
    pub declarations: Vec<ExecutorDeclaration>,
    #[schema(max_items = 256)]
    pub issues: Vec<SettingIssue>,
}

/// The list `routing.reviewTargets`.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewTargetSection {
    #[schema(max_items = 256)]
    pub issues: Vec<SettingIssue>,
    #[schema(max_items = 32)]
    pub targets: Vec<ReviewTarget>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GithubAccount {
    #[schema(min_length = 1, max_length = 256)]
    pub gh_user: String,
    #[schema(min_length = 1, max_length = 256)]
    pub owner: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct HarnessSupport {
    /// Who can hand work over from it.
    #[schema(min_length = 1, max_length = 256)]
    pub caller: String,
    /// Whether it can take work.
    pub executor: ExecutorSupport,
    pub harness: KnownHarness,
    /// What makes it read only, or what is missing for that.
    #[schema(min_length = 1, max_length = 512)]
    pub reason: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ExecutorSupport {
    NotSupported,
    Supported,
}

/// A client that this program knows, whether it can take work or not.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum KnownHarness {
    ClaudeCode,
    Codex,
    Cursor,
    Opencode,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CatalogModel {
    pub entry: DeclaredModel,
    /// Null when no delegation ran it.
    #[schema(required)]
    pub observed: Option<ObservedModel>,
}

/// What somebody says of a model. Nothing of it is measured.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeclaredModel {
    /// The name that clients take for its last version.
    #[schema(required, min_length = 1, max_length = 256)]
    pub alias: Option<String>,
    pub declared_at: Instant,
    #[schema(max_items = 6)]
    pub discouraged_for: Vec<TaskCategory>,
    /// The clients that have it.
    #[schema(max_items = 2)]
    pub harnesses: Vec<ExecutorHarness>,
    #[schema(min_length = 1, max_length = 256)]
    pub id: String,
    /// The name that its provider gives it.
    #[schema(min_length = 1, max_length = 256)]
    pub native_id: String,
    #[schema(required, min_length = 1, max_length = 500)]
    pub note: Option<String>,
    pub provider: ModelProvider,
    #[schema(max_items = 6)]
    pub recommended_for: Vec<TaskCategory>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub resolved_version: Option<String>,
}

/// What the delegations that asked for a declared model ran.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObservedModel {
    #[schema(inline)]
    pub jobs: Positive,
    pub last_seen_at: Instant,
    #[schema(min_length = 1, max_length = 256)]
    pub model_resolved: String,
}

/// A model that delegations asked for, and the one that ran.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequestedModel {
    pub harness: ExecutorHarness,
    #[schema(inline)]
    pub jobs: Positive,
    pub last_seen_at: Instant,
    #[schema(min_length = 1, max_length = 256)]
    pub model_requested: String,
    /// Null when the client did not say it.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model_resolved: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DelegationPolicy {
    pub defaults: PolicyDefaults,
    #[schema(max_items = 64)]
    pub models: Vec<DeclaredModel>,
    pub preferences: PolicyPreferences,
    /// What is said of an account of a client, beside its declaration.
    #[schema(max_items = 64)]
    pub routes: Vec<PolicyRoute>,
    #[schema(max_items = 64)]
    pub rules: Vec<PolicyRule>,
}

/// What holds where no rule says something else.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyDefaults {
    pub identity_evidence: IdentityEvidence,
    #[schema(inline)]
    pub max_attempts: Whole<1, 5>,
    // How many delegations one account runs at once.
    #[schema(inline)]
    pub max_concurrent_per_pool: Whole<1, 8>,
    // How long the choice of an account holds.
    #[schema(inline)]
    pub qualification_ttl_seconds: Whole<60, 3600>,
    // What is kept of each limit for the person.
    #[schema(inline)]
    pub reserve_percent: Whole<0, 90>,
}

/// What comes first among the accounts that may take some work.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyPreferences {
    #[schema(max_items = 2)]
    pub harnesses: Vec<ExecutorHarness>,
    #[schema(schema_with = texts::<16, 256>)]
    pub models: Vec<String>,
    /// An account whose limit starts again before this many minutes comes first. Null when this does not count.
    #[schema(required)]
    pub near_reset_minutes: Option<ResetMinutes>,
}

/// Up to a week.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct ResetMinutes(f64);

impl ResetMinutes {
    const MAXIMUM: u32 = 10_080;
}

impl<'de> Deserialize<'de> for ResetMinutes {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let minutes = f64::deserialize(deserializer)?;
        if (0.0..=f64::from(Self::MAXIMUM)).contains(&minutes) {
            return Ok(Self(minutes));
        }
        Err(D::Error::custom("out of its bounds"))
    }
}

impl PartialSchema for ResetMinutes {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Number)
            .minimum(Some(0))
            .maximum(Some(Self::MAXIMUM))
            .into()
    }
}

impl ToSchema for ResetMinutes {}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyRoute {
    #[schema(min_length = 1, max_length = 256)]
    pub account_scope: String,
    pub context: RouteContext,
    pub harness: ExecutorHarness,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 256)]
    pub label: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 256)]
    pub machine_id: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub max_concurrent: Option<Whole<1, 8>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub reserve_percent: Option<Whole<0, 90>>,
}

forms! {
    RuleId is "^[a-z0-9][a-z0-9-]{0,63}$", by |text| {
        let is_of_one = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-';
        (1..=64).contains(&text.len()) && !text.starts_with('-') && text.bytes().all(is_of_one)
    };
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PolicyRule {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 500)]
    pub description: Option<String>,
    pub effect: RuleEffect,
    pub id: RuleId,
    pub r#match: PolicyMatch,
    /// For a rule that requires something.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub require: Option<PolicyRequirements>,
    /// The accounts that a rule forbids, or the only ones that it leaves.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub routes: Option<PolicyRouteChoice>,
}

/// The work that a rule is about. Everything that is said holds together.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyMatch {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub checkout_path: Option<AbsolutePath>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 256)]
    pub git_author_email: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 256)]
    pub github_account: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 256)]
    pub github_owner: Option<String>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 256)]
    pub repository: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyRequirements {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub identity_evidence: Option<IdentityEvidence>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub max_attempts: Option<Whole<1, 5>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub max_concurrent: Option<Whole<1, 8>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(inline, nullable = false)]
    pub reserve_percent: Option<Whole<0, 90>>,
}

/// Accounts by what they are. Everything that is said holds together.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyRouteChoice {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = texts::<16, 256>)]
    pub account_scopes: Option<Vec<String>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 2)]
    pub contexts: Option<Vec<RouteContext>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 2)]
    pub harnesses: Option<Vec<ExecutorHarness>>,
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, max_items = 2)]
    pub providers: Option<Vec<ModelProvider>>,
}

/// An account with one of its models, and what is known of both now, whatever the work is.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteStatus {
    #[schema(min_length = 1, max_length = 256)]
    pub account_scope: String,
    pub availability: RouteAvailability,
    /// Null when nobody declared it.
    #[schema(required)]
    pub context: Option<RouteContext>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    pub harness: ExecutorHarness,
    pub identity: RouteIdentity,
    #[schema(min_length = 1, max_length = 256)]
    pub label: String,
    /// The last look at its client. Null when there was none.
    #[schema(required)]
    pub last_checked_at: Option<Instant>,
    /// What to do so that nothing is missing any more.
    #[schema(schema_with = texts::<12, 300>)]
    pub missing: Vec<String>,
    /// Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model: Option<String>,
    /// What the routes that share the limits of one account have in common.
    #[schema(min_length = 1, max_length = 512)]
    pub pool_id: String,
    pub provider: ModelProvider,
    pub quota: RouteQuota,
    #[schema(min_length = 1, max_length = 512)]
    pub route_id: String,
    pub subscription: RouteBilling,
}

/// Whether the client can run.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteAvailability {
    #[schema(required, min_length = 1, max_length = 64)]
    pub auth_method: Option<String>,
    #[schema(required)]
    pub auth_state: Option<AuthState>,
    #[schema(required)]
    pub observed_at: Option<Instant>,
    pub provenance: ObservationAge,
    pub state: AvailabilityState,
    #[schema(required, min_length = 1, max_length = 256)]
    pub version: Option<String>,
}

/// Whether what was seen still counts.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ObservationAge {
    ObservedNow,
    Stale,
    /// Nothing was seen.
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AvailabilityState {
    Available,
    Unavailable,
    Unknown,
}

/// Which account is declared, and which one its client says is signed in.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteIdentity {
    #[schema(required, min_length = 1, max_length = 256)]
    pub declared: Option<String>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub observed: Option<String>,
    #[schema(required)]
    pub observed_at: Option<Instant>,
    pub state: IdentityState,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum IdentityState {
    Confirmed,
    Contradicted,
    /// Its client does not say who is signed in.
    NotObservable,
    Unobserved,
    /// The settings do not say which account it is.
    Unpinned,
}

/// What is left of the limits of the account.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteQuota {
    #[schema(required)]
    pub observed_at: Option<Instant>,
    pub provenance: ObservationAge,
    #[schema(max_items = 12)]
    pub windows: Vec<RouteQuotaWindow>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteQuotaWindow {
    #[schema(min_length = 1, max_length = 300)]
    pub label: String,
    #[schema(required)]
    pub remaining_percent: Option<Percent>,
    #[schema(required)]
    pub resets_at: Option<Instant>,
    pub scope: RouteQuotaScope,
}

/// What a limit counts.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RouteQuotaScope {
    Account,
    Model,
    Unknown,
}

/// How the account is paid.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RouteBilling {
    /// By use, as declared or as its client says.
    Api,
    Unverified,
    /// By a subscription.
    Verified,
}

#[cfg(test)]
mod tests {
    use serde_json::from_str;

    use super::*;

    #[test]
    fn a_rule_has_an_id_that_a_place_can_name() {
        for id in ["a", "0-client", &"a".repeat(64)] {
            assert!(from_str::<RuleId>(&format!("\"{id}\"")).is_ok(), "{id}");
        }
        for id in ["", "-client", "Client", "a_b", "é", &"a".repeat(65)] {
            assert!(from_str::<RuleId>(&format!("\"{id}\"")).is_err(), "{id}");
        }
    }

    #[test]
    fn the_minutes_before_a_reset_are_those_of_a_week() {
        for minutes in ["0", "0.5", "10080"] {
            assert!(from_str::<ResetMinutes>(minutes).is_ok(), "{minutes}");
        }
        for minutes in ["-1", "10080.5", "null"] {
            assert!(from_str::<ResetMinutes>(minutes).is_err(), "{minutes}");
        }
    }
}
