//! Whether a reading of the limits can be believed at all, before anything is concluded from it.
//!
//! This is `parseProviderStatusDataset` for one reading. What the types hold already is not looked at again: the words of
//! the closed lists, and that a count is no negative one.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::quota::status::ProviderStatus;
use ai_usage_domain::quota::window::QuotaWindow;
use ai_usage_domain::text::is_blank;
use ai_usage_store::quota_observation::is_rfc3339;

/// `now` dates the answer, and is held to the same years as the dates of the reading.
pub(super) fn is_sound(quota: &ProviderStatus, now: Instant) -> bool {
    let credits = quota.reset_credits.iter().flatten();
    let mut dates = credits.flat_map(|credit| [&credit.expires_at, &credit.granted_at]);
    is_rfc3339(&now.to_string())
        && is_name(&quota.key)
        && is_name(&quota.label)
        && is_name(&quota.machine_id)
        && quota.machine_label.as_deref().is_none_or(is_name)
        && is_rfc3339(&quota.generated_at)
        && dates.all(|date| date.as_deref().is_none_or(is_rfc3339))
        && quota.windows.iter().all(is_sound_window)
}

fn is_sound_window(window: &QuotaWindow) -> bool {
    let is_percentage = |percent: f64| (0.0..=100.0).contains(&percent);
    is_name(&window.id)
        && is_name(&window.label)
        && window.group.as_deref().is_none_or(is_name)
        && window.used_percent.is_none_or(is_percentage)
        && window.remaining_percent.is_none_or(is_percentage)
        && window.resets_at.as_deref().is_none_or(is_rfc3339)
        && window
            .limit_seconds
            .is_none_or(|seconds| seconds.is_finite() && seconds > 0.0)
}

fn is_name(text: &str) -> bool {
    !text.chars().all(is_blank)
}
