//! Strict reading of a qualification, including one made here. Older versions can name actions, tasks and
//! versions that the current qualifier cannot produce. Keep the whole checked document for transport.
//! A lone surrogate read as U+FFFD costs three bytes here and six in JavaScript, so a qualification over its
//! JavaScript byte limit can still pass this check.

use ai_usage_control::output::QualificationOutcome;
use ai_usage_control::routing::IdentityState;
use ai_usage_domain::delegation::{
    FactProvenance, FrozenBase, IdentityEvidence, ModelProvider, RouteBlocker, RouteContext, RuleEffect,
};
use ai_usage_domain::executor::{ExecutorHarness, is_fingerprint};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::review::{JobRefusal, QualificationPurpose};
use ai_usage_domain::text::is_longer;
use ai_usage_domain::usage_row::{MAX_EXACT_INTEGER, exact_count};
use ai_usage_domain::vocabulary::Vocabulary;
use serde::Serialize;
use serde_json::Value;

use super::qualification::{
    Citation, Decision, MAX_ASSUMPTIONS, MAX_BYTES, MAX_ENTRIES, MAX_ROUTES, MAX_RULES, MAX_TEXT, Qualification,
    decide_cited,
};
use super::request::{SCHEMA_VERSION, is_checkout_path, is_uuid};
use super::result::members;
use super::selection::Selection;
use crate::routing::is_id;

#[derive(Clone, Debug, Serialize)]
#[serde(transparent)]
pub struct StoredQualification(Value);

impl StoredQualification {
    pub fn read(value: &Value) -> Option<Self> {
        members(
            value,
            &[
                "admissibleRouteIds",
                "appliedRules",
                "assumptions",
                "checkout",
                "checkoutFacts",
                "omittedRoutes",
                "outcome",
                "purpose",
                "qualificationId",
                "qualifiedAt",
                "refusal",
                "request",
                "routes",
                "schemaVersion",
                "scope",
                "validUntil",
                "versions",
            ],
        )?;
        if stringify(value).len() > MAX_BYTES || !valid(value) || !consistent(value)? {
            return None;
        }
        // Every closed object in the parser is rebuilt in ascending key order.
        let mut document = value.clone();
        document.sort_all_objects();
        Some(Self(document))
    }

    pub fn document(&self) -> &Value {
        &self.0
    }

    fn citation(&self) -> Option<Citation<'_>> {
        let q = &self.0;
        let scope = &q["scope"];
        Some(Citation {
            purpose: QualificationPurpose::parse(q["purpose"].as_str()?)?,
            digest: q["request"]["digest"].as_str()?,
            qualification_id: q["qualificationId"].as_str()?,
            valid_until: Instant::parse(q["validUntil"].as_str()?)?,
            admissible_route_ids: q["admissibleRouteIds"]
                .as_array()?
                .iter()
                .map(Value::as_str)
                .collect::<Option<_>>()?,
            policy_revision: q["versions"]["policyRevision"].as_str()?,
            commits: scope["baseSha"].as_str().zip(scope["headSha"].as_str()),
        })
    }
}

/// As [`super::qualification::decide`], with the cited qualification read back from storage.
pub fn decide(
    selection: &Selection,
    cited: Option<&StoredQualification>,
    fresh: &Qualification,
    request_digest: &str,
    now: Instant,
) -> Decision {
    let citation = cited.and_then(StoredQualification::citation);
    decide_cited(selection, citation.as_ref(), fresh, request_digest, now)
}

fn valid(q: &Value) -> bool {
    let request = &q["request"];
    let versions = &q["versions"];
    q["schemaVersion"].as_f64() == Some(f64::from(SCHEMA_VERSION))
        && texts(&q["admissibleRouteIds"], MAX_ROUTES)
        && list(&q["appliedRules"], MAX_RULES, rule)
        && texts(&q["assumptions"], MAX_ASSUMPTIONS)
        && nullable(&q["checkout"], checkout)
        && nullable(&q["checkoutFacts"], facts)
        && count(&q["omittedRoutes"])
        && word(&q["outcome"], QualificationOutcome::parse)
        && word(&q["purpose"], QualificationPurpose::parse)
        && q["qualificationId"].as_str().is_some_and(is_uuid)
        && instant(&q["qualifiedAt"])
        && nullable(&q["refusal"], |r| {
            members(r, &["message", "reason"]).is_some() && text(&r["message"]) && word(&r["reason"], JobRefusal::parse)
        })
        && members(request, &["action", "digest", "taskCategory"]).is_some()
        && text(&request["action"])
        && hex(&request["digest"], &[64])
        && text(&request["taskCategory"])
        && list(&q["routes"], MAX_ROUTES, route)
        && nullable(&q["scope"], scope)
        && instant(&q["validUntil"])
        && members(
            versions,
            &["catalogRevision", "policyRevision", "qualifier", "selectorContract"],
        )
        .is_some()
        && hex(&versions["catalogRevision"], &[16])
        && hex(&versions["policyRevision"], &[16])
        && text(&versions["qualifier"])
        && text(&versions["selectorContract"])
}

fn consistent(q: &Value) -> Option<bool> {
    let ids = q["admissibleRouteIds"].as_array()?;
    let admissible = q["routes"]
        .as_array()?
        .iter()
        .filter(|route| route["admissible"] == true);
    let refused = !q["refusal"].is_null();
    Some(
        ids.len() == admissible.clone().count()
            && admissible.map(|route| &route["routeId"]).all(|id| ids.contains(id))
            && (q["outcome"] == "refused") == refused
            && (q["outcome"] == "routes-available") == (!refused && !ids.is_empty()),
    )
}

fn checkout(v: &Value) -> bool {
    members(v, &["admittedBy", "path", "projectLabel"]).is_some()
        && nullable(&v["admittedBy"], text)
        && v["path"].as_str().is_some_and(is_checkout_path)
        && text(&v["projectLabel"])
}

fn facts(v: &Value) -> bool {
    members(v, &["gitAuthorEmail", "githubAccount", "githubOwners", "repositories"]).is_some()
        && fact(&v["gitAuthorEmail"], false)
        && fact(&v["githubAccount"], false)
        && fact(&v["githubOwners"], true)
        && fact(&v["repositories"], true)
}

fn fact(v: &Value, multiple: bool) -> bool {
    members(v, &["provenance", "source", "value"]).is_some()
        && word(&v["provenance"], FactProvenance::parse)
        && (multiple || v["provenance"] != "partial")
        && text(&v["source"])
        && nullable(
            &v["value"],
            |value| if multiple { texts(value, 64) } else { text(value) },
        )
}

fn scope(v: &Value) -> bool {
    members(
        v,
        &[
            "base",
            "baseRef",
            "baseSha",
            "commitCount",
            "headRef",
            "headSha",
            "kind",
        ],
    )
    .is_some()
        && word(&v["base"], FrozenBase::parse)
        && nullable(&v["baseRef"], text)
        && object_id(&v["baseSha"])
        && count(&v["commitCount"])
        && text(&v["headRef"])
        && object_id(&v["headSha"])
        && matches!(v["kind"].as_str(), Some("commit" | "range"))
}

fn rule(v: &Value) -> bool {
    members(v, &["applies", "effect", "id", "reason"]).is_some()
        && matches!(v["applies"].as_str(), Some("assumed" | "yes"))
        && word(&v["effect"], RuleEffect::parse)
        && text(&v["id"])
        && text(&v["reason"])
}

fn route(v: &Value) -> bool {
    let admissible = v["admissible"] == true;
    members(
        v,
        &[
            "accountScope",
            "admissible",
            "advantages",
            "blockers",
            "context",
            "effort",
            "exclusions",
            "harness",
            "identity",
            "label",
            "limits",
            "liveJobsInPool",
            "missing",
            "model",
            "orderHint",
            "poolId",
            "provider",
            "quota",
            "requirements",
            "routeId",
        ],
    )
    .is_some()
        && nullable(&v["accountScope"], routing_id)
        && v["admissible"].is_boolean()
        && texts(&v["advantages"], MAX_ENTRIES)
        && list(&v["blockers"], RouteBlocker::ALL.len(), |b| {
            word(b, RouteBlocker::parse)
        })
        && admissible == v["blockers"].as_array().is_some_and(Vec::is_empty)
        && nullable(&v["context"], |c| word(c, RouteContext::parse))
        && nullable(&v["effort"], text)
        && texts(&v["exclusions"], MAX_ENTRIES)
        && word(&v["harness"], ExecutorHarness::parse)
        && nullable(&v["identity"], identity)
        && text(&v["label"])
        && texts(&v["limits"], MAX_ENTRIES)
        && count(&v["liveJobsInPool"])
        && texts(&v["missing"], MAX_ENTRIES)
        && nullable(&v["model"], text)
        && nullable(&v["orderHint"], |hint| admissible && count(hint))
        && routing_id(&v["poolId"])
        && word(&v["provider"], ModelProvider::parse)
        && list(&v["quota"], MAX_ENTRIES, quota)
        && requirements(&v["requirements"])
        && routing_id(&v["routeId"])
}

fn identity(v: &Value) -> bool {
    let fingerprint = |value: &Value| value.as_str().is_some_and(is_fingerprint);
    members(v, &["declared", "observed", "state"]).is_some()
        && nullable(&v["declared"], fingerprint)
        && nullable(&v["observed"], fingerprint)
        && word(&v["state"], IdentityState::parse)
}

fn quota(v: &Value) -> bool {
    members(v, &["label", "observedAt", "remainingPercent", "resetsAt", "scope"]).is_some()
        && text(&v["label"])
        && nullable(&v["observedAt"], instant)
        && nullable(&v["remainingPercent"], percent)
        && nullable(&v["resetsAt"], instant)
        && matches!(v["scope"].as_str(), Some("account" | "model" | "unknown"))
}

fn requirements(v: &Value) -> bool {
    let positive = |value: &Value| count(value) && value.as_f64() > Some(0.0);
    members(
        v,
        &["identityEvidence", "maxAttempts", "maxConcurrent", "reservePercent"],
    )
    .is_some()
        && word(&v["identityEvidence"], IdentityEvidence::parse)
        && positive(&v["maxAttempts"])
        && positive(&v["maxConcurrent"])
        && percent(&v["reservePercent"])
}

fn count(value: &Value) -> bool {
    value
        .as_number()
        .and_then(exact_count)
        .is_some_and(|n| n <= MAX_EXACT_INTEGER)
}

fn percent(value: &Value) -> bool {
    value.as_f64().is_some_and(|n| (0.0..=100.0).contains(&n))
}

fn word<T>(value: &Value, parse: fn(&str) -> Option<T>) -> bool {
    value.as_str().and_then(parse).is_some()
}

fn instant(value: &Value) -> bool {
    word(value, Instant::parse)
}

fn nullable(value: &Value, test: impl FnOnce(&Value) -> bool) -> bool {
    value.is_null() || test(value)
}

fn list(value: &Value, max: usize, test: impl Fn(&Value) -> bool) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.len() <= max && items.iter().all(test))
}

fn texts(value: &Value, max: usize) -> bool {
    list(value, max, text)
}

fn text(value: &Value) -> bool {
    value.as_str().is_some_and(|s| !s.is_empty() && !is_longer(s, MAX_TEXT))
}

fn routing_id(value: &Value) -> bool {
    value.as_str().is_some_and(is_id)
}

fn hex(value: &Value, lengths: &[usize]) -> bool {
    value
        .as_str()
        .is_some_and(|s| lengths.contains(&s.len()) && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

pub(super) fn object_id(value: &Value) -> bool {
    hex(value, &[40, 64])
}
