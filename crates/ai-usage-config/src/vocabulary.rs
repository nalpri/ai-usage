//! Texts as JavaScript measures them.

/// What `String.prototype.trim` leaves. It takes the byte order mark for a space and the control U+0085 for none.
pub(crate) fn trimmed(text: &str) -> &str {
    text.trim_matches(|character: char| character == '\u{feff}' || (character != '\u{85}' && character.is_whitespace()))
}

pub(crate) fn is_blank(text: &str) -> bool {
    trimmed(text).is_empty()
}

/// The length in UTF-16 units.
pub(crate) fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Letters, digits and dashes, with neither end a dash.
pub(crate) fn is_host_label(text: &str) -> bool {
    let bytes = text.as_bytes();
    let has_plain_ends =
        bytes.first().is_some_and(u8::is_ascii_alphanumeric) && bytes.last().is_some_and(u8::is_ascii_alphanumeric);
    has_plain_ends && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
}

pub(crate) fn is_host_name(text: &str) -> bool {
    text.split('.').all(is_host_label)
}

/// Lower-case words of letters and digits joined by single dashes, the first of which starts with a letter.
pub(crate) fn is_kebab_case(text: &str) -> bool {
    text.starts_with(|character: char| character.is_ascii_lowercase())
        && text.split('-').all(|word| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_trimmed_as_javascript_does() {
        assert_eq!(trimmed("\u{feff}\u{a0} a \u{2003}\n"), "a");
        assert_eq!(trimmed("\u{85}a\u{85}"), "\u{85}a\u{85}");
        assert!(is_blank("\u{3000}\t"));
        assert_eq!(units("é😀"), 3);
    }

    #[test]
    fn names_have_plain_ends() {
        for name in ["github.com", "a", "A-1.b", "0"] {
            assert!(is_host_name(name), "{name}");
        }
        for name in [
            "",
            ".",
            "a.",
            ".a",
            "-a",
            "a-",
            "a..b",
            "a_b",
            "é.com",
            "https://a.b",
            "a\n",
        ] {
            assert!(!is_host_name(name), "{name}");
        }
        for name in ["a", "a1-b2", "claude-code"] {
            assert!(is_kebab_case(name), "{name}");
        }
        for name in ["", "1a", "a--b", "a-", "-a", "A", "a_b"] {
            assert!(!is_kebab_case(name), "{name}");
        }
    }
}
