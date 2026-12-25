//! The order of texts that the stored rows were sorted in.

use std::cmp::Ordering;

use ai_usage_domain::text_order;

use crate::{StoreErrorReason, StoreFailure};

/// The [order for a reader](text_order::TextOrder), for whoever can only fail as the store does.
pub struct TextOrder(text_order::TextOrder);

impl TextOrder {
    pub fn new() -> Result<Self, StoreFailure> {
        text_order::TextOrder::new()
            .map(Self)
            .map_err(|error| StoreFailure::stated(StoreErrorReason::StorageFailure, error.to_string()))
    }

    pub fn of_domain(&self) -> &text_order::TextOrder {
        &self.0
    }

    pub fn compare(&self, left: &str, right: &str) -> Ordering {
        self.0.compare(left, right)
    }
}
