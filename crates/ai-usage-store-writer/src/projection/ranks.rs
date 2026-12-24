//! The places of texts in an order that SQLite does not know.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

/// The place of each distinct text. Two that compare as equal have the same one, and no place is left out.
#[derive(Debug, Default)]
pub(super) struct Ranks(HashMap<String, i64>);

impl Ranks {
    pub(super) fn of(texts: HashSet<String>, compare: impl Fn(&str, &str) -> Ordering) -> Self {
        let mut texts: Vec<String> = texts.into_iter().collect();
        texts.sort_by(|left, right| compare(left, right));
        let mut ranks = HashMap::with_capacity(texts.len());
        let mut rank = 0;
        let mut previous: Option<String> = None;
        for text in texts {
            if previous
                .as_deref()
                .is_some_and(|previous| compare(previous, &text).is_ne())
            {
                rank += 1;
            }
            ranks.insert(text.clone(), rank);
            previous = Some(text);
        }
        Self(ranks)
    }

    pub(super) fn get(&self, text: &str) -> Option<i64> {
        self.0.get(text).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_texts_share_a_place() {
        let texts = ["b", "A", "a", "c", "b"].map(str::to_owned).into_iter().collect();
        let ranks = Ranks::of(texts, |left, right| left.to_lowercase().cmp(&right.to_lowercase()));
        let places = ["a", "A", "b", "c"].map(|text| ranks.get(text));
        assert_eq!(places, [Some(0), Some(0), Some(1), Some(2)]);
        assert_eq!(ranks.get("d"), None);
    }
}
