//! The `data` member of the answer to `experimental.usage.limits` of OpenCode.

use serde_json::Value;

use super::observation::{QuotaObservation, QuotaState};
use super::payload::{identifier, instant_of_ms, percent, remaining_percent, text};
use super::reading::{Provider, Reading};
use super::window::{QuotaWindow, QuotaWindowScope};

pub const PROVIDER: Provider = Provider {
    key: "opencode",
    label: "OpenCode",
    source_key: "opencode-usage-limits",
};

/// The meters of an OpenCode Go subscription, in the order of the vendor's console: member, group and label. Their
/// durations are documented and not reported, so the windows have none.
const METERS: [(&str, &str, &str); 3] = [
    ("rolling", "5h", "5h"),
    ("weekly", "weekly", "Weekly"),
    ("monthly", "monthly", "Monthly"),
];

/// Reads the allowance of a Go subscription. `None` when `data` is no object, or the machine has no name.
///
/// The budgets beside it are caps on spending, which is something else than a quota, and are left out. A workspace
/// without a subscription is a normal reading without a window.
pub fn observe(reading: Reading, data: &Value) -> Option<QuotaObservation> {
    let go = data.as_object()?.get("go").and_then(Value::as_object);
    let windows: Vec<QuotaWindow> = METERS
        .into_iter()
        .filter_map(|(member, group, label)| window_of(go?.get(member)?, member, group, label))
        .collect();
    let state = if windows.is_empty() {
        QuotaState::Unsupported
    } else if windows.iter().any(|window| window.blocked) {
        QuotaState::Partial
    } else {
        QuotaState::Ok
    };
    Some(QuotaObservation {
        plan: go.map(|_| "go".to_owned()),
        state,
        windows,
        ..PROVIDER.observation(reading)?
    })
}

/// The text that names the workspace a reading is about, which is the account here. Only a digest of it may be kept.
pub fn account_identity(data: &Value) -> Option<String> {
    let id = identifier(text(data.get("workspace")?.get("id"))?)?;
    Some(format!("ai-usage opencode workspace v1\n{id}"))
}

fn window_of(meter: &Value, member: &str, group: &str, label: &str) -> Option<QuotaWindow> {
    let meter = meter.as_object()?;
    let used_percent = percent(meter.get("percent"));
    let resets_at = meter.get("resetsAt").and_then(Value::as_f64).and_then(instant_of_ms);
    if used_percent.is_none() && resets_at.is_none() {
        return None;
    }
    Some(QuotaWindow {
        // `limited` says that Go refuses requests until the window starts again.
        blocked: meter.get("limited") == Some(&Value::Bool(true)) || used_percent == Some(100.0),
        group: Some(group.to_owned()),
        id: format!("go:{member}"),
        label: label.to_owned(),
        limit_seconds: None,
        remaining_percent: remaining_percent(used_percent),
        resets_at,
        scope: QuotaWindowScope::Global,
        used_percent,
    })
}
