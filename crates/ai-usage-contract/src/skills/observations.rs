//! Evidence from the histories of this machine. A count belongs to one harness and one tier.

use ai_usage_domain::skill_observation::Tier;
use ai_usage_domain::skill_observation::evidence::Verdict;
use ai_usage_domain::skill_observation::summary::Observability;
use serde::Serialize;
use utoipa::ToSchema;
use utoipa::openapi::schema::{Array, ArrayBuilder, ObjectBuilder, Type};

use super::{MAX_PATH_UNITS, words};
use crate::number::Count;
use crate::text::Instant;

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillObservations {
    #[schema(min_items = 1, max_items = 32)]
    pub harnesses: Vec<SkillObservationHarness>,
    pub harness_incompleteness: SkillHarnessIncompleteness,
    pub invocation_lower_bound: bool,
    pub lower_bound: bool,
    pub producer_completeness_missing: bool,
    #[schema(required)]
    pub producer_proof_valid_until: Option<Instant>,
    #[schema(max_items = 4096)]
    pub skills: Vec<ObservedSkill>,
    pub skipped: Count,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillHarnessIncompleteness {
    #[schema(schema_with = keys)]
    pub exposure: Vec<String>,
    pub exposure_unattributed: bool,
    #[schema(schema_with = keys)]
    pub invocation: Vec<String>,
    pub invocation_unattributed: bool,
}

fn keys() -> Array {
    let key = ObjectBuilder::new()
        .schema_type(Type::String)
        .min_length(Some(1))
        .max_length(Some(512));
    ArrayBuilder::new().items(key).max_items(Some(32)).build()
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillObservationHarness {
    #[schema(min_length = 1, max_length = 512)]
    pub harness_key: String,
    #[schema(min_length = 1, max_length = 512)]
    pub label: String,
    pub observability: SkillObservability,
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ObservedSkill {
    pub deletion_candidate: bool,
    #[schema(required)]
    pub last_observed_at: Option<Instant>,
    pub managed: bool,
    pub projected_everywhere: bool,
    #[schema(schema_with = paths)]
    pub resolved_paths: Vec<String>,
    pub resolved_paths_truncated: bool,
    /// Names in histories need not be names the library accepts.
    #[schema(min_length = 1, max_length = 512, pattern = r"^[^\x00-\x1f\x7f-\x9f]+$")]
    pub skill_name: String,
    #[schema(max_items = 64)]
    pub tallies: Vec<SkillObservationTally>,
    #[schema(required)]
    pub unmanaged_residence: Option<SkillResidence>,
    pub verdict: SkillVerdict,
    /// An incomplete read can weaken a claim of absence.
    pub verdict_provisional: bool,
}

fn paths() -> Array {
    let path = ObjectBuilder::new()
        .schema_type(Type::String)
        .max_length(Some(MAX_PATH_UNITS));
    ArrayBuilder::new().items(path).max_items(Some(8)).build()
}

#[derive(Clone, Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillObservationTally {
    pub count: Count,
    #[schema(min_length = 1, max_length = 512)]
    pub harness_key: String,
    #[schema(max_length = 512)]
    pub harness_label: String,
    pub last_observed_at: Instant,
    pub tier: SkillObservationTier,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum SkillResidence {
    RuntimeInstalled,
    ProjectOwned,
    External,
}

words! {
    SkillObservability of Observability { Observable, NotObservable }
    SkillObservationTier of Tier { Declared, Inferred, Exposed }
    SkillVerdict of Verdict { Invoked, InvokedUnmanaged, OfferedOnly, NeverObserved }
}
