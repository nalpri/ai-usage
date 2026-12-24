//! Texts as JavaScript trims, cuts and orders them.

use std::borrow::Cow;
use std::cmp::Ordering;

/// Without the blanks at both ends, as `String.trim` leaves it: a byte order mark is one, and U+0085 is none.
pub fn trimmed(text: &str) -> &str {
    text.trim_matches(is_blank)
}

pub(crate) fn is_blank(character: char) -> bool {
    character == '\u{feff}' || (character != '\u{85}' && character.is_whitespace())
}

/// The first `units` UTF-16 units, as `String.slice` takes them. The half of a character that this may leave at the end is
/// U+FFFD, as in a text that [`json_input`](crate::json_input) read.
pub fn cut(text: &str, units: usize) -> Cow<'_, str> {
    let mut length = 0;
    let end = text.char_indices().find(|(_, character)| {
        length += character.len_utf16();
        length > units
    });
    match end.and_then(|(end, _)| text.get(..end)) {
        None => Cow::Borrowed(text),
        Some(start) if length == units + 1 && start.encode_utf16().count() < units => {
            Cow::Owned(format!("{start}\u{fffd}"))
        }
        Some(start) => Cow::Borrowed(start),
    }
}

/// The order that `<` gives two texts, by their UTF-16 units.
pub fn utf16_order(left: &str, right: &str) -> Ordering {
    if left.is_ascii() && right.is_ascii() {
        return left.cmp(right);
    }
    left.encode_utf16().cmp(right.encode_utf16())
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;

    use super::{cut, trimmed, utf16_order};

    #[test]
    fn texts_are_trimmed_cut_and_ordered_as_in_javascript() {
        assert_eq!(trimmed("\u{feff}\u{a0} a\u{85} \u{2003}\n"), "a\u{85}");
        assert_eq!(cut("abc", 3), "abc");
        assert_eq!(cut("abcd", 3), "abc");
        assert_eq!(cut("ab😀", 4), "ab😀");
        assert_eq!(cut("ab😀", 3), "ab\u{fffd}");
        assert_eq!(cut("ab😀", 2), "ab");
        assert_eq!(cut("ab", 0), "");
        // By code points it is the other way round.
        assert_eq!(utf16_order("\u{ff5e}", "😀"), Ordering::Greater);
        assert_eq!(utf16_order("a", "b"), Ordering::Less);
    }
}
