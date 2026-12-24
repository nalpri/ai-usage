//! The lists that were read last. A revision never changes, so what was read of it stays true.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use ai_usage_store::session_read::{CampaignItem, SessionTotals};

const MAX_LISTS: usize = 8;
/// In all the lists. One of the largest report has 50,000, and takes some 20 MiB.
const MAX_ITEMS: usize = 200_000;
const MAX_TOTALS: usize = 64;

pub(super) type Items = Arc<Vec<CampaignItem>>;

/// One list of one revision. Two stores may give their revisions the same name, so the digest of what the revision was
/// made from is a part of it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ListIdentity {
    pub(super) revision: String,
    pub(super) capture_fingerprint: String,
    pub(super) list: String,
}

#[derive(Debug, Default)]
pub(super) struct Cache {
    items: Mutex<Recent<Items>>,
    totals: Mutex<Recent<SessionTotals>>,
}

impl Cache {
    pub(super) fn items(&self, identity: &ListIdentity) -> Option<Items> {
        let mut items = self.items.lock().unwrap_or_else(PoisonError::into_inner);
        items.used(identity)
    }

    pub(super) fn keep_items(&self, identity: ListIdentity, items: Vec<CampaignItem>) -> Items {
        let items = Arc::new(items);
        let mut kept = self.items.lock().unwrap_or_else(PoisonError::into_inner);
        kept.keep(identity, Arc::clone(&items), MAX_LISTS);
        kept.shrink(MAX_ITEMS, |items| items.len());
        items
    }

    pub(super) fn totals(&self, identity: &ListIdentity) -> Option<SessionTotals> {
        let totals = self.totals.lock().unwrap_or_else(PoisonError::into_inner);
        totals.find(identity).map(|(_, totals)| *totals)
    }

    pub(super) fn keep_totals(&self, identity: ListIdentity, totals: SessionTotals) {
        let mut kept = self.totals.lock().unwrap_or_else(PoisonError::into_inner);
        kept.keep(identity, totals, MAX_TOTALS);
    }
}

/// The last entries, the oldest first.
#[derive(Debug)]
struct Recent<T>(VecDeque<(ListIdentity, T)>);

impl<T> Default for Recent<T> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<T: Clone> Recent<T> {
    fn find(&self, identity: &ListIdentity) -> Option<&(ListIdentity, T)> {
        self.0.iter().find(|(known, _)| known == identity)
    }

    /// Finds an entry, which is then the last one that leaves.
    fn used(&mut self, identity: &ListIdentity) -> Option<T> {
        let position = self.0.iter().position(|(known, _)| known == identity)?;
        let entry = self.0.remove(position)?;
        let value = entry.1.clone();
        self.0.push_back(entry);
        Some(value)
    }

    fn keep(&mut self, identity: ListIdentity, value: T, limit: usize) {
        self.0.retain(|(known, _)| *known != identity);
        self.0.push_back((identity, value));
        while self.0.len() > limit {
            self.0.pop_front();
        }
    }

    /// Leaves the oldest entries until the others are no larger than this together. The last one stays, however large.
    fn shrink(&mut self, maximum: usize, size: impl Fn(&T) -> usize) {
        while self.0.len() > 1 && self.0.iter().map(|(_, value)| size(value)).sum::<usize>() > maximum {
            self.0.pop_front();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(list: &str) -> ListIdentity {
        ListIdentity {
            revision: "one".to_owned(),
            capture_fingerprint: "a".to_owned(),
            list: list.to_owned(),
        }
    }

    #[test]
    fn the_list_that_was_used_longest_ago_leaves_first() {
        let cache = Cache::default();
        for list in 0..MAX_LISTS {
            cache.keep_items(identity(&list.to_string()), Vec::new());
        }
        assert!(cache.items(&identity("0")).is_some());
        cache.keep_items(identity("one more"), Vec::new());
        assert!(cache.items(&identity("0")).is_some());
        assert!(cache.items(&identity("1")).is_none());
    }

    #[test]
    fn large_lists_leave_earlier_but_for_the_last() {
        let mut kept = Recent::default();
        let mut lists_after = |list: &str, size: usize| {
            kept.keep(identity(list), size, MAX_LISTS);
            kept.shrink(10, |size| *size);
            kept.0.iter().map(|(_, size)| *size).collect::<Vec<_>>()
        };
        assert_eq!(lists_after("a", 4), [4]);
        assert_eq!(lists_after("b", 6), [4, 6]);
        assert_eq!(lists_after("c", 5), [5]);
        assert_eq!(lists_after("d", 11), [11]);
    }

    #[test]
    fn a_list_of_another_store_is_another_one() {
        let cache = Cache::default();
        cache.keep_items(identity("0"), Vec::new());
        let of_another_store = ListIdentity {
            capture_fingerprint: "b".to_owned(),
            ..identity("0")
        };
        assert!(cache.items(&of_another_store).is_none());
    }
}
