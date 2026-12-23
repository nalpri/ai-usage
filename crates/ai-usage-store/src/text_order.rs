//! The order of texts that the stored rows were sorted in: `localeCompare` of JavaScript.

use std::cmp::Ordering;

use icu_collator::options::CollatorOptions;
use icu_collator::{CollatorBorrowed, CollatorPreferences};

use crate::{StoreErrorReason, StoreFailure};

/// Compares texts as a reader sees them: `a`, `A`, `b`. Two spellings of one accented letter are equal.
///
/// It takes the order of no language in particular, which is the one of English. The TypeScript application took the
/// language of its process, and a few others sort some letters elsewhere.
///
/// The order is the one of Unicode 18, where Bun has Unicode 17. A character that is new or moved between the two sorts
/// elsewhere: U+20C2 comes before `z` here, and after it in Bun. Two quota windows with such ids then have another
/// fingerprint than in the TypeScript application, and one unchanged reading begins an interval.
pub struct TextOrder(CollatorBorrowed<'static>);

impl TextOrder {
    pub fn new() -> Result<Self, StoreFailure> {
        CollatorBorrowed::try_new(CollatorPreferences::default(), CollatorOptions::default())
            .map(Self)
            .map_err(|error| {
                StoreFailure::stated(
                    StoreErrorReason::StorageFailure,
                    format!("The order of texts cannot be loaded: {error}"),
                )
            })
    }

    pub fn compare(&self, left: &str, right: &str) -> Ordering {
        self.0.compare(left, right)
    }
}
