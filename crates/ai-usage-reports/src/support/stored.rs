//! What is published beside the rows of a revision, judged again each time it is read. Nothing of it is used when one part
//! breaks a rule. The Rust counterpart of `FocusedReportSupportSchema` and `isProviderStatusDataset` of
//! `packages/report-core`.

pub(crate) mod project_groups;

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::{ExactJson, is_out_of_range};
use ai_usage_domain::text::trimmed;
use ai_usage_domain::time_zone::ReportTimeZone;
use ai_usage_store::StoreFailure;
use ai_usage_store::quota_observation::is_rfc3339;
use ai_usage_store::report_support::MAX_SUPPORT_ITEMS;
use serde_json::{Map, Value};

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Everything that a support may have.
const MEMBERS: [&str; 11] = [
    "analytics",
    "datasets",
    "facets",
    "filters",
    "generatedAt",
    "machineFreshness",
    "omittedRows",
    "projectGroupConfigs",
    "projectGroups",
    "timeZone",
    "warnings",
];

#[derive(Debug)]
pub(crate) struct StoredSupport {
    members: Map<String, Value>,
    /// The member with the states of the providers that is valid. Older revisions hold them among the facets. Without one,
    /// the rest of the support is still of use.
    status_holder: Option<&'static str>,
}

impl StoredSupport {
    pub(crate) fn of(stored: Value) -> Result<Self, StoreFailure> {
        let Value::Object(members) = stored else {
            return Err(Self::invalid());
        };
        if !is_support(&members) {
            return Err(Self::invalid());
        }
        let status_holder = ["datasets", "facets"]
            .into_iter()
            .find(|holder| status_in(&members, holder).is_some_and(is_provider_status));
        Ok(Self { members, status_holder })
    }

    /// The same for a read of the whole report, which says a little more of what is wrong.
    pub(crate) fn of_report(exact: &ExactJson) -> Result<Self, StoreFailure> {
        let stored = as_sqlite_holds(exact, exact.value());
        let Value::Object(members) = &stored else {
            return Err(StoreFailure::corrupt("focused report support must be an object"));
        };
        let refusal = if ["rows", "tableRows"].iter().any(|name| members.contains_key(*name)) {
            "Focused report support must not contain report rows"
        } else if !members.keys().all(|name| MEMBERS.contains(&name.as_str())) {
            "Report payload must be an object with supported fields"
        } else {
            "Report payload contains invalid required fields"
        };
        let mut payload = members.clone();
        payload.remove("machineFreshness");
        if is_support(&payload) {
            return Self::of(stored);
        }
        Err(StoreFailure::corrupt(refusal))
    }

    fn invalid() -> StoreFailure {
        StoreFailure::corrupt("Report revision contains an invalid support context")
    }

    /// A member that every support has.
    pub(crate) fn member(&self, name: &str) -> &Value {
        self.members.get(name).unwrap_or(&Value::Null)
    }

    /// What the report was published with about its projects: the groups that were configured, what each came to, and the
    /// warnings. Only here a configured group has no member that nobody knows.
    pub(crate) fn context_of_projects(&self) -> Result<Map<String, Value>, StoreFailure> {
        if self
            .members
            .get("projectGroupConfigs")
            .is_some_and(|configs| !project_groups::are_known(configs))
        {
            return Err(StoreFailure::corrupt(
                "Report revision has a project group of another version",
            ));
        }
        Ok(["projectGroupConfigs", "projectGroups", "warnings"]
            .into_iter()
            .filter_map(|name| Some((name.to_owned(), self.members.get(name)?.clone())))
            .collect())
    }

    pub(crate) fn warnings(&self) -> Option<&Vec<Value>> {
        self.members.get("warnings")?.as_array()
    }

    /// When each machine was last seen. `None` when nobody looked.
    pub(super) fn machine_freshness(&self) -> Option<&Map<String, Value>> {
        self.members.get("machineFreshness")?.as_object()
    }

    pub(super) fn seen_machines(&self) -> Option<&Vec<Value>> {
        self.machine_freshness()?.get("machines")?.as_array()
    }

    /// How many machines the publication left out itself.
    pub(super) fn omitted_machines(&self) -> u64 {
        let omitted = self
            .machine_freshness()
            .and_then(|freshness| freshness.get("omittedMachines"));
        omitted.map_or(0, whole)
    }

    pub(super) fn provider_status(&self) -> Option<&Map<String, Value>> {
        status_in(&self.members, self.status_holder?)?.as_object()
    }

    pub(super) fn providers(&self) -> Option<&Vec<Value>> {
        self.provider_status()?.get("providers")?.as_array()
    }
}

/// A part of the support with U+FFFD for each half that a cut left. A number that no double holds stays one.
fn as_sqlite_holds(exact: &ExactJson, part: &Value) -> Value {
    let text = |text: &str| exact.stored(text).into_owned();
    match part {
        Value::String(held) => Value::String(text(held)),
        Value::Array(items) => items.iter().map(|item| as_sqlite_holds(exact, item)).collect(),
        Value::Object(members) => members
            .iter()
            .map(|(name, member)| (text(name), as_sqlite_holds(exact, member)))
            .collect(),
        Value::Null | Value::Bool(_) | Value::Number(_) => part.clone(),
    }
}

fn status_in<'a>(support: &'a Map<String, Value>, holder: &str) -> Option<&'a Value> {
    support.get(holder)?.get("providerStatus")
}

/// The number that [`is_count`] accepted, however JSON spells it.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a whole number within the exact doubles"
)]
fn whole(count: &Value) -> u64 {
    count.as_f64().unwrap_or_default() as u64
}

fn is_support(support: &Map<String, Value>) -> bool {
    has_each(
        support,
        &["analytics", "filters", "generatedAt", "omittedRows", "timeZone"],
    ) && support.iter().all(|(name, value)| match name.as_str() {
        "analytics" => is_analytics(value),
        "datasets" | "facets" => value.is_object() && is_finite(value),
        "filters" => is_filters(value),
        "generatedAt" => is_instant(value),
        "machineFreshness" => is_machine_freshness(value),
        "omittedRows" => is_count(value),
        "projectGroupConfigs" => project_groups::are_configs(value),
        "projectGroups" => is_list(value, project_groups::is_group),
        "timeZone" => value.as_str().is_some_and(is_time_zone),
        "warnings" => is_list(value, is_warning),
        _ => false,
    })
}

fn is_analytics(value: &Value) -> bool {
    has_exactly(
        value,
        &[
            "averageDurationMs",
            "byHarness",
            "byModel",
            "byProvider",
            "costPer100Lines",
            "durationMs",
            "durationRows",
            "lineCount",
            "linesA",
            "linesD",
            "meanCost",
            "medianCost",
            "pricedCount",
            "recentSessions",
            "sessionCount",
            "tools",
            "totalCost",
            "turns",
            "unpricedCount",
        ],
        |name, value| match name {
            "averageDurationMs" | "costPer100Lines" => value.is_null() || value.is_number(),
            "byHarness" | "byModel" | "byProvider" => is_list(value, is_analytics_group),
            "meanCost" | "medianCost" | "totalCost" => value.is_number(),
            _ => is_count(value),
        },
    )
}

fn is_analytics_group(value: &Value) -> bool {
    let is_group = has_exactly(
        value,
        &[
            "ambiguous",
            "cache",
            "cacheHitPct",
            "costPer100Lines",
            "costPercent",
            "costPerSession",
            "costSum",
            "fresh",
            "harness",
            "inp",
            "key",
            "lineCount",
            "linesA",
            "linesD",
            "medianCost",
            "priced",
            "provider",
            "sessions",
            "tools",
            "turns",
            "unpriced",
            "unpricedFreshTokens",
            "usageUnavailable",
        ],
        |name, value| match name {
            "harness" | "key" | "provider" => value.is_string(),
            "cacheHitPct" | "costPercent" | "costSum" => is_amount(value),
            "costPer100Lines" | "costPerSession" | "medianCost" => value.is_null() || value.is_number(),
            _ => is_count(value),
        },
    );
    let is_zero = |name: &str| value.get(name).and_then(Value::as_f64) == Some(0.0);
    // Tokens without a price belong to a Session without one.
    is_group && (!is_zero("unpriced") || is_zero("unpricedFreshTokens"))
}

fn is_filters(value: &Value) -> bool {
    has_exactly(
        value,
        &["limit", "minTokens", "project", "since", "sort"],
        |name, value| match name {
            "limit" => value.is_null() || is_count(value),
            "minTokens" => is_count(value),
            "project" => value.is_null() || value.is_string(),
            "since" => value.is_null() || is_instant(value),
            _ => is_one_of(value, &["cost", "date", "tokens"]),
        },
    )
}

fn is_machine_freshness(value: &Value) -> bool {
    let is_common = |name: &str, value: &Value| match name {
        "kind" => true,
        "observedAt" => is_instant(value),
        _ => is_count(value),
    };
    match value.get("kind").and_then(Value::as_str) {
        Some("unavailable") => has_exactly(
            value,
            &["kind", "observedAt", "omittedMachines", "reason", "skippedRows"],
            |name, value| match name {
                "reason" => is_one_of(value, &["bootstrap-budget", "not-captured"]),
                _ => is_common(name, value),
            },
        ),
        Some("available") => has_exactly(
            value,
            &["kind", "machines", "observedAt", "omittedMachines", "skippedRows"],
            |name, value| match name {
                "machines" => value.as_array().is_some_and(|machines| are_machines(machines)),
                _ => is_common(name, value),
            },
        ),
        _ => false,
    }
}

fn are_machines(machines: &[Value]) -> bool {
    let mut ids = HashSet::new();
    machines.len() <= MAX_SUPPORT_ITEMS
        && machines.iter().all(|machine| {
            has_exactly(machine, &["id", "label", "lastSeenAt"], |name, value| match name {
                "lastSeenAt" => is_instant(value),
                _ => is_filled(value),
            }) && ids.insert(machine.get("id").and_then(Value::as_str))
        })
}

pub(crate) fn is_warning(value: &Value) -> bool {
    has_some(value, &["message"], |name, value| match name {
        "groupId" | "groupName" | "harness" | "message" | "operation" | "path" | "sql" => value.is_string(),
        "reason" => is_one_of(
            value,
            &["broad-selector", "legacy-alias", "partial-group", "unmatched-group"],
        ),
        "selectors" => is_list(value, |selector| {
            has_some(selector, &[], |name, value| {
                project_groups::SELECTOR_MEMBERS.contains(&name) && is_filled(value)
            }) && selector.as_object().is_some_and(|members| !members.is_empty())
        }),
        _ => false,
    })
}

pub(crate) fn is_provider_status(value: &Value) -> bool {
    has_exactly(
        value,
        &["generatedAt", "providers", "schemaVersion"],
        |name, value| match name {
            "generatedAt" => is_timestamp(value),
            "providers" => is_list(value, is_provider),
            _ => value.as_f64() == Some(1.0),
        },
    )
}

pub(crate) fn is_provider(value: &Value) -> bool {
    has_some(
        value,
        &["generatedAt", "key", "label", "source", "state", "windows"],
        |name, value| match name {
            "accountLabel" | "creditsBalance" | "plan" => value.is_null() || value.is_string(),
            "generatedAt" => is_timestamp(value),
            "key" | "label" | "machineId" | "machineLabel" => is_name(value),
            "resetCredits" => is_list(value, is_reset_credit),
            "resetCreditsAvailable" => value.is_null() || is_amount(value),
            "source" => is_one_of(value, &["local-history", "live-api", "manual", "unsupported"]),
            "state" => is_one_of(
                value,
                &["ok", "partial", "auth-required", "unsupported", "stale", "error"],
            ),
            "warnings" => is_list(value, is_name),
            "windows" => is_list(value, is_quota_window),
            _ => false,
        },
    )
}

fn is_reset_credit(value: &Value) -> bool {
    has_exactly(
        value,
        &["daysLeft", "expiresAt", "grantedAt", "status", "title"],
        |name, value| match name {
            "daysLeft" => value.is_null() || is_amount(value),
            "expiresAt" | "grantedAt" => value.is_null() || is_timestamp(value),
            _ => value.is_string(),
        },
    )
}

fn is_quota_window(value: &Value) -> bool {
    has_exactly(
        value,
        &[
            "blocked",
            "group",
            "id",
            "label",
            "limitSeconds",
            "remainingPercent",
            "resetsAt",
            "scope",
            "usedPercent",
        ],
        |name, value| match name {
            "blocked" => value.is_boolean(),
            "group" => value.is_null() || is_name(value),
            "limitSeconds" => value.is_null() || value.as_f64().is_some_and(|seconds| seconds > 0.0),
            "remainingPercent" | "usedPercent" => {
                value.is_null() || value.as_f64().is_some_and(|share| (0.0..=100.0).contains(&share))
            }
            "resetsAt" => value.is_null() || is_timestamp(value),
            "scope" => is_one_of(value, &["global", "model", "provider", "unknown"]),
            _ => is_name(value),
        },
    )
}

/// Whether an object has these members and no other, each of them valid.
pub(crate) fn has_exactly(value: &Value, names: &[&str], is_valid: impl Fn(&str, &Value) -> bool) -> bool {
    value.as_object().is_some_and(|members| members.len() == names.len()) && has_some(value, names, is_valid)
}

/// Whether an object has at least the `required` members, and only valid ones.
pub(crate) fn has_some(value: &Value, required: &[&str], is_valid: impl Fn(&str, &Value) -> bool) -> bool {
    value
        .as_object()
        .is_some_and(|members| has_each(members, required) && members.iter().all(|(name, value)| is_valid(name, value)))
}

fn has_each(members: &Map<String, Value>, names: &[&str]) -> bool {
    names.iter().copied().all(|name| members.contains_key(name))
}

pub(crate) fn is_list(value: &Value, is_item: impl Fn(&Value) -> bool) -> bool {
    value.as_array().is_some_and(|items| items.iter().all(is_item))
}

/// Whether every number in it is within the range of a double.
pub(crate) fn is_finite(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().all(is_finite),
        Value::Object(members) => !is_out_of_range(value) && members.values().all(is_finite),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => true,
    }
}

fn is_amount(value: &Value) -> bool {
    value.as_f64().is_some_and(|amount| amount >= 0.0)
}

fn is_count(value: &Value) -> bool {
    value
        .as_f64()
        .is_some_and(|count| (0.0..=MAX_SAFE_INTEGER).contains(&count) && count.fract() == 0.0)
}

pub(crate) fn is_filled(value: &Value) -> bool {
    value.as_str().is_some_and(|text| !text.is_empty())
}

fn is_name(value: &Value) -> bool {
    value.as_str().is_some_and(|text| !trimmed(text).is_empty())
}

pub(crate) fn is_one_of(value: &Value, words: &[&str]) -> bool {
    value.as_str().is_some_and(|text| words.contains(&text))
}

/// An instant in the one spelling of `Date.toISOString`.
fn is_instant(value: &Value) -> bool {
    value.as_str().is_some_and(|text| Instant::parse(text).is_some())
}

/// An instant in the spelling of a provider.
pub(crate) fn is_timestamp(value: &Value) -> bool {
    value.as_str().is_some_and(is_rfc3339)
}

fn is_time_zone(name: &str) -> bool {
    ReportTimeZone::parse(name).is_ok_and(|zone| zone.name() == name)
}

#[cfg(test)]
pub(super) mod tests {
    use ai_usage_domain::json_input::from_str;
    use serde_json::json;

    use super::*;

    /// A valid support with these members instead of its own.
    pub(crate) fn support_with(members: &Value) -> Value {
        let mut support = json!({
            "analytics": {
                "averageDurationMs": null, "byHarness": [], "byModel": [], "byProvider": [], "costPer100Lines": null,
                "durationMs": 0, "durationRows": 0, "lineCount": 0, "linesA": 0, "linesD": 0, "meanCost": 0, "medianCost": 0,
                "pricedCount": 0, "recentSessions": 0, "sessionCount": 0, "tools": 0, "totalCost": 0, "turns": 0,
                "unpricedCount": 0,
            },
            "filters": { "limit": null, "minTokens": 0, "project": null, "since": null, "sort": "date" },
            "generatedAt": "2026-07-15T11:59:00.000Z",
            "omittedRows": 0,
            "timeZone": "America/New_York",
        });
        for (name, member) in members.as_object().unwrap() {
            support[name] = member.clone();
        }
        support
    }

    fn is_valid(members: &Value) -> bool {
        StoredSupport::of(support_with(members)).is_ok()
    }

    fn status(providers: &Value) -> Value {
        json!({ "providerStatus": { "generatedAt": "2026-07-15T11:59:00Z", "providers": providers, "schemaVersion": 1 } })
    }

    #[test]
    fn each_member_keeps_its_rules() {
        let selector = json!({ "project": "a" });
        let group = |id: &str, source: &Value| json!({ "id": id, "name": "Group", "sources": [source] });
        for (members, expected) in [
            (json!({}), true),
            (json!({ "surprise": 1 }), false),
            (json!({ "omittedRows": 1.0 }), true),
            (json!({ "omittedRows": 1.5 }), false),
            (json!({ "omittedRows": 9_007_199_254_740_992_u64 }), false),
            (json!({ "generatedAt": "2026-07-15T11:59:00Z" }), false),
            (json!({ "timeZone": "Mars/Olympus" }), false),
            (json!({ "timeZone": "europe/paris" }), false),
            (json!({ "datasets": [] }), false),
            (
                json!({ "warnings": [{ "message": "", "selectors": [selector] }] }),
                true,
            ),
            (json!({ "warnings": [{ "message": "", "selectors": [{}] }] }), false),
            (json!({ "warnings": [{ "message": "", "reason": "other" }] }), false),
            (
                json!({ "projectGroupConfigs": [group("a", &selector), group("b", &json!({ "project": "b", "more": 1 }))] }),
                true,
            ),
            (
                json!({ "projectGroupConfigs": [group("a", &selector), group("a", &json!({ "project": "b" }))] }),
                false,
            ),
            (
                json!({ "projectGroupConfigs": [group("a", &selector), group("b", &json!({ "machineId": "m", "project": "A" }))] }),
                false,
            ),
        ] {
            assert_eq!(is_valid(&members), expected, "{members}");
        }
        let mut incomplete = support_with(&json!({}));
        incomplete.as_object_mut().unwrap().remove("timeZone");
        assert!(StoredSupport::of(incomplete).is_err());
    }

    #[test]
    fn a_machine_is_seen_once() {
        let freshness = |machines: &[&str]| {
            let machines: Vec<_> = machines
                .iter()
                .map(|id| json!({ "id": id, "label": "Machine", "lastSeenAt": "2026-07-01T00:00:00.000Z" }))
                .collect();
            json!({ "machineFreshness": {
                "kind": "available", "machines": machines, "observedAt": "2026-07-15T11:59:00.000Z", "omittedMachines": 0, "skippedRows": 0,
            } })
        };
        assert!(is_valid(&freshness(&["a", "b"])));
        assert!(!is_valid(&freshness(&["a", "a"])));
        assert!(!is_valid(&freshness(&[""])));
    }

    #[test]
    fn a_number_that_no_double_holds_is_refused() {
        let stored = support_with(&json!({ "facets": { "other": 0 } }))
            .to_string()
            .replace("\"other\":0", "\"other\":1e400");
        assert!(StoredSupport::of(from_str(&stored).unwrap()).is_err());
        let refusal = StoredSupport::of_report(&ExactJson::read(&stored).unwrap()).unwrap_err();
        assert!(refusal.to_string().contains("invalid required fields"), "{refusal}");
    }

    #[test]
    fn the_states_of_the_providers_are_taken_from_where_they_are_valid() {
        let provider = json!({
            "generatedAt": "2026-07-15T11:59:00+02:00", "key": "a", "label": "A", "plan": null, "source": "manual", "state": "ok", "windows": [],
        });
        let mut nameless = provider.clone();
        nameless["label"] = json!(" ");
        let count = |members: &Value| {
            let support = StoredSupport::of(support_with(members)).unwrap();
            support.providers().map(Vec::len)
        };
        let valid = status(&json!([provider]));
        let invalid = status(&json!([nameless]));
        assert_eq!(
            count(&json!({ "datasets": valid, "facets": status(&json!([])) })),
            Some(1)
        );
        assert_eq!(count(&json!({ "datasets": invalid, "facets": valid })), Some(1));
        assert_eq!(count(&json!({ "datasets": invalid })), None);
        assert_eq!(count(&json!({})), None);
    }
}
