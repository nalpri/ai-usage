//! How close an allowance is to its end, as every client judges it.

use crate::style::Style;

const WARNING_PERCENT: f64 = 80.0;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Severity {
    /// The provider refuses requests.
    Blocked,
    Warning,
    Ok,
    Unknown,
}

impl Severity {
    pub(crate) fn of(is_blocked: bool, used_percent: Option<f64>) -> Self {
        match used_percent {
            _ if is_blocked => Self::Blocked,
            None => Self::Unknown,
            Some(used) if used >= WARNING_PERCENT => Self::Warning,
            Some(_) => Self::Ok,
        }
    }

    pub(crate) fn style(self) -> Style {
        match self {
            Self::Blocked => Style::BoldRed,
            Self::Warning => Style::Yellow,
            Self::Ok => Style::Green,
            Self::Unknown => Style::Grey,
        }
    }
}

/// A share from 0 to 100, without decimals. A half is rounded up.
pub(crate) fn percent(used: f64) -> String {
    // The sum turns -0 into 0, which JavaScript writes without a sign.
    format!("{:.0}%", used.round() + 0.0)
}
