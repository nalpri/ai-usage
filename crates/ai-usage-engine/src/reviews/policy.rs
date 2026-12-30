//! The policy that reviews have in common with delegations, in the words of a review. A review is judged as the delegation
//! that it would have been: the commit that is checked out, handed to that route. What keeps a delegation from a route
//! keeps a review from it. [`delegations::policy`](crate::delegations::policy) judges both.

use std::path::PathBuf;

use ai_usage_control::command::QualificationPurpose;
use ai_usage_control::output::{AttemptRefusal, bound_message};
use ai_usage_domain::delegation::{RouteBlocker, TaskCategory};
use ai_usage_domain::review::JobRefusal;
use ai_usage_sources::reviews::FrozenRevision;
use ai_usage_store_writer::reviews::Reservation;
use ai_usage_work::delegation::request::{ACTION, Request, SCHEMA_VERSION};
use serde_json::json;

use super::decision::refusal;
use super::{NotStarted, Reviews};
use crate::commands::CommandFailure;
use crate::report;

/// What a review is about, wherever its session was.
const REVISION: &str = "HEAD";
const OBJECTIVE: &str = "Read-only review of the checkout HEAD commit, adapted from a Work review attempt \
                         (start-review-attempt); the common delegation policy decides its admission.";

/// Where a review runs, on which commits, and what it holds there.
pub(super) struct Admission {
    /// The root of the checkout, without a link on the way.
    pub(super) checkout: PathBuf,
    pub(super) reservation: Reservation,
    pub(super) revision: FrozenRevision,
}

impl Reviews {
    pub(super) async fn admit(
        &self,
        machine_id: &str,
        route_id: &str,
        checkout: &str,
    ) -> Result<Admission, NotStarted> {
        let asked = Request::read(&json!({
            "action": ACTION,
            "checkout": { "path": checkout },
            "constraints": [],
            "criteria": [],
            "objective": OBJECTIVE,
            "schemaVersion": SCHEMA_VERSION,
            "scope": { "commit": REVISION, "kind": "commit" },
            "taskCategory": TaskCategory::GeneralReview,
        }));
        // Only the path is not from here, and it was read by the same rules.
        let asked = asked.map_err(|_| CommandFailure::NotAnswered)?;
        self.host.settle_jobs(machine_id).await?;
        let now = self.host.now();
        let purpose = QualificationPurpose::Delegation;
        let mut assessed = self.host.assess(machine_id, &asked, purpose, now).await?;
        if let Some(refused) = assessed.qualification.refusal.take() {
            return Err(refusal(reason_of_refusal(refused.reason), refused.message).into());
        }
        let mut routes = std::mem::take(&mut assessed.qualification.routes).into_iter();
        let Some(route) = routes.find(|route| route.route_id == route_id) else {
            let message = format!(
                "Route {route_id} is not a delegation route on this machine: only a declared Claude Code or Codex \
                 executor of routing.executors[] is one, and the delegation policy admits no other launch."
            );
            return Err(refusal(AttemptRefusal::PolicyRefused, message).into());
        };
        if !route.admissible {
            let reason = reason_of_blockers(&route.blockers);
            let is_busy = reason == AttemptRefusal::PoolBusy;
            let busy = is_busy.then(|| assessed.who_fills_the_pool(&route)).flatten();
            let detail = busy.unwrap_or_else(|| {
                if route.exclusions.is_empty() {
                    "the route is not eligible".to_owned()
                } else {
                    route.exclusions.join(" ")
                }
            });
            let place = assessed.checkout.as_ref().map_or(checkout, |found| &found.path);
            let message = format!("The delegation policy does not admit route {route_id} for {place}: {detail}");
            return Err(refusal(reason, bound_message(&message)).into());
        }
        // A route is only judged when both are there.
        let (Some(found), Some(revision)) = (assessed.checkout, assessed.revision) else {
            return Err(CommandFailure::NotAnswered.into());
        };
        report::line(format_args!(
            "usage-engine delegation=admitted-review route={route_id} pool={} head={}",
            route.pool_id, revision.head_sha
        ));
        Ok(Admission {
            checkout: PathBuf::from(found.path),
            reservation: Reservation {
                base_sha: revision.base_sha.clone(),
                head_sha: revision.head_sha.clone(),
                max_concurrent: i64::from(route.requirements.max_concurrent),
                pool_id: route.pool_id,
            },
            revision,
        })
    }
}

/// Why no route is judged, in the words of a review.
const fn reason_of_refusal(reason: JobRefusal) -> AttemptRefusal {
    match reason {
        JobRefusal::CheckoutUnavailable | JobRefusal::CheckoutNotAdmitted => AttemptRefusal::TargetNotAllowed,
        JobRefusal::ScopeUnavailable | JobRefusal::ScopeUnsupported => AttemptRefusal::ScopeUnavailable,
        JobRefusal::TargetReserved => AttemptRefusal::TargetReserved,
        JobRefusal::InvalidRequest
        | JobRefusal::ActionUnsupported
        | JobRefusal::ScopeChanged
        | JobRefusal::NoAdmissibleRoute
        | JobRefusal::RouteNotAdmissible
        | JobRefusal::QualificationUnknown
        | JobRefusal::QualificationExpired
        | JobRefusal::QualificationMismatch
        | JobRefusal::PolicyChanged
        | JobRefusal::IdentityChanged
        | JobRefusal::PoolBusy
        | JobRefusal::AttemptsExhausted
        | JobRefusal::IdempotencyConflict
        | JobRefusal::ExecutorUnavailable
        | JobRefusal::RecursiveDelegation
        | JobRefusal::EngineStopping => AttemptRefusal::PolicyRefused,
    }
}

/// Why a route is not taken, in the words of a review. What may be over in a moment is told first.
fn reason_of_blockers(blockers: &[RouteBlocker]) -> AttemptRefusal {
    let told = [
        (RouteBlocker::PoolBusy, AttemptRefusal::PoolBusy),
        (RouteBlocker::IdentityChanged, AttemptRefusal::IdentityChanged),
        (RouteBlocker::Availability, AttemptRefusal::ExecutorUnavailable),
    ];
    let told = told.into_iter().find(|(blocker, _)| blockers.contains(blocker));
    told.map_or(AttemptRefusal::PolicyRefused, |(_, reason)| reason)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_may_be_over_in_a_moment_is_told_before_what_somebody_has_to_change() {
        let blockers = [
            RouteBlocker::Quota,
            RouteBlocker::Availability,
            RouteBlocker::IdentityChanged,
            RouteBlocker::PoolBusy,
        ];
        let told = (1..=blockers.len()).map(|count| reason_of_blockers(&blockers[..count]));
        let expected = [
            AttemptRefusal::PolicyRefused,
            AttemptRefusal::ExecutorUnavailable,
            AttemptRefusal::IdentityChanged,
            AttemptRefusal::PoolBusy,
        ];
        assert_eq!(told.collect::<Vec<_>>(), expected);
    }
}
