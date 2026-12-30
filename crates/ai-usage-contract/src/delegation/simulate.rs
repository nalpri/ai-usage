//! Which accounts may take some work, as the engine decides it for a delegation.

use ai_usage_domain::{delegation, review};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::{
    COMMAND_FAMILIES, ExecutorHarness, FrozenScope, RefusedJob, RequestedCommit, RequestedCommitKind, RequestedRange,
    RequestedRangeKind, RequestedScope, RouteContext, RouteQuotaScope, RuleId, TaskCategory,
};
use crate::number::{Count, Percent};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Instant;
use crate::word::Word;
use crate::work_routing::forms::{
    AbsolutePath, GitRevision, MAX_PATH, Sha256Digest, Uuid, Whole, is_revision_or_option, texts,
};
use crate::work_threads::{texts_or_null, word};

type FactProvenance = Word<delegation::FactProvenance>;
type IdentityEvidence = Word<delegation::IdentityEvidence>;
type ModelProvider = Word<delegation::ModelProvider>;
type QualificationPurpose = Word<review::QualificationPurpose>;
type RouteBlocker = Word<delegation::RouteBlocker>;
type RuleEffect = Word<delegation::RuleEffect>;

const MAX_OBJECTIVE_UNITS: usize = 2000;

/// Decides as for a delegation, and starts none.
#[derive(Clone, Copy, Debug)]
pub struct Simulate;

impl Operation for Simulate {
    const ID: &'static str = "delegation.simulate";
    const SUMMARY: &'static str = "Says which accounts a delegation could take to review a change, and why it could not take others. Starts nothing.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = COMMAND_FAMILIES;
    const ACTS_ON_NAMES: bool = true;

    type Request = Simulation;
    type Answer = DelegationQualification;
}

/// The review that would be asked for.
#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Simulation {
    pub checkout_path: AbsolutePath,
    /// It changes nothing of what is decided.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 2000)]
    pub objective: Option<String>,
    pub scope: RequestedScope,
    pub task_category: TaskCategory,
}

impl Request for Simulation {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["checkoutPath", "objective", "scope", "taskCategory"]);
        let checkout_path = reader.member(&mut members, "checkoutPath", checkout_path);
        let objective = reader.optional_member(&mut members, "objective", |reader, value| {
            reader.optional_text(value, MAX_OBJECTIVE_UNITS)
        });
        let scope = reader.member(&mut members, "scope", scope);
        let task_category = reader.member(&mut members, "taskCategory", word);
        let simulation = || {
            Some(Self {
                checkout_path: checkout_path?,
                objective: objective?,
                scope: scope?,
                task_category: task_category?,
            })
        };
        reader.finish(simulation())
    }
}

/// Its length and its first character are told both.
fn checkout_path(reader: &mut Reader, value: Value) -> Option<AbsolutePath> {
    let is_relative = value.as_str().is_some_and(|text| !text.starts_with('/'));
    let path = reader.bounded_text(value, 1, MAX_PATH);
    if is_relative {
        return reader.refuse("an absolute path.");
    }
    path.and_then(AbsolutePath::parse)
}

fn scope(reader: &mut Reader, value: Value) -> Option<RequestedScope> {
    match value.get("kind").and_then(Value::as_str) {
        Some("commit") => {
            let mut members = reader.object(value, &["commit", "kind"])?;
            let commit = reader.member(&mut members, "commit", revision)?;
            let kind = RequestedCommitKind::Commit;
            Some(RequestedScope::Commit(RequestedCommit { commit, kind }))
        }
        Some("range") => {
            let mut members = reader.object(value, &["base", "head", "kind"])?;
            let base = reader.member(&mut members, "base", revision);
            let head = reader.member(&mut members, "head", revision);
            let (base, head) = base.zip(head)?;
            let kind = RequestedRangeKind::Range;
            Some(RequestedScope::Range(RequestedRange { base, head, kind }))
        }
        _ => reader.refuse(r#"{ readonly "kind": "commit", ... } | { readonly "kind": "range", ... }"#),
    }
}

/// Its characters and its first one are told both.
fn revision(reader: &mut Reader, value: Value) -> Option<GitRevision> {
    let text = reader.text(value)?;
    if !is_revision_or_option(&text) {
        reader.refuse::<GitRevision>("a git revision.");
    }
    if text.starts_with('-') {
        return reader.reject("A revision must not start with a dash.");
    }
    GitRevision::parse(text)
}

/// What the engine decided, and all that it rests on. It has at most 48 KiB of JSON.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DelegationQualification {
    /// Those of `routes` that could take it.
    #[schema(schema_with = texts::<32, 512>)]
    pub admissible_route_ids: Vec<String>,
    #[schema(max_items = 64)]
    pub applied_rules: Vec<AppliedRule>,
    /// What had to be assumed because it is not known.
    #[schema(schema_with = texts::<65, 300>)]
    pub assumptions: Vec<String>,
    /// Null when there is none to look at.
    #[schema(required)]
    pub checkout: Option<QualifiedCheckout>,
    #[schema(required)]
    pub checkout_facts: Option<CheckoutFacts>,
    /// The routes that are left out, so that the answer stays short.
    pub omitted_routes: Count,
    pub outcome: QualificationOutcome,
    pub purpose: QualificationPurpose,
    pub qualification_id: Uuid,
    pub qualified_at: Instant,
    /// Why nothing was decided.
    #[schema(required)]
    pub refusal: Option<RefusedJob>,
    pub request: QualifiedRequest,
    #[schema(max_items = 32)]
    pub routes: Vec<QualifiedRoute>,
    #[schema(inline)]
    pub schema_version: Whole<1, 1>,
    /// The commits that the review would be about. Null when they were not found.
    #[schema(required)]
    pub scope: Option<FrozenScope>,
    /// Until when a delegation could rest on it.
    pub valid_until: Instant,
    pub versions: QualificationVersions,
}

/// A rule of the settings that counts here.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct AppliedRule {
    pub applies: RuleCertainty,
    pub effect: RuleEffect,
    pub id: RuleId,
    #[schema(min_length = 1, max_length = 300)]
    pub reason: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RuleCertainty {
    /// Something that it asks about is not known.
    Assumed,
    Yes,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualifiedCheckout {
    /// The entry of the settings that admits it. Null when none does.
    #[schema(required, min_length = 1, max_length = 4096)]
    pub admitted_by: Option<String>,
    pub path: AbsolutePath,
    #[schema(min_length = 1, max_length = 256)]
    pub project_label: String,
}

/// What rules can ask about a checkout.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CheckoutFacts {
    pub git_author_email: TextFact,
    pub github_account: TextFact,
    pub github_owners: ListFact,
    pub repositories: ListFact,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TextFact {
    pub provenance: TextFactProvenance,
    /// Where it was looked for.
    #[schema(min_length = 1, max_length = 300)]
    pub source: String,
    #[schema(required, min_length = 1, max_length = 256)]
    pub value: Option<String>,
}

/// How a text is known. Only a list can be known in part.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum TextFactProvenance {
    Declared,
    Observed,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ListFact {
    pub provenance: FactProvenance,
    /// Where it was looked for.
    #[schema(min_length = 1, max_length = 300)]
    pub source: String,
    #[schema(required, schema_with = texts_or_null::<12, 256>)]
    pub value: Option<Vec<String>>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum QualificationOutcome {
    NoAdmissibleRoute,
    Refused,
    RoutesAvailable,
}

/// The request, as it is told apart from others.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualifiedRequest {
    #[schema(min_length = 1, max_length = 256)]
    pub action: String,
    pub digest: Sha256Digest,
    #[schema(min_length = 1, max_length = 256)]
    pub task_category: String,
}

/// An account with one of its models, and what is for and against it.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualifiedRoute {
    #[schema(required, min_length = 1, max_length = 256)]
    pub account_scope: Option<String>,
    pub admissible: bool,
    #[schema(schema_with = texts::<12, 300>)]
    pub advantages: Vec<String>,
    /// Why it is not admissible. `exclusions` says it in full.
    #[schema(max_items = 18)]
    pub blockers: Vec<RouteBlocker>,
    /// Null when nobody declared it.
    #[schema(required)]
    pub context: Option<RouteContext>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub effort: Option<String>,
    #[schema(schema_with = texts::<12, 300>)]
    pub exclusions: Vec<String>,
    pub harness: ExecutorHarness,
    #[schema(required)]
    pub identity: Option<QualifiedIdentity>,
    #[schema(min_length = 1, max_length = 300)]
    pub label: String,
    /// What to know before it is taken.
    #[schema(schema_with = texts::<12, 300>)]
    pub limits: Vec<String>,
    /// How many delegations and reviews the account runs.
    pub live_jobs_in_pool: Count,
    #[schema(schema_with = texts::<12, 300>)]
    pub missing: Vec<String>,
    /// Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 256)]
    pub model: Option<String>,
    /// Its place among the admissible ones, which is no judgment of the work. Null for another one.
    #[schema(required)]
    pub order_hint: Option<Count>,
    /// What the routes that share the limits of one account have in common.
    #[schema(min_length = 1, max_length = 512)]
    pub pool_id: String,
    pub provider: ModelProvider,
    #[schema(max_items = 12)]
    pub quota: Vec<QualifiedQuota>,
    pub requirements: RouteRequirements,
    #[schema(min_length = 1, max_length = 512)]
    pub route_id: String,
}

/// Which account is declared, and which one its client says is signed in.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct QualifiedIdentity {
    #[schema(required, min_length = 1, max_length = 256)]
    pub declared: Option<String>,
    #[schema(required, min_length = 1, max_length = 256)]
    pub observed: Option<String>,
    #[schema(min_length = 1, max_length = 300)]
    pub state: String,
}

/// What is left of a limit of the account.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualifiedQuota {
    #[schema(min_length = 1, max_length = 300)]
    pub label: String,
    #[schema(required)]
    pub observed_at: Option<Instant>,
    #[schema(required)]
    pub remaining_percent: Option<Percent>,
    #[schema(required)]
    pub resets_at: Option<Instant>,
    pub scope: RouteQuotaScope,
}

/// What the rules and the settings ask of the account.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteRequirements {
    pub identity_evidence: IdentityEvidence,
    #[schema(inline)]
    pub max_attempts: Whole<1, 5>,
    #[schema(inline)]
    pub max_concurrent: Whole<1, 8>,
    #[schema(inline)]
    pub reserve_percent: Whole<0, 90>,
}

/// What it was decided with. Another decision may come of another version.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualificationVersions {
    #[schema(min_length = 1, max_length = 64)]
    pub catalog_revision: String,
    /// The `revision` of `delegation.settings`.
    #[schema(min_length = 1, max_length = 64)]
    pub policy_revision: String,
    #[schema(min_length = 1, max_length = 256)]
    pub qualifier: String,
    #[schema(min_length = 1, max_length = 256)]
    pub selector_contract: String,
}
