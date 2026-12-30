//! The accounts that may review: what the settings declare of them, what was last seen of their clients, and which of them
//! the engine would take for a Session.
//!
//! Nothing here allows or starts a review, and no member holds a credential. What is wrong in the settings is told by its
//! place and a reason, never by its value. Lengths are counted in UTF-16 units.

pub(crate) mod forms;
mod qualify;

use ai_usage_domain::executor;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa::openapi::schema::{Array, ArrayBuilder};

use self::forms::{AccountFingerprint, texts};
pub use self::qualify::*;
use crate::choice::choice;
use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::refusal::Family;
use crate::request::{EmptyRequest, not_null};
use crate::text::Instant;
use crate::word::Word;

type ExecutorHarness = Word<executor::ExecutorHarness>;

/// What the settings declare, and what was seen.
#[derive(Clone, Copy, Debug)]
pub struct Context;

impl Operation for Context {
    const ID: &'static str = "workRouting.context";
    const SUMMARY: &'static str =
        "The accounts and the checkouts that the settings declare for reviews, and what was last seen of the clients.";
    const ACCESS: Access = Access::Query;
    const FAMILIES: &'static [(Family, u16)] = &[(Family::ForbiddenDemo, 500), (Family::Unavailable, 500)];

    type Request = EmptyRequest;
    type Answer = RoutingContext;
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingContext {
    /// The file of the settings, for whoever wants to change them.
    #[schema(min_length = 1, max_length = 4096)]
    pub config_path: String,
    /// `<place in the settings>: <reason>` for each account that is left out.
    #[schema(schema_with = texts::<65, 512>)]
    pub declaration_errors: Vec<String>,
    #[schema(max_items = 64)]
    pub declarations: Vec<ExecutorDeclaration>,
    /// The last look at each client.
    #[schema(max_items = 64)]
    pub executor_observations: Vec<ExecutorObservation>,
    pub generated_at: Instant,
    /// This machine. Null before its engine ran for the first time.
    #[schema(required, min_length = 1, max_length = 256)]
    pub machine_id: Option<String>,
    pub observation_read: ObservationRead,
    /// The same as `declarationErrors`, for the checkouts.
    #[schema(schema_with = texts::<33, 512>)]
    pub review_target_errors: Vec<String>,
    #[schema(max_items = 32)]
    pub review_targets: Vec<ReviewTarget>,
}

/// What is missing among the observations.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ObservationRead {
    /// Those that cannot be read.
    pub skipped: Count,
    /// Whether there are more clients.
    pub truncated: bool,
}

/// An account that somebody declared for reviews.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutorDeclaration {
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub account_fingerprint: Option<AccountFingerprint>,
    /// The name that its owner gives it.
    #[schema(min_length = 1, max_length = 256)]
    pub account_scope: String,
    /// The models that may also be taken, the preferred one first.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(schema_with = alternate_models)]
    pub alternate_models: Option<Vec<String>>,
    pub authorization: ReviewAuthorization,
    #[schema(max_items = 1)]
    pub capabilities: Vec<ReviewCapability>,
    pub declared_at: Instant,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    pub harness: ExecutorHarness,
    #[schema(min_length = 1, max_length = 256)]
    pub machine_id: String,
    /// Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model: Option<String>,
    pub quality: ReviewQuality,
    pub subscription: AccountBilling,
    /// What it may review.
    #[schema(min_items = 1, max_items = 32)]
    pub targets: Vec<DeclaredTarget>,
}

fn alternate_models() -> Array {
    ArrayBuilder::from(texts::<8, 256>()).min_items(Some(1)).build()
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReviewAuthorization {
    Allowed,
    Forbidden,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReviewCapability {
    ReadOnlyReview,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReviewQuality {
    ReviewCapable,
}

/// How an account is paid.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AccountBilling {
    /// By use, so that no review takes it.
    Api,
    /// By a subscription.
    Verified,
}

choice!(
    /// What an account may review.
    #[derive(Deserialize)]
    DeclaredTarget by "kind" {
        "any-local-session" => AnyLocalSession(AnyLocalSession),
        "project" => Project(DeclaredProject),
    }
);

/// Every Session of the machine.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AnyLocalSession {
    #[schema(inline)]
    pub kind: AnyLocalSessionKind,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AnyLocalSessionKind {
    AnyLocalSession,
}

/// The Sessions of one project.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeclaredProject {
    #[schema(inline)]
    pub kind: DeclaredProjectKind,
    #[schema(min_length = 1, max_length = 256)]
    pub project_label: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum DeclaredProjectKind {
    Project,
}

/// What one look at a client of a machine found.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutorObservation {
    /// Left out when the client does not say who is signed in.
    #[serde(default, deserialize_with = "not_null", skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub account_fingerprint: Option<AccountFingerprint>,
    /// How the sign-in was found out, in words of this program.
    #[schema(min_length = 1, max_length = 256)]
    pub auth_evidence: String,
    #[schema(required, min_length = 1, max_length = 64)]
    pub auth_method: Option<String>,
    pub auth_state: AuthState,
    #[schema(required, min_length = 1, max_length = 4096)]
    pub binary_path: Option<String>,
    pub harness: ExecutorHarness,
    #[schema(min_length = 1, max_length = 256)]
    pub machine_id: String,
    pub observed_at: Instant,
    pub outcome: ObservationOutcome,
    #[schema(required, min_length = 1, max_length = 256)]
    pub version: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AuthState {
    LoggedIn,
    LoggedOut,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ObservationOutcome {
    /// It answered something else than what it was asked, or it failed.
    Invalid,
    /// It answered. That nobody is signed in is an answer.
    Observed,
    Timeout,
    /// It is not installed, or cannot be started.
    Unavailable,
}

/// A checkout that may be reviewed, with everything below it.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewTarget {
    #[schema(min_length = 1, max_length = 4096)]
    pub checkout_path: String,
    #[schema(required, min_length = 1, max_length = 256)]
    pub label: Option<String>,
}
