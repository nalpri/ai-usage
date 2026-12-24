//! JSON from outside as JavaScript writes it again, made from one text to the other.
//!
//! What a snapshot says beside its Sessions may have any shape, and nothing here looks into most of it. As values, a file
//! of 64 MB would take a hundred times as much.

use std::ops::Range;

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::stringify;
use indexmap::IndexMap;
use serde_json::Value;

/// As deep as [`ExactJson`] reads.
const MOST_LEVELS: usize = 127;
/// Every whole number with so few digits is written as it is.
const EXACT_DIGITS: usize = 15;

/// What `JSON.stringify` makes of what `JSON.parse` read. `None` for what is no JSON, and for a number that no double
/// holds, which is an infinity to JavaScript.
pub(super) fn written_again(text: &str) -> Option<String> {
    let mut writer = Writer {
        rest: text,
        written: String::new(),
    };
    writer.value(MOST_LEVELS)?;
    writer.next().is_none().then_some(writer.written)
}

struct Writer<'a> {
    rest: &'a str,
    written: String,
}

/// Where a member is in what was written.
struct Member {
    name: Range<usize>,
    value: Range<usize>,
}

impl<'a> Writer<'a> {
    fn value(&mut self, levels: usize) -> Option<()> {
        match self.next()? {
            '{' => self.object(levels.checked_sub(1)?),
            '[' => {
                let levels = levels.checked_sub(1)?;
                self.list(['[', ']'], |writer| writer.value(levels))
            }
            '"' => self.text(),
            _ => self.scalar(),
        }
    }

    fn object(&mut self, levels: usize) -> Option<()> {
        let start = self.written.len();
        let mut members = Vec::new();
        self.list(['{', '}'], |writer| {
            let name = writer.written.len();
            writer.text()?;
            let end_of_name = writer.written.len();
            writer.mark(':')?;
            let value = writer.written.len();
            writer.value(levels)?;
            members.push(Member {
                name: name..end_of_name,
                value: value..writer.written.len(),
            });
            Some(())
        })?;
        if let Some(ordered) = self.ordered(&members) {
            self.written.truncate(start);
            self.written.push_str(&ordered);
        }
        Some(())
    }

    /// The object, if JavaScript has its members in another order: a name that is repeated has its last value in its first
    /// place, and names that are integers come first.
    fn ordered(&self, members: &[Member]) -> Option<String> {
        if members.len() < 2 {
            return None;
        }
        let written = |place: &Range<usize>| self.written.get(place.clone()).unwrap_or_default();
        let mut last = IndexMap::with_capacity(members.len());
        for member in members {
            last.insert(written(&member.name), written(&member.value));
        }
        if last.len() == members.len() && last.keys().all(|name| order_of(name) == NO_INTEGER) {
            return None;
        }
        last.sort_by_key(|name, _| order_of(name));
        let members: Vec<String> = last.iter().map(|(name, value)| format!("{name}:{value}")).collect();
        Some(format!("{{{}}}", members.join(",")))
    }

    fn list(&mut self, [open, close]: [char; 2], mut item: impl FnMut(&mut Self) -> Option<()>) -> Option<()> {
        self.mark(open)?;
        if self.next()? != close {
            item(self)?;
            while self.next()? == ',' {
                self.mark(',')?;
                item(self)?;
            }
        }
        self.mark(close)
    }

    fn text(&mut self) -> Option<()> {
        self.next().filter(|mark| *mark == '"')?;
        let mut has_escape = false;
        let mut length = 1;
        loop {
            match self.rest.as_bytes().get(length)? {
                b'"' => break,
                b'\\' => {
                    has_escape = true;
                    length += 2;
                }
                0..=0x1f => return None,
                _ => length += 1,
            }
        }
        let text = self.take(length + 1)?;
        if has_escape {
            let text = ExactJson::read(text).ok()?;
            self.written.push_str(&text.spelled(&stringify(text.value())));
        } else {
            self.written.push_str(text);
        }
        Some(())
    }

    /// A number, or one of the three words.
    fn scalar(&mut self) -> Option<()> {
        let is_end = |character: char| matches!(character, ',' | ']' | '}' | ' ' | '\n' | '\r' | '\t');
        let scalar = self.take(self.rest.find(is_end).unwrap_or(self.rest.len()))?;
        let is_short_integer = matches!(scalar.len(), 1..=EXACT_DIGITS)
            && !scalar.starts_with('0')
            && scalar.bytes().all(|byte| byte.is_ascii_digit());
        if is_short_integer {
            self.written.push_str(scalar);
        } else {
            let value: Value = serde_json::from_str(scalar).ok()?;
            self.written.push_str(&stringify(&value));
        }
        Some(())
    }

    /// Goes to what is next, and says what it begins with.
    fn next(&mut self) -> Option<char> {
        self.rest = self.rest.trim_start_matches([' ', '\n', '\r', '\t']);
        self.rest.chars().next()
    }

    /// Writes the mark that has to be next.
    fn mark(&mut self, mark: char) -> Option<()> {
        self.next().filter(|next| *next == mark)?;
        self.take(mark.len_utf8())?;
        self.written.push(mark);
        Some(())
    }

    fn take(&mut self, length: usize) -> Option<&'a str> {
        let (taken, rest) = self.rest.split_at_checked(length)?;
        self.rest = rest;
        Some(taken)
    }
}

const NO_INTEGER: u32 = u32::MAX;

/// Where JavaScript puts a member with this name, which is JSON: first the names that are integers. The others are all
/// equal, for a sort that leaves them where they are.
pub(super) fn order_of(name: &str) -> u32 {
    let name = name.trim_matches('"');
    let is_plain = name == "0" || (!name.starts_with('0') && name.bytes().all(|byte| byte.is_ascii_digit()));
    if !is_plain {
        return NO_INTEGER;
    }
    name.parse().unwrap_or(NO_INTEGER)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same by way of a value.
    fn by_value(text: &str) -> Option<String> {
        let json = ExactJson::read(text).ok()?;
        Some(json.spelled(&stringify(json.value())).into_owned())
    }

    #[test]
    fn a_text_is_written_as_its_value_is() {
        let nested = |levels: usize| format!("{}{}", "[".repeat(levels), "]".repeat(levels));
        let texts = [
            " { \"b\" : [ 1 , \"]\" ] ,\n\"\\u0061\":{\"c\":null},\t\"d\":[ ],\"e\":{ } }\r",
            r#"{"b":1,"10":2,"a":3,"9":4,"b":5,"\u0039":6,"01":7,"4294967294":8,"4294967295":9,"":10,"0":11,"-1":12}"#,
            r#"{"x":{"2":0,"1":{"2":0,"1":0}},"1":[{"a":0,"a":{"3":0,"2":0}}]}"#,
            r#"["\ud83e","\udd80","\ud83e\udd80","\ufdd0d83e","é\/\\\"\n\u0007\u2028","\\ud83e"]"#,
            r#"{"\ud83e":1,"\udd80":2,"\ud83e":3}"#,
            "[0,-0,1.0,1e3,-5,0.1,1e-7,1e21,123456789012345,1234567890123456,123456789012345678901,1.5E+2,true,false]",
            "\u{fdd0}",
            "\"\u{fdd0}\u{7f}\"",
            "null",
            "\"\"",
            "12",
            &nested(127),
        ];
        for text in texts {
            assert_eq!(written_again(text), by_value(text), "{text}");
        }
    }

    #[test]
    fn what_is_no_json_is_refused() {
        let nested = |levels: usize| format!("{}{}", "[".repeat(levels), "]".repeat(levels));
        let texts = [
            "",
            " ",
            "[",
            "{",
            "]",
            "[1",
            "[1,]",
            "[,1]",
            "[1 2]",
            "[1]]",
            "{]",
            r#"{"a"}"#,
            r#"{"a":}"#,
            r#"{"a":1,}"#,
            r#"{a:1}"#,
            "{1:1}",
            r#"{"a":1 "b":2}"#,
            "\"",
            "\"\\",
            "\"\\\"",
            "\"a\nb\"",
            r#""\x""#,
            r#""\u12""#,
            "tru",
            "nul",
            "truefalse",
            "01",
            "1.",
            ".5",
            "+1",
            "-",
            "1x",
            "1[",
            "NaN",
            "\u{a0}1",
            &nested(128),
        ];
        for text in texts {
            assert_eq!(written_again(text), None, "{text}");
            assert_eq!(by_value(text), None, "{text}");
        }
        // As a value, this is what stands for an infinity.
        for text in ["1e999", "[0,-1e999]", r#"{"a":{"b":1e999}}"#] {
            assert_eq!(written_again(text), None, "{text}");
        }
    }
}
