//! A stored observation as the clients show it.

use std::collections::HashMap;

use jiff::tz::TimeZone;
use serde::Serialize;

use super::instant::{instant_ms, instant_ms_in, instant_text};
use super::observation::{QuotaConfidence, QuotaObservation, QuotaState, ResetCreditStatus};
use super::vocabulary;
use super::window::QuotaWindow;

/// The last known state of one account of a provider on one machine.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub generated_at: String,
    /// The provider's key, followed by `:` and the account when it is known.
    pub key: String,
    pub label: String,
    pub machine_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_label: Option<String>,
    pub plan: Option<String>,
    /// `None` when the source says nothing of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_credits_available: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_credits: Option<Vec<ProviderResetCredit>>,
    pub source: ProviderStatusSource,
    pub state: QuotaState,
    pub windows: Vec<QuotaWindow>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderResetCredit {
    pub expires_at: Option<String>,
    pub granted_at: Option<String>,
    pub status: ResetCreditStatus,
    /// Always null: the clients count the days themselves.
    pub days_left: Option<u64>,
    pub title: &'static str,
}

vocabulary!(
    /// What kind of source a status rests on.
    ProviderStatusSource {
        LocalHistory = "local-history",
        LiveApi = "live-api",
        Manual = "manual",
        Unsupported = "unsupported",
    }
);

impl ProviderStatus {
    /// Shows the latest observation of an account.
    ///
    /// The store merges identical consecutive readings and only moves the time of the last one, so the status is dated by
    /// `last_observed_at`: a provider that says the same every few minutes must not look as old as its first reading.
    /// A confirmation that names no offset is a time of `zone`, the one of the machine.
    pub fn of_latest(observation: QuotaObservation, last_observed_at: &str, zone: &TimeZone) -> Self {
        let credits = observation.reset_credits;
        let confirmed_later = instant_ms_in(last_observed_at, zone)
            .filter(|confirmed| Some(*confirmed) > instant_ms(&observation.observed_at));
        Self {
            generated_at: confirmed_later
                .and_then(instant_text)
                .unwrap_or(observation.observed_at),
            key: match observation.account_scope.as_deref() {
                None | Some("") => observation.provider_key,
                Some(account) => format!("{}:{account}", observation.provider_key),
            },
            label: observation.provider_label,
            machine_id: observation.machine_id,
            machine_label: observation.machine_label,
            plan: observation.plan,
            reset_credits_available: credits.as_ref().map(|credits| credits.available_count),
            reset_credits: credits.and_then(|credits| credits.credits).map(|credits| {
                credits
                    .into_iter()
                    .map(|credit| ProviderResetCredit {
                        expires_at: credit.expires_at,
                        granted_at: credit.granted_at,
                        status: credit.status,
                        days_left: None,
                        title: "Saved reset",
                    })
                    .collect()
            }),
            source: match observation.source.confidence {
                QuotaConfidence::Authoritative => ProviderStatusSource::LiveApi,
                QuotaConfidence::Derived | QuotaConfidence::Historical => ProviderStatusSource::LocalHistory,
            },
            state: observation.state,
            windows: observation.windows,
        }
    }
}

/// What decides whether a latest observation still counts.
#[derive(Clone, Copy, Debug)]
pub struct QuotaHead<'a> {
    pub account_scope: Option<&'a str>,
    /// The last time the same reading was made.
    pub last_observed_at: &'a str,
    pub machine_id: &'a str,
    pub provider_key: &'a str,
}

impl QuotaHead<'_> {
    /// The store keeps an observation without an account under the empty one.
    fn has_account(&self) -> bool {
        self.account_scope.is_some_and(|account| !account.is_empty())
    }
}

/// Leaves out the observation without an account of a provider and machine, once one with an account was confirmed at the
/// same time or later. The order of the others is kept.
///
/// A source that starts to name the account leaves its earlier observation behind, and the import of Codex rollouts goes
/// on writing observations without an account, because a rollout names none. So it is not deleted, and every reader of the
/// latest observations applies this rule. One that is newer than all the others stays: it may be fresher, or say that
/// somebody has to sign in again. A confirmation that is no instant replaces nothing and is not replaced, and one that
/// names no offset is a time of `zone`, the one of the machine.
pub fn without_superseded_heads<Head>(
    heads: Vec<Head>,
    zone: &TimeZone,
    facts: impl Fn(&Head) -> QuotaHead<'_>,
) -> Vec<Head> {
    let mut newest_with_account: HashMap<(String, String), i64> = HashMap::new();
    let owner = |head: &QuotaHead<'_>| (head.provider_key.to_owned(), head.machine_id.to_owned());
    for head in &heads {
        let head = facts(head);
        if let (true, Some(confirmed_at)) = (head.has_account(), instant_ms_in(head.last_observed_at, zone)) {
            let newest = newest_with_account.entry(owner(&head)).or_insert(confirmed_at);
            *newest = confirmed_at.max(*newest);
        }
    }
    let is_kept = |head: &Head| {
        let head = facts(head);
        if head.has_account() {
            return true;
        }
        match (
            newest_with_account.get(&owner(&head)),
            instant_ms_in(head.last_observed_at, zone),
        ) {
            (Some(newest), Some(confirmed_at)) => *newest < confirmed_at,
            _ => true,
        }
    };
    heads.into_iter().filter(is_kept).collect()
}
