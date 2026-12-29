//! Launch requires complete native snapshots. The display windows have already lost absent fields.
use ai_usage_domain::text::trimmed;
use ai_usage_platform::clock::Clock;
use serde_json::Value;

use super::{CapacityReason, LaunchError};

fn no_credits(value: &Value) -> bool {
    value["hasCredits"] == false && value["unlimited"] == false
}

fn future(limit: &Value, now: f64) -> bool {
    limit["resetsAt"]
        .as_f64()
        .is_some_and(|s| s * 1000.0 > now && s * 1000.0 <= 8_640_000_000_000_000.0)
}

fn check_snapshot(limit: &Value, now: f64) -> Result<(), CapacityReason> {
    use CapacityReason::{Denied, UnknownCapacity};
    if limit["spendControlReached"] == true || !limit["rateLimitReachedType"].is_null() {
        return Err(Denied);
    }
    if limit["spendControlReached"] != false || limit.get("rateLimitReachedType") != Some(&Value::Null) {
        return Err(UnknownCapacity);
    }
    let windows = [limit.get("primary"), limit.get("secondary")];
    if windows
        .iter()
        .flatten()
        .any(|w| w["usedPercent"].as_f64().is_some_and(|n| n >= 100.0))
    {
        return Err(Denied);
    }
    let available = windows.iter().any(|w| w.is_some_and(Value::is_object))
        && windows.into_iter().all(|w| {
            w.is_some_and(|w| {
                w.is_null()
                    || (w["usedPercent"].as_f64().is_some_and(|n| (0.0..100.0).contains(&n))
                        && w["windowDurationMins"]
                            .as_f64()
                            .is_some_and(|n| n > 0.0 && (60.0 * n).is_finite())
                        && future(w, now))
            })
        })
        && (limit["individualLimit"].is_null()
            || (limit["individualLimit"]["remainingPercent"]
                .as_f64()
                .is_some_and(|n| n > 0.0 && n <= 100.0)
                && future(&limit["individualLimit"], now)));
    if available { Ok(()) } else { Err(UnknownCapacity) }
}

pub(super) fn check(quota: &Value, model: &str, clock: &Clock) -> Result<(), LaunchError> {
    let unknown = LaunchError::CapacityUnavailable(CapacityReason::UnknownCapacity);
    let root = &quota["rateLimits"];
    if trimmed(model).is_empty() || !root.is_object() {
        return Err(unknown);
    }
    if !no_credits(&root["credits"]) {
        return Err(LaunchError::Credits);
    }
    if quota["ordinaryUsageAllowed"] != true {
        return Err(LaunchError::CapacityUnavailable(CapacityReason::IncludedUsage));
    }
    let by_id = match quota.get("rateLimitsByLimitId") {
        Some(Value::Null) => None,
        Some(Value::Object(map)) => Some(map.values()),
        _ => return Err(unknown),
    };
    let mut global = false;

    let now_ms = clock.now().as_millisecond();
    #[expect(clippy::cast_precision_loss, reason = "calendar milliseconds fit in 53 bits")]
    let now = now_ms as f64;
    for limit in std::iter::once(root).chain(by_id.into_iter().flatten()) {
        if !limit.is_object() {
            return Err(unknown);
        }
        if !limit["credits"].is_null() && !no_credits(&limit["credits"]) {
            return Err(LaunchError::Credits);
        }
        match limit.get("normalModelSlug") {
            Some(Value::Null) if limit["limitId"] == "codex" => global = true,
            Some(Value::String(slug)) if !slug.is_empty() && trimmed(slug) == slug => {
                if slug != model {
                    continue;
                }
            }
            _ => return Err(LaunchError::CapacityUnavailable(CapacityReason::UnknownAlias)),
        }
        check_snapshot(limit, now).map_err(LaunchError::CapacityUnavailable)?;
    }
    if global { Ok(()) } else { Err(unknown) }
}

pub(super) fn changed(limit: &Value, model: &str) -> bool {
    let other = limit["normalModelSlug"]
        .as_str()
        .is_some_and(|s| !s.is_empty() && trimmed(s) == s && s != model);
    (limit["credits"].is_object() && !no_credits(&limit["credits"]))
        || (!other
            && (!limit["rateLimitReachedType"].is_null()
                || limit["spendControlReached"] == true
                || ["primary", "secondary"]
                    .iter()
                    .any(|key| limit[*key]["usedPercent"].as_f64().is_some_and(|n| n >= 100.0))))
}
