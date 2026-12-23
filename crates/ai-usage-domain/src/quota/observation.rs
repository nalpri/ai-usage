//! What a quota source read at one instant.

use serde::Serialize;

use super::vocabulary;
use super::window::QuotaWindow;

/// One reading of one account. The store keeps it, and merges it with the previous one when both say the same.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaObservation {
    /// A digest that stands for the account that was read. `None` when the source does not say which one it was.
    pub account_scope: Option<String>,
    pub machine_id: String,
    pub machine_label: Option<String>,
    /// An instant written as `Date.toISOString` does.
    pub observed_at: String,
    pub plan: Option<String>,
    /// When the provider says it computed the figures, written as `observed_at`. No source here says it.
    pub provider_generated_at: Option<String>,
    /// `codex`, `claude` or `opencode`.
    pub provider_key: String,
    pub provider_label: String,
    /// `None` when the source says nothing of reset credits, which is not the same as none left.
    #[serde(rename = "resetCreditSummary", skip_serializing_if = "Option::is_none")]
    pub reset_credits: Option<ResetCredits>,
    pub source: QuotaSource,
    pub state: QuotaState,
    pub windows: Vec<QuotaWindow>,
}

/// Where an observation comes from.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct QuotaSource {
    pub confidence: QuotaConfidence,
    pub key: String,
    pub mode: QuotaSourceMode,
}

/// The saved resets of an account. The count is what the provider vouches for, with or without the list.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetCredits {
    pub available_count: u64,
    /// `None` when the source gives the count alone, or more details than an observation keeps.
    pub credits: Option<Vec<ResetCredit>>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetCredit {
    /// An instant written as `Date.toISOString` does.
    pub expires_at: Option<String>,
    /// An instant written as `Date.toISOString` does.
    pub granted_at: Option<String>,
    pub status: ResetCreditStatus,
}

/// More details of reset credits than this, and an observation keeps their count alone.
pub const MAX_RESET_CREDIT_DETAILS: usize = 64;

vocabulary!(
    /// How far a source is to be believed when two of them speak of one account, best first.
    QuotaConfidence { Authoritative = "authoritative", Derived = "derived", Historical = "historical" }
);
vocabulary!(
    /// How a source came by the reading.
    QuotaSourceMode { Poll = "poll", Push = "push", Backfill = "backfill" }
);
vocabulary!(
    /// What the reading is worth.
    QuotaState {
        Ok = "ok",
        Partial = "partial",
        AuthRequired = "auth-required",
        Unsupported = "unsupported",
        Stale = "stale",
        Error = "error",
    }
);
vocabulary!(ResetCreditStatus {
    Available = "available",
    Redeeming = "redeeming",
    Redeemed = "redeemed",
    Unknown = "unknown",
});
