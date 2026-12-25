//! One allowance of a provider: how much of it is used, over how long, and when it starts again.

use serde::Serialize;

use super::{serialize_number, vocabulary};

/// What a provider says of one allowance. `None` is a fact it did not give, never a zero.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    /// The provider refuses requests until the window starts again.
    pub blocked: bool,
    /// `5h`, `weekly` or `monthly` when the window is one of those, else what the provider calls its family.
    pub group: Option<String>,
    /// Unique among the windows of one observation, and stable from one reading to the next.
    pub id: String,
    pub label: String,
    #[serde(serialize_with = "serialize_number")]
    pub limit_seconds: Option<f64>,
    /// From 0 to 100.
    #[serde(serialize_with = "serialize_number")]
    pub remaining_percent: Option<f64>,
    /// An RFC 3339 instant. The sources here write it as `Date.toISOString` does.
    pub resets_at: Option<String>,
    pub scope: QuotaWindowScope,
    /// From 0 to 100.
    #[serde(serialize_with = "serialize_number")]
    pub used_percent: Option<f64>,
}

vocabulary!(
    /// What a window limits.
    QuotaWindowScope { Global = "global", Model = "model", Provider = "provider", Unknown = "unknown" }
);

/// How long a window lasts: a positive number of seconds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct WindowDuration(f64);

impl WindowDuration {
    /// Minutes whose count of seconds is finite: `1e308` minutes is a number and no duration.
    pub(super) fn of_minutes(minutes: Option<f64>) -> Option<Self> {
        Self::of_seconds(minutes.map(|minutes| minutes * 60.0))
    }

    pub(super) fn of_seconds(seconds: Option<f64>) -> Option<Self> {
        seconds
            .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
            .map(Self)
    }

    pub(super) const fn seconds(self) -> f64 {
        self.0
    }

    pub(super) fn group(self) -> Option<&'static str> {
        const DAY: f64 = 86_400.0;
        if self.0 == 18_000.0 {
            Some("5h")
        } else if self.0 == 7.0 * DAY {
            Some("weekly")
        } else if (28.0 * DAY..=31.0 * DAY).contains(&self.0) {
            Some("monthly")
        } else {
            None
        }
    }

    /// `None` for a duration that has no short name.
    pub(super) fn label(self) -> Option<String> {
        let hours = self.0 / 3600.0;
        let days = self.0 / 86_400.0;
        match self.group() {
            Some("5h") => Some("5h".to_owned()),
            Some("weekly") => Some("Weekly".to_owned()),
            Some(_) => Some("Monthly".to_owned()),
            None if hours.fract() == 0.0 && hours < 24.0 => Some(format!("{}h", ryu_js::Buffer::new().format(hours))),
            None if days.fract() == 0.0 => Some(format!("{}d", ryu_js::Buffer::new().format(days))),
            None => None,
        }
    }
}
