//! What a report does not know: the work that has no price, and the Sessions whose tokens nobody counted. The Rust
//! counterpart of `groupApiPriceMeasurements` and `unmeasuredSessionCounter` of `packages/report-core`.

use std::collections::HashMap;

use ai_usage_domain::campaigns::{CampaignFact, OrphanReview, group};
use ai_usage_domain::provenance::{ApiPrice, ApiPriceState, InvalidPrice};
use ai_usage_domain::usage_row::UsageRow;

use crate::overview::coverage::{SessionFacts, UnmeasuredCounter};

/// The gaps of the whole report, and of each provider and harness.
#[derive(Debug)]
pub struct Gaps {
    pub total: Gap,
    pub providers: HashMap<String, Gap>,
    pub harnesses: HashMap<String, Gap>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Gap {
    /// Some tokens are of a model without a price, so the cost is only a part.
    pub is_price_partial: bool,
    /// The Sessions without token counters.
    pub unmeasured_sessions: u64,
}

/// Give it one Session after the other, in the order of the report.
pub(super) struct Tally {
    /// The campaign of each Session, and whether it is its root.
    campaigns: Vec<(usize, bool)>,
    total: Draft,
    providers: HashMap<String, Draft>,
    harnesses: HashMap<String, Draft>,
}

struct Draft {
    price: ApiPrice,
    sessions: UnmeasuredCounter,
}

impl Tally {
    pub(super) fn of(facts: impl ExactSizeIterator<Item = CampaignFact>) -> Result<Self, OrphanReview> {
        let mut campaigns = vec![(0, false); facts.len()];
        for (position, campaign) in group(facts)?.iter().enumerate() {
            for member in &campaign.members {
                if let Some(place) = campaigns.get_mut(*member) {
                    *place = (position, campaign.root == *member);
                }
            }
        }
        Ok(Self {
            campaigns,
            total: Draft::default(),
            providers: HashMap::new(),
            harnesses: HashMap::new(),
        })
    }

    /// Adds the Session at this position of the report.
    pub(super) fn add(&mut self, position: usize, row: &UsageRow) -> Result<(), InvalidPrice> {
        let price = row.api_price()?;
        let (campaign, is_root) = self.campaigns.get(position).copied().unwrap_or_default();
        let is_usage_unavailable = row.usage_unavailable == Some(true);
        let facts = SessionFacts {
            campaign,
            is_root,
            is_usage_unavailable,
            // What Codex leaves out of the counters of a fork is in the ones of the Session that it was forked from.
            is_owned_by_root: row.source.harness_key == "codex"
                && is_usage_unavailable
                && row.cost_known
                && row.source.parent().is_some()
                && row.model_segments.is_none(),
        };
        self.total.add(price, facts)?;
        let provider = self.providers.entry(row.provider.clone()).or_default();
        provider.add(price, facts)?;
        let harness = self.harnesses.entry(row.harness.clone()).or_default();
        harness.add(price, facts)
    }

    pub(super) fn finish(self) -> Gaps {
        let finished = |drafts: HashMap<String, Draft>| {
            let gaps = drafts.into_iter().map(|(key, draft)| (key, draft.finish()));
            gaps.collect()
        };
        Gaps {
            total: self.total.finish(),
            providers: finished(self.providers),
            harnesses: finished(self.harnesses),
        }
    }
}

impl Default for Draft {
    fn default() -> Self {
        Self {
            price: ApiPrice {
                known_cost: 0.0,
                state: ApiPriceState::Zero,
                unpriced_fresh_tokens: 0,
            },
            sessions: UnmeasuredCounter::default(),
        }
    }
}

impl Draft {
    fn add(&mut self, price: ApiPrice, facts: SessionFacts) -> Result<(), InvalidPrice> {
        self.price = ApiPrice::combine([self.price, price])?;
        self.sessions.add(facts);
        Ok(())
    }

    fn finish(self) -> Gap {
        Gap {
            is_price_partial: self.price.state == ApiPriceState::PartiallyMeasured,
            unmeasured_sessions: self.sessions.count(),
        }
    }
}
