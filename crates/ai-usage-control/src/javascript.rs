//! Texts and numbers as JavaScript measures them, which is how the limits of the protocol are written.

use crate::bounds::LARGEST_INTEGER;

const ELLIPSIS: char = '…';
pub(crate) const BYTE_ORDER_MARK: char = '\u{feff}';

/// White space for `\s` and `String.prototype.trim`: with the byte order mark, without the control U+0085.
pub(crate) fn is_space(character: char) -> bool {
    character == '\u{feff}' || (character != '\u{85}' && character.is_whitespace())
}

pub(crate) fn trimmed(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// What `TextDecoder` makes of the bytes of a document: `None` when a part of them is no text, and else the text without
/// its byte order mark.
pub(crate) fn decoded(bytes: Vec<u8>) -> Option<String> {
    let mut text = String::from_utf8(bytes).ok()?;
    if text.starts_with(BYTE_ORDER_MARK) {
        text.remove(0);
    }
    Some(text)
}

/// The length in UTF-16 units.
pub(crate) fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The text within `maximum` UTF-16 units, with an ellipsis where something is left out.
pub(crate) fn cut(text: &str, maximum: usize) -> String {
    cut_by(text, maximum, char::len_utf16)
}

/// The text within `maximum` bytes, with an ellipsis where something is left out.
pub(crate) fn cut_bytes(text: &str, maximum: usize) -> String {
    cut_by(text, maximum, char::len_utf8)
}

fn cut_by(text: &str, maximum: usize, measure: fn(char) -> usize) -> String {
    if text.chars().map(measure).sum::<usize>() <= maximum {
        return text.to_owned();
    }
    let room = maximum.saturating_sub(measure(ELLIPSIS));
    let mut used = 0;
    let mut kept: String = text
        .chars()
        .take_while(|character| {
            used += measure(*character);
            used <= room
        })
        .collect();
    kept.push(ELLIPSIS);
    kept
}

/// The whole number a JSON number stands for. `5.0` and `5` are the same one.
pub(crate) fn whole(number: &serde_json::Number) -> Option<u64> {
    let whole = number.as_u64().or_else(|| whole_double(number.as_f64()?))?;
    (whole <= LARGEST_INTEGER).then_some(whole)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "the double was found to be a whole number between 0 and the largest one a double holds exactly"
)]
fn whole_double(number: f64) -> Option<u64> {
    let is_whole = number.fract() == 0.0 && (0.0..=LARGEST_INTEGER as f64).contains(&number);
    is_whole.then_some(number as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_cut_between_two_characters_and_says_so() {
        assert_eq!(cut("abcd", 4), "abcd");
        assert_eq!(cut("abcde", 4), "abc…");
        assert_eq!(cut("a😀bc", 4), "a😀…");
        assert_eq!(cut("ab😀c", 4), "ab…");
        assert_eq!(cut_bytes("ééé", 6), "ééé");
        assert_eq!(cut_bytes("éééé", 6), "é…");
        assert_eq!(cut_bytes("aé😀", 6), "aé…");
    }

    #[test]
    fn a_number_is_whole_whatever_its_spelling() {
        let read = |text: &str| whole(&serde_json::from_str(text).unwrap());
        for (text, expected) in [
            ("0", Some(0)),
            ("-0", Some(0)),
            ("5.0", Some(5)),
            ("1e3", Some(1000)),
            ("9007199254740991", Some(LARGEST_INTEGER)),
            ("9007199254740992", None),
            ("9007199254740992.0", None),
            ("1.5", None),
            ("-1", None),
            ("1e300", None),
        ] {
            assert_eq!(read(text), expected, "{text}");
        }
    }
}
