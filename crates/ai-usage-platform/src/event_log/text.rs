//! What becomes of a text that comes from elsewhere, like the version of a client, before an event has it: what looks
//! like a credential is left out, and then it is cut. The rules are those of `packages/effect-runtime/src/sanitize.ts`.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

/// The bytes of the longest text.
const LONGEST: usize = 4 * 1024;

/// What a pattern of JavaScript takes for a blank.
macro_rules! blanks {
    () => {
        r"\t\n\x0B\x0C\r\x20\xA0\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}"
    };
}

// Only ASCII letters have a case there, and only they are the letters of a word.
const AUTHORIZATION: &str = concat!(r"(?-u:\b)((?i-u:Bearer|Basic))[", blanks!(), "]+[^", blanks!(), ",;]+");
const QUERY: &str = concat!(
    r"([?&](?i-u:access_token|api_key|apikey|password|secret|token)=)[^",
    blanks!(),
    "&#]+"
);

#[expect(clippy::expect_used, reason = "the patterns are constants that a test uses")]
static CREDENTIALS: LazyLock<[(Regex, &str); 2]> = LazyLock::new(|| {
    let pattern = |pattern| Regex::new(pattern).expect("a pattern that is right");
    [
        (pattern(AUTHORIZATION), "${1} [REDACTED]"),
        (pattern(QUERY), "${1}[REDACTED]"),
    ]
});

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Text {
    text: String,
    #[serde(skip)]
    is_cut: bool,
}

impl Text {
    pub(super) fn of(text: &str) -> Self {
        let mut text = text.to_owned();
        for (credential, instead) in &*CREDENTIALS {
            text = credential.replace_all(&text, *instead).into_owned();
        }
        let is_cut = text.len() > LONGEST;
        text.truncate(text.floor_char_boundary(LONGEST));
        Self { text, is_cut }
    }

    pub(super) fn as_str(&self) -> &str {
        &self.text
    }

    pub(super) const fn is_cut(&self) -> bool {
        self.is_cut
    }
}

pub(super) const fn is_blank(letter: char) -> bool {
    matches!(
        letter,
        '\t'..='\r'
            | ' '
            | '\u{A0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202F}'
            | '\u{205F}'
            | '\u{3000}'
            | '\u{FEFF}'
    )
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn a_text_is_what_the_typescript_programs_make_of_it() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../../tests/golden/event-texts.json")).unwrap();
        assert!(!cases.is_empty());
        for case in &cases {
            let found = Text::of(case["text"].as_str().unwrap());
            assert_eq!(found.as_str(), case["expected"].as_str().unwrap());
            assert_eq!(found.is_cut(), case["isCut"], "{case}");
        }
    }

    #[test]
    fn a_blank_is_what_the_patterns_leave_out() {
        let blank = Regex::new(concat!("[", blanks!(), "]")).unwrap();
        for letter in '\0'..=char::MAX {
            assert_eq!(
                is_blank(letter),
                blank.is_match(letter.encode_utf8(&mut [0; 4])),
                "{letter:?}"
            );
        }
    }
}
