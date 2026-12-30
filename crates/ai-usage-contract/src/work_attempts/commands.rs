//! What a person has the engine do with a review: start one, stop it, or end the reservation of one that was lost. What the
//! engine decides is an answer, also when it does nothing.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use utoipa::ToSchema;

use super::{AttemptState, MAX_HARNESS_UNITS, MAX_IDENTITY_UNITS};
use crate::choice::{Is, choice};
use crate::operation::{Access, Operation};
use crate::reader::Reader;
use crate::refusal::Family;
use crate::request::{Issue, Request};
use crate::text::Instant;
use crate::work_routing::COMMAND_FAMILIES;
use crate::work_routing::forms::Positive;

/// Starts a review.
#[derive(Clone, Copy, Debug)]
pub struct Start;

impl Operation for Start {
    const ID: &'static str = "workAttempts.start";
    const SUMMARY: &'static str =
        "Has an account review the last commit in the checkout of a Session, only reading, or says why it does not.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = COMMAND_FAMILIES;
    const ACTS_ON_NAMES: bool = true;

    type Request = NewReview;
    type Answer = ReviewStart;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewReview {
    #[schema(inline)]
    pub action: NewReviewAction,
    /// The account and its model, as `workRouting.qualify` names them.
    #[schema(min_length = 1, max_length = 512)]
    pub candidate_id: String,
    pub target: SessionToReview,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum NewReviewAction {
    ReadOnlyReview,
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionToReview {
    /// The name that Claude Desktop has for it. Null, or left out, when there is none.
    #[schema(min_length = 1, max_length = 512)]
    pub desktop_session_id: Option<String>,
    #[schema(min_length = 1, max_length = 256)]
    pub harness: String,
    #[schema(min_length = 1, max_length = 512)]
    pub source_session_id: String,
}

impl Request for NewReview {
    const NO_OBJECT: &'static str = "Expected object";

    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["action", "candidateId", "target"]);
        let action = reader.member(&mut members, "action", |reader, value| {
            if value == "read-only-review" {
                return Some(NewReviewAction::ReadOnlyReview);
            }
            reader.refuse(r#""read-only-review""#)
        });
        let candidate_id = reader.member(&mut members, "candidateId", |reader, value| {
            reader.bounded_text(value, 1, MAX_IDENTITY_UNITS)
        });
        let target = reader.member(&mut members, "target", SessionToReview::read);
        let review = || {
            Some(Self {
                action: action?,
                candidate_id: candidate_id?,
                target: target?,
            })
        };
        reader.finish(review())
    }
}

impl SessionToReview {
    fn read(reader: &mut Reader, value: Value) -> Option<Self> {
        let mut members = reader.object(value, &["desktopSessionId", "harness", "sourceSessionId"])?;
        let desktop_session_id = reader.optional_member(&mut members, "desktopSessionId", |reader, value| {
            reader.loose_text(value, MAX_IDENTITY_UNITS)
        });
        let harness = reader.member(&mut members, "harness", |reader, value| {
            reader.bounded_text(value, 1, MAX_HARNESS_UNITS)
        });
        let source_session_id = reader.member(&mut members, "sourceSessionId", |reader, value| {
            reader.bounded_text(value, 1, MAX_IDENTITY_UNITS)
        });
        Some(Self {
            desktop_session_id: desktop_session_id?.flatten(),
            harness: harness?,
            source_session_id: source_session_id?,
        })
    }
}

choice!(
    /// What the engine decided.
    #[derive(Deserialize)]
    ReviewStart by "ok" {
        "true" => Started(StartedReview),
        "false" => Refused(UnstartedReview),
    }
);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct StartedReview {
    pub data: StartedAttempt,
    #[schema(inline)]
    pub ok: Is<true>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartedAttempt {
    #[schema(min_length = 1, max_length = 512)]
    pub attempt_id: String,
    /// Whether it is a review that was there before.
    pub reused: bool,
    pub state: AttemptState,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct UnstartedReview {
    pub error: ReviewRefusal,
    #[schema(inline)]
    pub ok: Is<false>,
}

/// Why no review was started.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewRefusal {
    /// For the person.
    #[schema(min_length = 1, max_length = 512)]
    pub message: String,
    pub reason: ReviewRefusalReason,
    #[schema(inline)]
    pub tag: ReviewRefusalTag,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReviewRefusalReason {
    /// The Session is being reviewed.
    AttemptAlreadyLive,
    /// Nobody knows whether an earlier review of the Session is over.
    AttemptUnresolved,
    ExecutorUnavailable,
    HarnessUnsupported,
    /// The client is signed in to another account than the one that was qualified.
    IdentityChanged,
    NoDeclaration,
    /// A rule of the settings forbids it.
    PolicyRefused,
    /// The account runs as many reviews and delegations as it may.
    PoolBusy,
    /// Something that was to be known of the account is not.
    RecommendationNotReal,
    ScopeUnavailable,
    TargetNotAllowed,
    /// Another review or a delegation has the checkout.
    TargetReserved,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
pub enum ReviewRefusalTag {
    Refused,
}

/// Stops a review.
#[derive(Clone, Copy, Debug)]
pub struct Stop;

impl Operation for Stop {
    const ID: &'static str = "workAttempts.stop";
    const SUMMARY: &'static str = "Asks for the end of a review that runs. Its own row says when it has ended.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = COMMAND_FAMILIES;

    type Request = NamedAttempt;
    type Answer = StoppedAttempt;
}

/// Ends the reservation of a review.
#[derive(Clone, Copy, Debug)]
pub struct Release;

impl Operation for Release {
    const ID: &'static str = "workAttempts.release";
    const SUMMARY: &'static str =
        "Declares that a review which was lost is over, so that no other one waits for it. It stops nothing.";
    const ACCESS: Access = Access::Mutation;
    const FAMILIES: &'static [(Family, u16)] = COMMAND_FAMILIES;

    type Request = NamedAttempt;
    type Answer = ReleasedAttempt;
}

#[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NamedAttempt {
    /// As `workAttempts.list` names it.
    #[schema(min_length = 1, max_length = 512)]
    pub attempt_id: String,
}

impl Request for NamedAttempt {
    const NO_OBJECT: &'static str = "Expected object";

    /// The engine gives an attempt its name, so none stands for another, whatever characters it has.
    fn of_members(mut members: Map<String, Value>) -> Result<Self, Vec<Issue>> {
        let mut reader = Reader::default();
        reader.known(&members, &["attemptId"]);
        let attempt_id = reader.member(&mut members, "attemptId", |reader, value| {
            reader.bounded_text(value, 1, MAX_IDENTITY_UNITS)
        });
        reader.finish(attempt_id.map(|attempt_id| Self { attempt_id }))
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoppedAttempt {
    #[schema(min_length = 1, max_length = 512)]
    pub attempt_id: String,
    pub result: AttemptStop,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum AttemptStop {
    AlreadyEnded,
    /// This engine did not start it, so it leaves it alone.
    NotOwned,
    /// It may still run for a while.
    Requested,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleasedAttempt {
    #[schema(min_length = 1, max_length = 512)]
    pub attempt_id: String,
    /// Null when nothing was released.
    #[schema(required)]
    pub evidence: Option<EvidenceOfEnd>,
    /// The processes that still have the mark of the review.
    #[schema(inline, max_items = 16)]
    pub pids: Vec<Positive>,
    #[schema(required)]
    pub released_at: Option<Instant>,
    pub result: ReservationRelease,
}

/// What shows that a review is over.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum EvidenceOfEnd {
    OperatorDeclaredEnded,
    /// The engine found no process of it.
    ProcessAbsent,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum ReservationRelease {
    /// There was no reservation.
    NotHeld,
    /// A process of it still runs. Nothing was released, and it was not stopped.
    ProcessFound,
    Released,
}
