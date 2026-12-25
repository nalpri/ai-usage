//! The answer of `account/rateLimits/read` of the Codex app server.

use indexmap::IndexMap;
use jiff::tz::TimeZone;
use serde_json::{Map, Value};

use super::observation::{
    MAX_RESET_CREDIT_DETAILS, QuotaObservation, QuotaState, ResetCredit, ResetCreditStatus, ResetCredits,
};
use super::payload::{
    identifier, instant_of_ms, instant_of_seconds, is_given, members, number, percent, remaining_percent, safe_integer,
    text,
};
use super::reading::{Provider, Reading};
use super::window::{QuotaWindow, QuotaWindowScope, WindowDuration};
use crate::json_input::{in_order, is_out_of_range};

pub const PROVIDER: Provider = Provider {
    key: "codex",
    label: "Codex",
    source_key: "codex-app-server",
};
const MODEL_WINDOW_PREFIX: &str = "model:codex:";
const AVAILABILITY_WINDOW_PREFIX: &str = "availability:codex:";
const AVAILABILITY: &str = "availability";

type Snapshot = Map<String, Value>;

/// Reads the limits of an account. `None` when the answer holds no limits at all, or the machine has no name.
///
/// The provider sends one general snapshot, and one for each limit it knows. A window of the same name in two of them is
/// the first one, unless a later one is blocked.
pub fn observe(reading: Reading, result: &Value) -> Option<QuotaObservation> {
    let root = members(result.get("rateLimits"))?;
    let mut windows = IndexMap::new();
    append_windows(&mut windows, root, &reading);
    if let Some(by_limit) = result.get("rateLimitsByLimitId").and_then(Value::as_object) {
        for snapshot in in_order(by_limit)
            .into_iter()
            .filter_map(|(_, snapshot)| snapshot.as_object())
        {
            append_windows(&mut windows, snapshot, &reading);
        }
    }
    let windows: Vec<QuotaWindow> = windows.into_values().collect();
    let is_whole = !windows.is_empty()
        && windows
            .iter()
            .all(|window| !window.blocked && !is_availability_window(&window.id));
    Some(QuotaObservation {
        plan: text(root.get("planType")),
        reset_credits: reset_credits_of(result.get("rateLimitResetCredits")),
        state: if is_whole { QuotaState::Ok } else { QuotaState::Partial },
        windows,
        ..PROVIDER.observation(reading)?
    })
}

/// The text that names the account of a subscription: the answer of `account/read` and the one of the limits together.
/// It is personal, so only a digest of it may leave the process. `None` when either answer does not say who it is about.
pub fn account_identity(account: &Value, result: &Value) -> Option<String> {
    if account.get("type")? != "chatgpt" {
        return None;
    }
    let account_id = identifier(text(result.get("accountId"))?)?;
    let email = identifier(text(account.get("email"))?.to_lowercase())?;
    Some(format!("ai-usage codex account v1\n{account_id}\n{email}"))
}

/// Whether a window only says that a limit refuses requests or cannot be judged, without a figure.
pub fn is_availability_window(id: &str) -> bool {
    id.starts_with(AVAILABILITY_WINDOW_PREFIX) || (window_model(id).is_some() && id.ends_with(":availability"))
}

/// The model a window limits, as the provider names it. `None` for a window that limits them all.
pub fn window_model(id: &str) -> Option<String> {
    let (model, _) = id.strip_prefix(MODEL_WINDOW_PREFIX)?.split_once(':')?;
    if model.is_empty() {
        None
    } else {
        decode_component(model)
    }
}

/// Which requests a snapshot limits.
enum Scope<'a> {
    Global,
    Model(&'a str),
    /// The provider names it in a way this build does not know. It is never taken for another one.
    Unknown,
}

impl<'a> Scope<'a> {
    fn of(snapshot: &'a Snapshot) -> Self {
        match snapshot.get("normalModelSlug") {
            Some(Value::String(model)) if text(snapshot.get("normalModelSlug")).as_ref() == Some(model) => {
                Self::Model(model)
            }
            Some(Value::Null) if snapshot.get("limitId").and_then(Value::as_str) == Some("codex") => Self::Global,
            _ => Self::Unknown,
        }
    }
}

fn append_windows(windows: &mut IndexMap<String, QuotaWindow>, snapshot: &Snapshot, reading: &Reading) {
    for (slot, fallback_label) in [("primary", "Primary"), ("secondary", "Secondary")] {
        if let Some(window) = window_of(snapshot, slot, fallback_label, &reading.time_zone)
            && (window.blocked || !windows.contains_key(&window.id))
        {
            windows.insert(window.id.clone(), window);
        }
    }
    // Snapshots of older clients say neither, and are not judged. A current one keeps its refusal, or the doubt about
    // it, even when it has no figure to show.
    if !(snapshot.contains_key("normalModelSlug") || snapshot.contains_key("spendControlReached")) {
        return;
    }
    let scope = Scope::of(snapshot);
    let Some(is_denied) = (match scope {
        Scope::Unknown => Some(false),
        Scope::Global | Scope::Model(_) => denial_of(snapshot, reading.observed_at.as_millisecond()),
    }) else {
        return;
    };
    let id = window_id(snapshot, AVAILABILITY);
    let was_blocked = windows.get(&id).is_some_and(|window| window.blocked);
    let subject = text(snapshot.get("limitName"))
        .or_else(|| text(snapshot.get("normalModelSlug")))
        .unwrap_or_else(|| "Codex".to_owned());
    let state = if is_denied {
        "unavailable"
    } else {
        "availability unknown"
    };
    let window = QuotaWindow {
        blocked: is_denied || was_blocked,
        group: None,
        id: id.clone(),
        label: format!("{subject} · {state}"),
        limit_seconds: None,
        remaining_percent: None,
        resets_at: None,
        scope: match scope {
            Scope::Global => QuotaWindowScope::Provider,
            Scope::Model(_) => QuotaWindowScope::Model,
            Scope::Unknown => QuotaWindowScope::Unknown,
        },
        used_percent: None,
    };
    windows.insert(id, window);
}

fn window_of(snapshot: &Snapshot, slot: &str, fallback_label: &str, zone: &TimeZone) -> Option<QuotaWindow> {
    let raw = snapshot.get(slot)?.as_object()?;
    let duration = WindowDuration::of_minutes(number(raw.get("windowDurationMins")));
    let used_percent = percent(raw.get("usedPercent"));
    if used_percent.is_none() && duration.is_none() && !is_given(raw.get("resetsAt")) {
        return None;
    }
    let label = duration
        .and_then(WindowDuration::label)
        .unwrap_or_else(|| fallback_label.to_owned());
    Some(QuotaWindow {
        blocked: is_refused(snapshot) || used_percent == Some(100.0),
        group: duration.and_then(WindowDuration::group).map(str::to_owned),
        id: window_id(snapshot, slot),
        label: match text(snapshot.get("limitName")) {
            Some(name) if name != "Codex" => format!("{name} · {label}"),
            _ => label,
        },
        limit_seconds: duration.map(WindowDuration::seconds),
        remaining_percent: remaining_percent(used_percent),
        resets_at: instant_of_seconds(raw.get("resetsAt"), zone),
        scope: match text(snapshot.get("normalModelSlug")) {
            None => QuotaWindowScope::Provider,
            Some(_) => QuotaWindowScope::Model,
        },
        used_percent,
    })
}

fn window_id(snapshot: &Snapshot, slot: &str) -> String {
    let limit = text(snapshot.get("limitId")).unwrap_or_else(|| "root".to_owned());
    match Scope::of(snapshot) {
        Scope::Model(model) => format!(
            "{MODEL_WINDOW_PREFIX}{}:{}:{slot}",
            encode_component(model),
            encode_component(&limit)
        ),
        Scope::Global | Scope::Unknown if slot == AVAILABILITY => {
            format!("{AVAILABILITY_WINDOW_PREFIX}{}", encode_component(&limit))
        }
        Scope::Global | Scope::Unknown => format!("{limit}:{slot}"),
    }
}

fn is_refused(snapshot: &Snapshot) -> bool {
    snapshot.get("spendControlReached") == Some(&Value::Bool(true)) || is_given(snapshot.get("rateLimitReachedType"))
}

/// `Some(true)` when the limit refuses requests, `Some(false)` when it cannot be said whether it does, `None` when it
/// has room left.
fn denial_of(snapshot: &Snapshot, now_ms: i64) -> Option<bool> {
    if is_refused(snapshot) {
        return Some(true);
    }
    let is_open = snapshot.get("spendControlReached") == Some(&Value::Bool(false))
        && snapshot.get("rateLimitReachedType") == Some(&Value::Null);
    if !is_open {
        return Some(false);
    }
    let windows = [snapshot.get("primary"), snapshot.get("secondary")];
    let is_used_up = windows.iter().any(|window| {
        let used = window.and_then(|window| window.get("usedPercent"));
        // A number out of range counts as a large one. Its sign is not known here.
        used.is_some_and(|used| is_out_of_range(used) || used.as_f64().is_some_and(|used| used >= 100.0))
    });
    if is_used_up {
        return Some(true);
    }
    let is_absent = |window: &Option<&Value>| *window == Some(&Value::Null);
    let has_room = !windows.iter().all(is_absent)
        && windows
            .iter()
            .all(|window| is_absent(window) || window.is_some_and(|window| window_has_room(window, now_ms)));
    let individual = snapshot.get("individualLimit");
    let is_within_individual = !is_given(individual)
        || individual.is_some_and(|limit| {
            let remaining = limit.get("remainingPercent").and_then(Value::as_f64);
            remaining.is_some_and(|remaining| remaining > 0.0 && remaining <= 100.0)
                && resets_later(limit.get("resetsAt"), now_ms)
        });
    if has_room && is_within_individual {
        None
    } else {
        Some(false)
    }
}

fn window_has_room(window: &Value, now_ms: i64) -> bool {
    let used = window.get("usedPercent").and_then(Value::as_f64);
    let minutes = window.get("windowDurationMins").and_then(Value::as_f64);
    used.is_some_and(|used| (0.0..100.0).contains(&used))
        && WindowDuration::of_minutes(minutes).is_some()
        && resets_later(window.get("resetsAt"), now_ms)
}

fn resets_later(resets_at: Option<&Value>, now_ms: i64) -> bool {
    let Some(seconds) = resets_at.and_then(Value::as_f64) else {
        return false;
    };
    #[expect(clippy::cast_precision_loss, reason = "the date of a reading is far below 2^53")]
    let is_later = seconds * 1000.0 > now_ms as f64;
    is_later && instant_of_ms(seconds * 1000.0).is_some()
}

/// The count holds even when the provider leaves out the list or sends more than an observation keeps. Then the count is
/// kept alone, because the first expiry of a part of them would be a guess.
fn reset_credits_of(value: Option<&Value>) -> Option<ResetCredits> {
    let summary = value?.as_object()?;
    let available_count = u64::try_from(safe_integer(summary.get("availableCount"))?).ok()?;
    let credits = summary
        .get("credits")
        .and_then(Value::as_array)
        .filter(|credits| credits.len() <= MAX_RESET_CREDIT_DETAILS)
        .map(|credits| credits.iter().filter_map(reset_credit_of).collect());
    Some(ResetCredits {
        available_count,
        credits,
    })
}

fn reset_credit_of(value: &Value) -> Option<ResetCredit> {
    Some(ResetCredit {
        expires_at: credit_instant(value.get("expiresAt")),
        granted_at: credit_instant(value.get("grantedAt")),
        status: ResetCreditStatus::parse(value.get("status")?.as_str()?)?,
    })
}

/// Only a year of four digits: the clients accept no other.
fn credit_instant(value: Option<&Value>) -> Option<String> {
    const LENGTH: usize = "2026-07-15T10:00:00.000Z".len();
    safe_integer(value)?;
    instant_of_ms(number(value)? * 1000.0).filter(|instant| instant.len() == LENGTH)
}

/// `encodeURIComponent`.
fn encode_component(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' => encoded.push(char::from(byte)),
            b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => encoded.push(char::from(byte)),
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// `decodeURIComponent`, or `None` where it throws.
fn decode_component(text: &str) -> Option<String> {
    let mut decoded = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let digits = [bytes.next()?, bytes.next()?];
            let is_hexadecimal = digits.iter().all(u8::is_ascii_hexdigit);
            let digits = std::str::from_utf8(&digits).ok().filter(|_| is_hexadecimal)?;
            decoded.push(u8::from_str_radix(digits, 16).ok()?);
        } else {
            decoded.push(byte);
        }
    }
    String::from_utf8(decoded).ok()
}
