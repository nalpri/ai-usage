//! Whether the names of projects from several files can be told apart.
//!
//! A text that was cut in the middle of a character holds half of it, which [`ExactJson`] marks with one of 32 characters
//! that nobody writes. Files that hold all of them leave none for the names that are read together.

use std::ops::RangeInclusive;

use ai_usage_domain::json_input::ExactJson;

const MARKS: RangeInclusive<char> = '\u{fdd0}'..='\u{fdef}';

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Cuts {
    is_cut: bool,
    /// A bit for each mark that a text holds as a character of its own.
    taken: u32,
}

impl Cuts {
    /// Looks at a text that is a part of this JSON.
    pub(super) fn add(&mut self, json: &ExactJson, text: &str) {
        if !text.contains(|character| MARKS.contains(&character)) {
            return;
        }
        let whole = json.stored(text);
        self.is_cut |= whole != json.spelled(text);
        for mark in whole.chars().filter(|character| MARKS.contains(character)) {
            self.taken |= 1 << (u32::from(mark) - u32::from(*MARKS.start()));
        }
    }

    /// Both together, if there is a mark left for what was cut.
    pub(super) fn with(self, other: Self) -> Option<Self> {
        let both = Self {
            is_cut: self.is_cut || other.is_cut,
            taken: self.taken | other.taken,
        };
        (!both.is_cut || both.taken != u32::MAX).then_some(both)
    }
}
