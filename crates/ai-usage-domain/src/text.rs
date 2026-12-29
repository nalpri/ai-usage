//! Texts as JavaScript trims, cuts and orders them.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::fmt::{self, Write as _};

/// Without the blanks at both ends, as `String.trim` leaves it: a byte order mark is one, and U+0085 is none.
pub fn trimmed(text: &str) -> &str {
    text.trim_matches(is_blank)
}

/// The text with one space for each run of blanks, and none at its ends.
pub fn single_spaced(text: &str) -> String {
    let mut words = text.split(is_blank).filter(|word| !word.is_empty());
    let mut spaced = words.next().unwrap_or_default().to_owned();
    for word in words {
        spaced.push(' ');
        spaced.push_str(word);
    }
    spaced
}

/// Whether `\s` matches the character in JavaScript.
pub fn is_blank(character: char) -> bool {
    character == '\u{feff}' || (character != '\u{85}' && character.is_whitespace())
}

/// The last name of a path, as `path.basename` gives it, or the path when it has none.
pub fn last_name(path: &str) -> &str {
    let name = path.trim_end_matches('/').rsplit('/').next();
    name.filter(|name| !name.is_empty()).unwrap_or(path)
}

/// The first `units` UTF-16 units, as `String.slice` takes them. The half of a character that this may leave at the end is
/// U+FFFD, as in a text that [`json_input`](crate::json_input) read.
pub fn cut(text: &str, units: usize) -> Cow<'_, str> {
    // A character has no more units than bytes.
    if text.len() <= units {
        return Cow::Borrowed(text);
    }
    if let Some(start) = text.get(..units).filter(|start| start.is_ascii()) {
        return Cow::Borrowed(start);
    }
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

/// A text that JavaScript cut and wrote into JSON: the half of a character that this may leave at the end is told apart,
/// where [`cut`] gives U+FFFD.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CutText {
    text: String,
    /// The first unit of the pair that the end fell into.
    half: Option<u16>,
}

impl CutText {
    /// The first `units` UTF-16 units.
    pub fn new(text: &str, units: usize) -> Self {
        let mut length = 0;
        for (end, character) in text.char_indices() {
            length += character.len_utf16();
            if length > units {
                let mut pair = [0; 2];
                character.encode_utf16(&mut pair);
                return Self {
                    text: text.get(..end).unwrap_or_default().to_owned(),
                    half: (length == units + 1 && character.len_utf16() == 2).then_some(pair[0]),
                };
            }
        }
        Self {
            text: text.to_owned(),
            half: None,
        }
    }

    /// Without the blanks that the cut left at its end.
    pub fn trimmed(self) -> Self {
        if self.half.is_some() {
            return self;
        }
        Self {
            text: self.text.trim_end_matches(is_blank).to_owned(),
            half: None,
        }
    }

    pub const fn is_empty(&self) -> bool {
        self.text.is_empty() && self.half.is_none()
    }

    /// As `JSON.stringify` writes it, with the half as `\ud83c`.
    pub fn json(&self) -> Result<String, serde_json::Error> {
        let mut json = crate::json_output::to_string(&self.text)?;
        if let Some(half) = self.half {
            json.pop();
            json.push_str(&format!("\\u{half:04x}\""));
        }
        Ok(json)
    }
}

/// As SQLite holds it: U+FFFD for the half.
impl fmt::Display for CutText {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.text)?;
        if self.half.is_some() {
            formatter.write_char('\u{fffd}')?;
        }
        Ok(())
    }
}

/// Whether the text has more UTF-16 units than that.
pub fn is_longer(text: &str, units: usize) -> bool {
    text.len() > units && text.encode_utf16().nth(units).is_some()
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

    use super::{cut, is_longer, single_spaced, trimmed, utf16_order};

    #[test]
    fn texts_are_trimmed_cut_and_ordered_as_in_javascript() {
        assert_eq!(trimmed("\u{feff}\u{a0} a\u{85} \u{2003}\n"), "a\u{85}");
        assert_eq!(single_spaced("\u{feff} a\n\tb\u{85}c  d "), "a b\u{85}c d");
        assert_eq!(single_spaced(" \n"), "");
        assert_eq!(cut("abc", 3), "abc");
        assert_eq!(cut("abcd", 3), "abc");
        assert_eq!(cut("ab😀", 4), "ab😀");
        assert_eq!(cut("ab😀", 3), "ab\u{fffd}");
        assert_eq!(cut("ab😀", 2), "ab");
        assert_eq!(cut("ab", 0), "");
        assert!(is_longer("abc", 2) && !is_longer("abc", 3) && !is_longer("éé", 2) && is_longer("a😀", 2));
        assert_eq!(cut("éé", 3), "éé");
        assert_eq!(cut("abéé", 3), "abé");
        // By code points it is the other way round.
        assert_eq!(utf16_order("\u{ff5e}", "😀"), Ordering::Greater);
        assert_eq!(utf16_order("a", "b"), Ordering::Less);
    }
}
