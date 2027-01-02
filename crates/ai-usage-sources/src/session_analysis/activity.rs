//! A projection covers even tasks past the turn budget. Dates can be out of order.
//! Count ordered files in one pass. Otherwise keep the earliest distinct starts
//! that fit and read the rest in another pass, clipping at the same boundary.
use std::collections::BTreeMap;

const MAX_STARTS: usize = 65_536;

pub(super) struct Window {
    from: i64,
    next: Option<i64>,
    ends: BTreeMap<i64, i64>,
    last_start: i64,
    reached: i64,
    ordered_ms: Option<i64>,
}

impl Window {
    pub(super) fn new(from: i64) -> Self {
        Self {
            from,
            next: None,
            ends: BTreeMap::new(),
            last_start: from,
            reached: from,
            ordered_ms: Some(0),
        }
    }

    pub(super) fn add(&mut self, start: i64, end: i64) {
        let start = start.max(self.from);
        if end <= start {
            return;
        }
        if start < self.last_start {
            self.ordered_ms = None;
        }
        if let Some(total) = &mut self.ordered_ms {
            *total += (end - self.reached.max(start)).max(0);
            self.reached = self.reached.max(end);
            self.last_start = start;
        }
        if self.next.is_some_and(|next| start >= next) {
            return;
        }
        let until = self.ends.entry(start).or_insert(end);
        *until = (*until).max(end);
        if self.ends.len() > MAX_STARTS {
            self.next = self.ends.pop_last().map(|(start, _)| start);
        }
    }

    pub(super) fn duration(self) -> (i64, Option<i64>) {
        if let Some(total) = self.ordered_ms {
            return (total, None);
        }
        let mut reached = self.from;
        let mut total = 0;
        for (start, end) in self.ends {
            let end = end.min(self.next.unwrap_or(i64::MAX));
            total += (end - reached.max(start)).max(0);
            reached = reached.max(end);
        }
        (total, self.next)
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_STARTS, Window};

    #[test]
    fn a_late_start_can_change_the_union_on_both_sides_of_the_cut() {
        let mut from = Some(i64::MIN);
        let mut total = 0;
        let mut passes = 0;
        while let Some(lower) = from {
            let mut window = Window::new(lower);
            for start in (0..=MAX_STARTS).rev() {
                let at = i64::try_from(start).unwrap() * 2;
                window.add(at, at + 1);
            }
            window.add(0, 200_000);
            let (duration, next) = window.duration();
            total += duration;
            from = next;
            passes += 1;
            assert!(passes <= 2);
        }
        assert_eq!((passes, total), (2, 200_000));
    }
}
