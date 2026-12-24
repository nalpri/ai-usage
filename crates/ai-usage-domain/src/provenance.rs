//! How much of an amount is known. What is not known is said beside the amount, and never counted as zero.

use serde::Serialize;

use crate::usage_row::MAX_EXACT_INTEGER;

/// What work would have cost, as far as its models have a published price.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiPrice {
    /// Only a part of the cost when the state says so.
    pub known_cost: f64,
    pub state: ApiPriceState,
    /// The fresh tokens of the models without a price.
    pub unpriced_fresh_tokens: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub enum ApiPriceState {
    #[serde(rename = "measured")]
    Measured,
    #[serde(rename = "partially measured")]
    PartiallyMeasured,
    /// All of it is known, and it costs nothing.
    #[serde(rename = "zero")]
    Zero,
}

/// Why amounts make no price. Rows that were checked when they were stored only get here when their sum is out of range.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum InvalidPrice {
    #[error("API price measurement known cost must be non-negative and finite")]
    Cost,
    #[error("API price measurement unpriced tokens must be a non-negative safe integer")]
    Tokens,
}

impl ApiPrice {
    /// The price of work with one model. `fresh_tokens` only counts when the cost is not known.
    pub fn new(is_cost_known: bool, fresh_tokens: u64, known_cost: f64) -> Result<Self, InvalidPrice> {
        if !(known_cost.is_finite() && known_cost >= 0.0) {
            return Err(InvalidPrice::Cost);
        }
        let unpriced_fresh_tokens = if is_cost_known { 0 } else { fresh_tokens };
        if unpriced_fresh_tokens > MAX_EXACT_INTEGER {
            return Err(InvalidPrice::Tokens);
        }
        let state = if !is_cost_known {
            ApiPriceState::PartiallyMeasured
        } else if known_cost == 0.0 {
            ApiPriceState::Zero
        } else {
            ApiPriceState::Measured
        };
        Ok(Self {
            known_cost,
            state,
            unpriced_fresh_tokens,
        })
    }

    /// The price of all of them together, which is known only if each one is.
    pub fn combine(prices: impl IntoIterator<Item = Self>) -> Result<Self, InvalidPrice> {
        let mut known_cost = 0.0;
        let mut is_known = true;
        let mut unpriced: u64 = 0;
        for price in prices {
            known_cost += price.known_cost;
            is_known &= price.state != ApiPriceState::PartiallyMeasured;
            unpriced = unpriced.saturating_add(price.unpriced_fresh_tokens);
        }
        Self::new(is_known, unpriced, known_cost)
    }
}
