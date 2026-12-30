//! Which account may review a Session, as the engine decides it after another look at the clients.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::ExecutorHarness;
use super::forms::{AccountFingerprint, texts};
use crate::delegation::IdentityState;
use crate::number::Count;
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Instant;

/// How a command about a review or its routing can fail.
pub(crate) const COMMAND_FAMILIES: &[(Family, u16)] = &[
    (Family::EngineUnavailable, 500),
    (Family::Forbidden, 500),
    (Family::ForbiddenDemo, 500),
    (Family::InvalidInput, 500),
];

const MAX_NAME_UNITS: usize = 256;

/// Looks at the clients, and decides.
#[derive(Clone, Copy, Debug)]
pub struct Qualify;

impl Operation for Qualify {
    const ID: &'static str = "workRouting.qualify";
    const SUMMARY: &'static str = "Looks at the clients again and says which accounts may review a Session, and why others may not. Starts nothing.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = COMMAND_FAMILIES;
    const ACTS_ON_NAMES: bool = true;

    type Request = RoutingQuestion;
    type Answer = RoutingQualification;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RoutingQuestion {
    pub target: SessionToRoute,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionToRoute {
    /// The name that Claude Desktop has for it. Null, or left out, when there is none.
    #[schema(min_length = 1, max_length = 256)]
    pub desktop_session_id: Option<String>,
    #[schema(min_length = 1, max_length = 256)]
    pub harness: String,
    #[schema(min_length = 1, max_length = 256)]
    pub source_session_id: String,
}

impl Request for RoutingQuestion {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["target"]);
        let target = reader.member(&mut members, "target", SessionToRoute::read);
        reader.finish(target.map(|target| Self { target }))
    }
}

impl SessionToRoute {
    fn read(reader: &mut Reader, value: Value) -> Option<Self> {
        let mut members = reader.object(value, &["desktopSessionId", "harness", "sourceSessionId"])?;
        let desktop_session_id = reader.optional_member(&mut members, "desktopSessionId", |reader, value| {
            reader.loose_text(value, MAX_NAME_UNITS)
        });
        let harness = reader.member(&mut members, "harness", |reader, value| {
            reader.bounded_text(value, 1, MAX_NAME_UNITS)
        });
        let source_session_id = reader.member(&mut members, "sourceSessionId", |reader, value| {
            reader.bounded_text(value, 1, MAX_NAME_UNITS)
        });
        Some(Self {
            desktop_session_id: desktop_session_id?.flatten(),
            harness: harness?,
            source_session_id: source_session_id?,
        })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingQualification {
    #[schema(max_items = 8)]
    pub candidates: Vec<RoutingCandidate>,
    /// One of the candidates. Null when none may review it.
    #[schema(required, min_length = 1, max_length = 512)]
    pub chosen_candidate_id: Option<String>,
    pub executors: LookAtClients,
    /// The candidates that are left out, so that the answer stays short.
    pub omitted_candidates: Count,
    pub qualified_at: Instant,
    #[schema(schema_with = texts::<12, 480>)]
    pub reasons: Vec<String>,
    pub recommendation: RoutingRecommendation,
}

/// An account with one of its models.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingCandidate {
    /// Null for an account that nobody declared.
    #[schema(required, min_length = 1, max_length = 512)]
    pub account_scope: Option<String>,
    /// What to declare or to look at so that it may review.
    #[schema(schema_with = texts::<12, 480>)]
    pub actions: Vec<String>,
    #[schema(min_length = 1, max_length = 512)]
    pub candidate_id: String,
    pub eligible: bool,
    #[schema(schema_with = texts::<12, 480>)]
    pub exclusion_reasons: Vec<String>,
    pub harness: ExecutorHarness,
    #[schema(required)]
    pub identity: Option<CandidateIdentity>,
    #[schema(schema_with = texts::<12, 480>)]
    pub missing_data: Vec<String>,
    /// Null for the one that the client takes by itself.
    #[schema(required, min_length = 1, max_length = 480)]
    pub model: Option<String>,
}

/// Which account is declared, and which one its client says is signed in.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CandidateIdentity {
    #[schema(required)]
    pub declared: Option<AccountFingerprint>,
    #[schema(required)]
    pub observed: Option<AccountFingerprint>,
    #[schema(required)]
    pub observed_at: Option<Instant>,
    pub state: IdentityState,
}

/// What came of the look at the clients.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct LookAtClients {
    pub outcome: LookOutcome,
    /// Whether it ended after this was asked. What an earlier one saw may no longer be so.
    pub refreshed: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum LookOutcome {
    Disabled,
    Failed,
    NotDetected,
    NotRun,
    Skipped,
    Success,
    TimedOut,
    Warning,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingRecommendation {
    #[schema(required, min_length = 1, max_length = 512)]
    pub candidate_id: Option<String>,
    pub kind: RecommendationKind,
    /// What a conditional one waits for.
    #[schema(required, min_length = 1, max_length = 480)]
    pub missing: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RecommendationKind {
    /// It holds once one thing is known, which it names.
    Conditional,
    None,
    Real,
}
