//! JSON with comments and trailing commas, which people may write in the configuration of OpenCode.

use ai_usage_domain::json_input;
use serde_json::Value;

pub(super) fn read(text: &[u8]) -> Option<Value> {
    let text = str::from_utf8(text).ok()?;
    json_input::from_str(&plain(text.strip_prefix('\u{feff}').unwrap_or(text))?).ok()
}

/// The same document in plain JSON, or `None` when a comment never ends.
fn plain(text: &str) -> Option<String> {
    let mut plain = String::with_capacity(text.len());
    let mut rest = text.chars().peekable();
    while let Some(character) = rest.next() {
        match character {
            '"' => {
                plain.push(character);
                while let Some(character) = rest.next() {
                    plain.push(character);
                    match character {
                        '"' => break,
                        '\\' => plain.extend(rest.next()),
                        _ => {}
                    }
                }
            }
            '/' if rest.next_if_eq(&'/').is_some() => while rest.next_if(|character| *character != '\n').is_some() {},
            '/' if rest.next_if_eq(&'*').is_some() => {
                let mut last = ' ';
                while (last, *rest.peek()?) != ('*', '/') {
                    last = rest.next()?;
                }
                rest.next();
                plain.push(' ');
            }
            ']' | '}' => {
                let item = plain.trim_end().strip_suffix(',').map(str::trim_end);
                // There is no trailing comma without something before it.
                if let Some(item) = item.filter(|item| !item.is_empty() && !item.ends_with(['[', '{', ','])) {
                    plain.truncate(item.len());
                }
                plain.push(character);
            }
            _ => plain.push(character),
        }
    }
    Some(plain)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn comments_and_trailing_commas_are_no_part_of_a_document() {
        let text = br#"// "first": 1,
            { /* "second": 2, */ "a": [1, 2 /* , 3 */ , ], // , }
              "b": "// no comment, /* none */ \" ,]", "c\\": {}, }"#;
        let document = json!({ "a": [1, 2], "b": "// no comment, /* none */ \" ,]", "c\\": {} });
        assert_eq!(read(text), Some(document));
    }

    #[test]
    fn a_document_that_is_wrong_without_them_stays_so() {
        for text in [
            "",
            "// {}",
            "/* {}",
            "{} /*/",
            "[,]",
            "{,}",
            "[1,,]",
            "[1,] 2",
            "{\"a\":1,,}",
            "{\"a",
            "{/}",
            ",",
        ] {
            assert_eq!(read(text.as_bytes()), None, "{text}");
        }
    }
}
