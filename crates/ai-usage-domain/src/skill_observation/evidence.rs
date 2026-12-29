//! What a missing observation can tell us. A missing exposure says nothing about whether a Skill was invoked.

use serde::Serialize;

use super::Tier;
use crate::text::utf16_order;

/// The harnesses that can report use. An empty pass from each one is evidence too.
pub const PRODUCERS: [&str; 3] = ["claude", "codex", "opencode"];

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct Refusals {
    pub exposure: usize,
    pub invocation: usize,
    pub unknown: usize,
}

impl Refusals {
    pub fn refuse(&mut self, tier: Option<Tier>) {
        match tier {
            Some(tier) if tier.is_invocation() => self.invocation += 1,
            Some(_) => self.exposure += 1,
            None => self.unknown += 1,
        }
    }

    pub fn count(self) -> usize {
        self.exposure + self.invocation + self.unknown
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub collection_exposure_incomplete: bool,
    pub collection_exposure_incomplete_harness_keys: Vec<String>,
    pub collection_invocation_incomplete: bool,
    pub collection_invocation_incomplete_harness_keys: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Incompleteness {
    pub exposure: Vec<String>,
    pub exposure_unattributed: bool,
    pub invocation: Vec<String>,
    pub invocation_unattributed: bool,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub harness_incompleteness: Incompleteness,
    pub invocation_lower_bound: bool,
    pub lower_bound: bool,
    pub producer_completeness_missing: bool,
    pub skipped: usize,
}

fn unique(keys: &mut Vec<String>) {
    keys.sort_unstable_by(|a, b| utf16_order(a, b));
    keys.dedup();
}

impl Evidence {
    /// A page ends in date order. No harness can say that all its rows came before that end.
    pub fn resolve(
        collection: Collection,
        missing: bool,
        truncated: bool,
        invocation_truncated: bool,
        refusals: &[Refusals],
    ) -> Self {
        let mut exposure = collection.collection_exposure_incomplete_harness_keys;
        let mut invocation = collection.collection_invocation_incomplete_harness_keys;
        unique(&mut exposure);
        unique(&mut invocation);
        let exposure_unattributed = truncated
            || refusals.iter().any(|r| r.exposure > 0)
            || (exposure.is_empty() && collection.collection_exposure_incomplete);
        let invocation_unattributed = invocation_truncated
            || refusals.iter().any(|r| r.invocation > 0 || r.unknown > 0)
            || (invocation.is_empty() && (collection.collection_invocation_incomplete || missing));
        let invocation_lower_bound = invocation_unattributed || !invocation.is_empty();
        Self {
            lower_bound: invocation_lower_bound || exposure_unattributed || !exposure.is_empty(),
            invocation_lower_bound,
            harness_incompleteness: Incompleteness {
                exposure,
                exposure_unattributed,
                invocation,
                invocation_unattributed,
            },
            producer_completeness_missing: missing,
            skipped: refusals.iter().map(|r| r.count()).sum(),
        }
    }

    /// A dropped row may have counts from several harnesses. All of them share the loss.
    pub fn lose_counts<'a>(&mut self, keys: impl IntoIterator<Item = &'a str>, invocation: bool) {
        let lost = &mut self.harness_incompleteness;
        let mut named = false;
        for key in keys {
            named = true;
            lost.exposure.push(key.to_owned());
            if invocation {
                lost.invocation.push(key.to_owned());
            }
        }
        unique(&mut lost.exposure);
        unique(&mut lost.invocation);
        lost.exposure_unattributed |= !named;
        lost.invocation_unattributed |= !named && invocation;
        self.lower_bound = true;
        self.invocation_lower_bound |= invocation;
    }

    /// A partial list can no longer vouch for the harnesses it omits.
    pub fn limit_keys(&mut self, maximum: usize) {
        let lost = &mut self.harness_incompleteness;
        lost.exposure_unattributed |= lost.exposure.len() > maximum;
        lost.invocation_unattributed |= lost.invocation.len() > maximum;
        lost.exposure.truncate(maximum);
        lost.invocation.truncate(maximum);
    }

    /// A single invocation proves use. Absence needs every harness.
    pub fn provisional(&self, invoked: bool) -> bool {
        !invoked && self.invocation_lower_bound
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verdict {
    Invoked,
    InvokedUnmanaged,
    OfferedOnly,
    NeverObserved,
}

impl Verdict {
    pub fn of(managed: bool, tiers: impl IntoIterator<Item = Tier>) -> Self {
        let mut verdict = Self::NeverObserved;
        for tier in tiers {
            if tier.is_invocation() {
                return if managed { Self::Invoked } else { Self::InvokedUnmanaged };
            }
            verdict = Self::OfferedOnly;
        }
        verdict
    }

    pub fn invoked(self) -> bool {
        matches!(self, Self::Invoked | Self::InvokedUnmanaged)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Tier::{Declared, Exposed, Inferred};

    /// What the page makes of the losses: whether there may be more than it counted.
    fn is_lower_bound(evidence: &Evidence, harness: &str, tier: Tier) -> bool {
        let lost = &evidence.harness_incompleteness;
        let is_named = |keys: &[String]| keys.iter().any(|key| key == harness);
        lost.invocation_unattributed
            || is_named(&lost.invocation)
            || (!tier.is_invocation() && (lost.exposure_unattributed || is_named(&lost.exposure)))
    }

    #[test]
    fn only_a_claim_of_absence_needs_a_complete_pass() {
        let evidence = Evidence::resolve(Collection::default(), true, false, false, &[]);
        assert!(evidence.provisional(false));
        assert!(!evidence.provisional(true));
        assert!(is_lower_bound(&evidence, "future", Declared));
    }

    #[test]
    fn an_unknown_tier_can_hide_use() {
        let mut stored = Refusals::default();
        stored.refuse(None);
        let mut presentation = Refusals::default();
        presentation.refuse(Some(Exposed));
        let evidence = Evidence::resolve(Collection::default(), false, false, false, &[stored, presentation]);
        assert_eq!(evidence.skipped, 2);
        assert!(evidence.invocation_lower_bound);
        assert!(is_lower_bound(&evidence, "codex", Inferred));
    }

    #[test]
    fn a_short_catalogue_says_nothing_about_invocations() {
        for (cut, refused) in [(true, 0), (false, 1)] {
            let losses = Refusals {
                exposure: refused,
                ..Refusals::default()
            };
            let evidence = Evidence::resolve(Collection::default(), false, cut, false, &[losses]);
            assert!(evidence.lower_bound);
            assert!(is_lower_bound(&evidence, "claude", Exposed));
            assert!(!is_lower_bound(&evidence, "claude", Declared));
            assert!(!evidence.provisional(false));
        }
    }

    #[test]
    fn a_collection_loss_and_a_later_cut_each_keep_their_own_harnesses() {
        let collection = Collection {
            collection_invocation_incomplete: true,
            collection_invocation_incomplete_harness_keys: vec!["codex".into()],
            ..Collection::default()
        };
        let mut evidence = Evidence::resolve(collection, false, false, false, &[]);
        evidence.lose_counts(["opencode", "opencode"], false);
        assert!(is_lower_bound(&evidence, "codex", Inferred));
        assert!(is_lower_bound(&evidence, "codex", Exposed));
        assert!(is_lower_bound(&evidence, "opencode", Exposed));
        assert!(!is_lower_bound(&evidence, "opencode", Inferred));
        assert!(!is_lower_bound(&evidence, "claude", Declared));
        assert_eq!(evidence.harness_incompleteness.exposure, ["opencode"]);
    }

    #[test]
    fn a_partial_list_can_no_longer_name_every_affected_harness() {
        let mut evidence = Evidence::default();
        evidence.lose_counts(["\u{e000}", "🖥"], true);
        evidence.limit_keys(1);
        assert_eq!(evidence.harness_incompleteness.invocation, ["🖥"]);
        assert!(evidence.harness_incompleteness.exposure_unattributed);
        assert!(is_lower_bound(&evidence, "other", Declared));
    }

    #[test]
    fn an_offer_is_never_an_invocation() {
        assert_eq!(Verdict::of(true, []), Verdict::NeverObserved);
        assert_eq!(Verdict::of(false, [Exposed]), Verdict::OfferedOnly);
        assert_eq!(Verdict::of(false, [Exposed, Inferred]), Verdict::InvokedUnmanaged);
        assert_eq!(Verdict::of(true, [Declared, Exposed]), Verdict::Invoked);
    }
}
