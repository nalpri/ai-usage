//! Launch requires complete native snapshots. The display windows have already lost absent fields.
use ai_usage_domain::text::trimmed;
use ai_usage_platform::clock::Clock;
use serde_json::Value;

use super::LaunchError;

fn no_credits(value: &Value) -> bool {
    value["hasCredits"] == false && value["unlimited"] == false
}

fn future(limit: &Value, now: f64) -> bool {
    limit["resetsAt"]
        .as_f64()
        .is_some_and(|s| s * 1000.0 > now && s * 1000.0 <= 8_640_000_000_000_000.0)
}

fn available(limit: &Value, now: f64) -> bool {
    let windows = [limit.get("primary"), limit.get("secondary")];
    limit["spendControlReached"] == false
        && limit.get("rateLimitReachedType") == Some(&Value::Null)
        && windows.iter().any(|w| w.is_some_and(Value::is_object))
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
                && future(&limit["individualLimit"], now)))
}

pub(super) fn check(quota: &Value, model: &str, clock: &Clock) -> Result<(), LaunchError> {
    let denied = LaunchError::CapacityUnavailable;
    let root = &quota["rateLimits"];
    if trimmed(model).is_empty() || quota["ordinaryUsageAllowed"] != true || !no_credits(&root["credits"]) {
        return Err(denied);
    }
    let by_id = match quota.get("rateLimitsByLimitId") {
        Some(Value::Null) => None,
        Some(Value::Object(map)) => Some(map.values()),
        _ => return Err(denied),
    };
    let mut global = false;

    let now_ms = clock.now().as_millisecond();
    #[expect(clippy::cast_precision_loss, reason = "calendar milliseconds fit in 53 bits")]
    let now = now_ms as f64;
    for limit in std::iter::once(root).chain(by_id.into_iter().flatten()) {
        if !limit["credits"].is_null() && !no_credits(&limit["credits"]) {
            return Err(denied);
        }
        match limit.get("normalModelSlug") {
            Some(Value::Null) if limit["limitId"] == "codex" => global = true,
            Some(Value::String(slug)) if !slug.is_empty() && trimmed(slug) == slug => {
                if slug != model {
                    continue;
                }
            }
            _ => return Err(denied),
        }
        if !available(limit, now) {
            return Err(denied);
        }
    }
    if global { Ok(()) } else { Err(denied) }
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
