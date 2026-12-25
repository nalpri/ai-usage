//! What a quota source read at one instant, as the store accepts it.
//!
//! An observation enters the store and leaves it through [`parse`], so nothing that an older or newer version wrote passes
//! for a reading it is not. The digest of [`fingerprint`] tells a reading that confirms the previous one from a reading
//! that changes it. Its text may never change.

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::{canonical, sha256_hex, stringify};
use ai_usage_domain::quota::observation::{
    MAX_RESET_CREDIT_DETAILS, QuotaConfidence, QuotaObservation, QuotaSource, QuotaSourceMode, QuotaState, ResetCredit,
    ResetCreditStatus, ResetCredits,
};
use ai_usage_domain::quota::window::{QuotaWindow, QuotaWindowScope};
use serde_json::{Map, Value, json};

use crate::StoreFailure;
use crate::text_order::TextOrder;

const RESET_CREDITS: &str = "resetCreditSummary";
const MAX_CREDIT_INSTANT_LENGTH: usize = "2026-07-15T10:00:00.000Z".len();
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// Reads an observation, or refuses it whole: a member that is unknown, missing or out of its range makes the rest
/// doubtful too. A list of windows that is absent, or is no list, reads as no window.
pub fn parse(value: &Value) -> Option<QuotaObservation> {
    let members = Members::of(
        value,
        &[
            "accountScope",
            "machineId",
            "machineLabel",
            "observedAt",
            "plan",
            "providerGeneratedAt",
            "providerKey",
            "providerLabel",
            RESET_CREDITS,
            "source",
            "state",
            "windows",
        ],
    )?;
    let source = Members::of(members.get("source")?, &["confidence", "key", "mode"])?;
    Some(QuotaObservation {
        account_scope: members.text_or_null("accountScope")?,
        machine_id: members.name("machineId")?,
        machine_label: members.text_or_null("machineLabel")?,
        observed_at: members.instant_or_null("observedAt")??,
        plan: members.text_or_null("plan")?,
        provider_generated_at: members.instant_or_null("providerGeneratedAt")?,
        provider_key: members.name("providerKey")?,
        provider_label: members.name("providerLabel")?,
        reset_credits: match members.get(RESET_CREDITS) {
            Some(summary) => Some(reset_credits_of(summary)?),
            None => None,
        },
        source: QuotaSource {
            confidence: QuotaConfidence::parse(source.get("confidence")?.as_str()?)?,
            key: source.name("key")?,
            mode: QuotaSourceMode::parse(source.get("mode")?.as_str()?)?,
        },
        state: QuotaState::parse(members.get("state")?.as_str()?)?,
        windows: match members.get("windows").and_then(Value::as_array) {
            Some(windows) => windows_of(windows)?,
            None => Vec::new(),
        },
    })
}

/// The digest of what was read, without who read it and when. `None` when it is no observation.
pub fn fingerprint(observation: &ExactJson) -> Result<Option<String>, StoreFailure> {
    let Some(read) = parse(observation.value()) else {
        return Ok(None);
    };
    let written = fingerprint_input(&read)?;
    Ok(Some(sha256_hex(&observation.spelled(&written))))
}

/// The text of the reset credits that is stored, with its members in the order they were read in. `None` when the source
/// says nothing of them. The observation is one that [`parse`] accepts.
pub fn reset_credits_text(observation: &ExactJson) -> Option<String> {
    let credits = stringify(observation.value().get(RESET_CREDITS)?);
    Some(observation.spelled(&credits).into_owned())
}

fn fingerprint_input(observation: &QuotaObservation) -> Result<String, StoreFailure> {
    let order = TextOrder::new()?;
    let mut windows: Vec<&QuotaWindow> = observation.windows.iter().collect();
    windows.sort_by(|left, right| order.compare(&left.id, &right.id));
    let windows: Vec<Value> = windows
        .into_iter()
        .map(|window| {
            json!({
                "blocked": window.blocked,
                "group": window.group,
                "id": window.id,
                "label": window.label,
                "limitSeconds": window.limit_seconds,
                "remainingPercent": window.remaining_percent,
                "resetsAt": window.resets_at,
                "scope": window.scope.as_str(),
                "usedPercent": window.used_percent,
            })
        })
        .collect();
    let mut content = json!({
        "plan": observation.plan,
        "providerKey": observation.provider_key,
        "source": {
            "confidence": observation.source.confidence.as_str(),
            "key": observation.source.key,
            "mode": observation.source.mode.as_str(),
        },
        "state": observation.state.as_str(),
        "windows": windows,
    });
    if let (Some(summary), Some(members)) = (&observation.reset_credits, content.as_object_mut()) {
        let credits = summary.credits.as_ref().map(|credits| {
            credits
                .iter()
                .map(|credit| {
                    json!({
                        "expiresAt": credit.expires_at,
                        "grantedAt": credit.granted_at,
                        "status": credit.status.as_str(),
                    })
                })
                .collect::<Vec<Value>>()
        });
        members.insert(
            RESET_CREDITS.to_owned(),
            json!({ "availableCount": summary.available_count, "credits": credits }),
        );
    }
    Ok(canonical(&content))
}

/// Milliseconds since 1970 of an instant as JavaScript writes it: `2026-07-15T10:00:00.000Z`, or with six digits and a sign
/// for a year before 0 or after 9999. `None` for any other spelling.
pub fn instant_ms(text: &str) -> Option<i64> {
    Instant::parse(text).map(Instant::ms)
}

/// The members of an object that has no other than the known ones.
struct Members<'a>(&'a Map<String, Value>);

impl<'a> Members<'a> {
    fn of(value: &'a Value, known: &[&str]) -> Option<Self> {
        let members = value.as_object()?;
        members
            .keys()
            .all(|key| known.contains(&key.as_str()))
            .then_some(Self(members))
    }

    fn get(&self, key: &str) -> Option<&'a Value> {
        self.0.get(key)
    }

    /// A text that is not blank, as it was written.
    fn name(&self, key: &str) -> Option<String> {
        let text = self.get(key)?.as_str()?;
        (!text.chars().all(is_javascript_space)).then(|| text.to_owned())
    }

    /// `Some(None)` for a null.
    #[expect(
        clippy::option_option,
        reason = "a member that is missing is refused, and a null is not"
    )]
    fn text_or_null(&self, key: &str) -> Option<Option<String>> {
        let value = self.get(key)?;
        if value.is_null() {
            return Some(None);
        }
        value.as_str().map(|text| Some(text.to_owned()))
    }

    #[expect(
        clippy::option_option,
        reason = "a member that is missing is refused, and a null is not"
    )]
    fn instant_or_null(&self, key: &str) -> Option<Option<String>> {
        let text = self.text_or_null(key)?;
        text.as_deref()
            .is_none_or(|text| instant_ms(text).is_some())
            .then_some(text)
    }

    #[expect(
        clippy::option_option,
        reason = "a member that is missing is refused, and a null is not"
    )]
    fn number_or_null(&self, key: &str, is_valid: impl Fn(f64) -> bool) -> Option<Option<f64>> {
        let value = self.get(key)?;
        if value.is_null() {
            return Some(None);
        }
        value.as_f64().filter(|number| is_valid(*number)).map(Some)
    }
}

fn windows_of(values: &[Value]) -> Option<Vec<QuotaWindow>> {
    let windows: Vec<QuotaWindow> = values.iter().map(window_of).collect::<Option<_>>()?;
    let ids: HashSet<&str> = windows.iter().map(|window| window.id.as_str()).collect();
    (ids.len() == windows.len()).then_some(windows)
}

fn window_of(value: &Value) -> Option<QuotaWindow> {
    let members = Members::of(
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
    )?;
    let is_percentage = |number: f64| (0.0..=100.0).contains(&number);
    let resets_at = members.text_or_null("resetsAt")?;
    if resets_at.as_deref().is_some_and(|text| !is_rfc3339(text)) {
        return None;
    }
    Some(QuotaWindow {
        blocked: members.get("blocked")?.as_bool()?,
        group: if members.get("group")?.is_null() {
            None
        } else {
            Some(members.name("group")?)
        },
        id: members.name("id")?,
        label: members.name("label")?,
        limit_seconds: members.number_or_null("limitSeconds", |number| number > 0.0)?,
        remaining_percent: members.number_or_null("remainingPercent", is_percentage)?,
        resets_at,
        scope: QuotaWindowScope::parse(members.get("scope")?.as_str()?)?,
        used_percent: members.number_or_null("usedPercent", is_percentage)?,
    })
}

fn reset_credits_of(value: &Value) -> Option<ResetCredits> {
    let members = Members::of(value, &["availableCount", "credits"])?;
    let count = members.get("availableCount")?.as_f64()?;
    if !(0.0..=MAX_SAFE_INTEGER).contains(&count) || count.fract() != 0.0 {
        return None;
    }
    let credits = members.get("credits")?;
    let credits = if credits.is_null() {
        None
    } else {
        let credits = credits
            .as_array()
            .filter(|credits| credits.len() <= MAX_RESET_CREDIT_DETAILS)?;
        Some(credits.iter().map(reset_credit_of).collect::<Option<_>>()?)
    };
    Some(ResetCredits {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a whole number from 0 to 2^53 - 1"
        )]
        available_count: count as u64,
        credits,
    })
}

fn reset_credit_of(value: &Value) -> Option<ResetCredit> {
    let members = Members::of(value, &["expiresAt", "grantedAt", "status"])?;
    // Unlike the instants of the observation, these cannot be from before the year 0.
    let instant = |key: &str| {
        members.instant_or_null(key).filter(|instant| {
            instant
                .as_ref()
                .is_none_or(|text| text.len() <= MAX_CREDIT_INSTANT_LENGTH)
        })
    };
    Some(ResetCredit {
        expires_at: instant("expiresAt")?,
        granted_at: instant("grantedAt")?,
        status: ResetCreditStatus::parse(members.get("status")?.as_str()?)?,
    })
}

/// What `String.trim` removes: the spaces of Unicode, less the "next line" control and with the byte order mark.
pub fn is_javascript_space(character: char) -> bool {
    character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}')
}

/// `YYYY-MM-DDTHH:MM:SS`, any fraction, then `Z` or an offset, for a day and a time that exist.
pub fn is_rfc3339(text: &str) -> bool {
    let (Some(seconds), Some(rest)) = (text.get(..19), text.get(19..)) else {
        return false;
    };
    let zone = match rest.strip_prefix('.') {
        Some(fraction) => {
            let zone = fraction.trim_start_matches(|character: char| character.is_ascii_digit());
            if zone.len() == fraction.len() {
                return false;
            }
            zone
        }
        None => rest,
    };
    let is_zone = zone == "Z"
        || zone.strip_prefix(['+', '-']).is_some_and(|offset| {
            offset
                .split_once(':')
                .is_some_and(|(hours, minutes)| is_two_digits(hours, 23) && is_two_digits(minutes, 59))
        });
    is_zone && instant_ms(&format!("{seconds}.000Z")).is_some()
}

fn is_two_digits(text: &str, maximum: u8) -> bool {
    text.len() == 2
        && text.bytes().all(|byte| byte.is_ascii_digit())
        && text.parse::<u8>().is_ok_and(|number| number <= maximum)
}
