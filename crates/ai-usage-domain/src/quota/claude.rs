//! The answer of the `get_usage` control request of Claude Code.
//!
//! The vendor does not document it and says that it may change. So whatever cannot be read here is a reading without a
//! window, never a failure.

use indexmap::IndexMap;
use jiff::tz::TimeZone;
use serde_json::Value;

use super::observation::{QuotaObservation, QuotaState};
use super::payload::{instant, percent, remaining_percent, text};
use super::reading::{Provider, Reading};
use super::window::{QuotaWindow, QuotaWindowScope};

pub const PROVIDER: Provider = Provider {
    key: "claude",
    label: "Claude",
    source_key: "claude-agent-sdk",
};

/// Reads the plan limits of an account. `None` when the machine has no name.
///
/// `account` is what the client said of it when the session opened. It explains a reading without a window, and nothing
/// else: measured windows always win over it.
pub fn observe(reading: Reading, usage: &Value, account: Option<&Value>) -> Option<QuotaObservation> {
    let windows = windows_of(usage.get("rate_limits"), &reading.time_zone);
    let state = if windows.is_empty() {
        if is_signed_out(account) {
            QuotaState::AuthRequired
        } else {
            QuotaState::Unsupported
        }
    } else if usage.get("rate_limits_available") == Some(&Value::Bool(false)) {
        QuotaState::Unsupported
    } else if windows.iter().any(|window| window.blocked) {
        QuotaState::Partial
    } else {
        QuotaState::Ok
    };
    Some(QuotaObservation {
        plan: text(usage.get("subscription_type")),
        state,
        windows,
        ..PROVIDER.observation(reading)?
    })
}

/// Whether the account is, for certain, one of the vendor's own without any credential.
///
/// Somebody who is signed out and somebody with an API key get the same empty usage. Short of this evidence nobody is
/// asked to sign in. The session is opened without the settings files of the user, so a credential that only they name
/// is not seen, and that machine reads as signed out.
fn is_signed_out(account: Option<&Value>) -> bool {
    let Some(account) = account.and_then(Value::as_object) else {
        return false;
    };
    let is_absent_or =
        |member: &str, expected: &str| account.get(member).is_none_or(|value| value.as_str() == Some(expected));
    account.get("tokenSource").and_then(Value::as_str) == Some("none")
        && is_absent_or("apiKeySource", "none")
        && is_absent_or("apiProvider", "firstParty")
        && !account.contains_key("subscriptionType")
}

fn windows_of(limits: Option<&Value>, zone: &TimeZone) -> Vec<QuotaWindow> {
    let Some(limits) = limits else {
        return Vec::new();
    };
    let entries = |member: &str| limits.get(member).and_then(Value::as_array).into_iter().flatten();
    let mut windows = IndexMap::new();
    let mut add = |window: Option<QuotaWindow>| {
        if let Some(window) = window {
            windows.entry(window.id.clone()).or_insert(window);
        }
    };
    // The list says the most. The two named members say the same with less, and serve when it is absent.
    let listed: Vec<QuotaWindow> = entries("limits")
        .filter_map(|entry| listed_window(entry, zone))
        .collect();
    if listed.is_empty() {
        let named = |member: &str| Measure::of(limits.get(member), "utilization", zone);
        add(named("five_hour").map(|measure| measure.window("session", "5h", "5h")));
        add(named("seven_day").map(|measure| measure.window("weekly_all", "Weekly", "weekly")));
    }
    for window in listed {
        add(Some(window));
    }
    for entry in entries("model_scoped") {
        add(model_window(entry, zone));
    }
    windows.into_values().collect()
}

/// An entry of `limits`. Its `kind` names it, so one that is not known here still gives a window.
///
/// Its `severity` is a scale that warns well before the end, so only a window that is used up is blocked. The client
/// never gives a duration, and none is made up from the group.
fn listed_window(entry: &Value, zone: &TimeZone) -> Option<QuotaWindow> {
    let kind = text(entry.get("kind"))?;
    let measure = Measure::of(Some(entry), "percent", zone)?;
    let label = match kind.as_str() {
        "session" => "5h".to_owned(),
        "weekly_all" => "Weekly".to_owned(),
        "weekly_opus" => "Weekly · Opus".to_owned(),
        "weekly_sonnet" => "Weekly · Sonnet".to_owned(),
        other => sentence_of(other),
    };
    let group = text(entry.get("group")).map(|group| match group.as_str() {
        "session" => "5h".to_owned(),
        _ => group,
    });
    Some(QuotaWindow {
        group,
        scope: match text(entry.get("scope")) {
            None => QuotaWindowScope::Global,
            Some(_) => QuotaWindowScope::Model,
        },
        ..measure.window(&kind, &label, "")
    })
}

fn model_window(entry: &Value, zone: &TimeZone) -> Option<QuotaWindow> {
    let model = text(entry.get("display_name"))?;
    let measure = Measure::of(Some(entry), "utilization", zone)?;
    Some(QuotaWindow {
        scope: QuotaWindowScope::Model,
        ..measure.window(&format!("model:{model}"), &format!("{model} · Weekly"), "weekly")
    })
}

/// `monthly_extra` as `Monthly extra`.
fn sentence_of(kind: &str) -> String {
    let mut characters = kind.chars().map(|character| match character {
        '_' => ' ',
        other => other,
    });
    characters
        .next()
        .into_iter()
        .flat_map(char::to_uppercase)
        .chain(characters)
        .collect()
}

/// What an entry measures. One that gives neither the use nor the next start measures nothing.
struct Measure {
    resets_at: Option<String>,
    used_percent: Option<f64>,
}

impl Measure {
    fn of(entry: Option<&Value>, percent_member: &str, zone: &TimeZone) -> Option<Self> {
        let entry = entry?.as_object()?;
        let measure = Self {
            resets_at: instant(entry.get("resets_at"), zone),
            used_percent: percent(entry.get(percent_member)),
        };
        (measure.resets_at.is_some() || measure.used_percent.is_some()).then_some(measure)
    }

    fn window(self, id: &str, label: &str, group: &str) -> QuotaWindow {
        QuotaWindow {
            blocked: self.used_percent == Some(100.0),
            group: Some(group.to_owned()),
            id: id.to_owned(),
            label: label.to_owned(),
            limit_seconds: None,
            remaining_percent: remaining_percent(self.used_percent),
            resets_at: self.resets_at,
            scope: QuotaWindowScope::Global,
            used_percent: self.used_percent,
        }
    }
}
