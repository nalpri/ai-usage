//! What a source knows of a reading, and the provider does not say in it.

use jiff::Timestamp;
use jiff::tz::TimeZone;

use super::instant::instant_text;
use super::observation::{QuotaConfidence, QuotaObservation, QuotaSource, QuotaSourceMode, QuotaState};
use super::payload::is_blank;

/// Who read, when, and for which account.
#[derive(Clone, Debug)]
pub struct Reading {
    /// A digest that stands for the account. `None` when the client does not say which one it is.
    pub account_scope: Option<String>,
    pub machine_id: String,
    pub machine_label: Option<String>,
    pub observed_at: Timestamp,
    /// Where the clients run: an instant that they write without an offset is a time of this zone.
    pub time_zone: TimeZone,
}

/// A provider whose client is asked, as the store and the operator know it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Provider {
    pub key: &'static str,
    pub label: &'static str,
    /// The source of what its client answers, which is not the only one: a provider can have a history besides.
    pub source_key: &'static str,
}

impl Reading {
    /// When it was made, to the second: the TypeScript application loses the fraction of the date on its way to the store.
    pub(super) fn observed_ms(&self) -> i64 {
        self.observed_at.as_millisecond().div_euclid(1000) * 1000
    }
}

impl Provider {
    /// An observation without a measure yet: a live reading of the provider's own client. `None` for a machine without a
    /// name, whose readings nobody could tell from those of another one.
    pub(super) fn observation(&self, reading: Reading) -> Option<QuotaObservation> {
        if is_blank(&reading.machine_id) {
            return None;
        }
        let observed_at = instant_text(reading.observed_ms()).unwrap_or_default();
        Some(QuotaObservation {
            account_scope: reading.account_scope,
            machine_id: reading.machine_id,
            machine_label: reading.machine_label,
            observed_at,
            plan: None,
            provider_generated_at: None,
            provider_key: self.key.to_owned(),
            provider_label: self.label.to_owned(),
            reset_credits: None,
            source: QuotaSource {
                confidence: QuotaConfidence::Authoritative,
                key: self.source_key.to_owned(),
                mode: QuotaSourceMode::Poll,
            },
            state: QuotaState::Unsupported,
            windows: Vec::new(),
        })
    }
}
