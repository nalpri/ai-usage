//! The parts of a JSON text as they are written, so that a long list is read one item at a time.

use ai_usage_domain::json_input::from_str;
use serde::de::IgnoredAny;
use serde_json::Deserializer;

/// The members of an object in their order, with the text of each value.
pub(super) fn members(text: &str) -> Option<Vec<(String, &str)>> {
    let members = members_as_written(text)?.into_iter();
    let members = members.map(|(name, value)| Some((from_str(name).ok()?, value)));
    members.collect()
}

/// The same with the names as JSON, which tells two that were cut in the middle of a character apart.
pub(super) fn members_as_written(text: &str) -> Option<Vec<(&str, &str)>> {
    let mut members = Vec::new();
    let mut rest = Rest(text);
    rest.list(['{', '}'], |rest| {
        let name = rest.value()?;
        rest.take(':')?;
        members.push((name, rest.value()?));
        Some(())
    })?;
    Some(members)
}

/// The texts of the items of a list, or nothing when there are more than the most.
pub(super) fn items(text: &str, most: usize) -> Option<Vec<&str>> {
    let mut items = Vec::new();
    let mut rest = Rest(text);
    rest.list(['[', ']'], |rest| {
        items.push(rest.value()?);
        (items.len() <= most).then_some(())
    })?;
    Some(items)
}

/// What was not read yet.
struct Rest<'a>(&'a str);

impl<'a> Rest<'a> {
    /// Reads everything that is left as one list, each part of it with `read`.
    fn list(&mut self, [open, close]: [char; 2], mut read: impl FnMut(&mut Self) -> Option<()>) -> Option<()> {
        self.take(open)?;
        if self.take(close).is_none() {
            read(self)?;
            while self.take(',').is_some() {
                read(self)?;
            }
            self.take(close)?;
        }
        self.trimmed().is_empty().then_some(())
    }

    /// Goes past this mark, or stays where it is.
    fn take(&mut self, mark: char) -> Option<()> {
        self.0 = self.trimmed().strip_prefix(mark)?;
        Some(())
    }

    /// Goes past one value of any kind.
    fn value(&mut self) -> Option<&'a str> {
        let mut values = Deserializer::from_str(self.0).into_iter::<IgnoredAny>();
        values.next()?.ok()?;
        let (value, rest) = self.0.split_at_checked(values.byte_offset())?;
        self.0 = rest;
        Some(value)
    }

    fn trimmed(&self) -> &'a str {
        self.0.trim_start_matches([' ', '\n', '\r', '\t'])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_are_given_as_they_are_written() {
        let text = r#" { "a" : [1, "]"] , "\u0062":{"c":-1e999},"a":"\ud83e" } "#;
        let expected = [("a", r#"[1, "]"]"#), ("b", r#"{"c":-1e999}"#), ("a", r#""\ud83e""#)];
        let found = members(text).unwrap();
        let found: Vec<(&str, &str)> = found
            .iter()
            .map(|(name, value)| (name.as_str(), value.trim()))
            .collect();
        assert_eq!(found, expected);
        assert_eq!(members("{}"), Some(Vec::new()));
        for wrong in [
            "",
            "[]",
            "{",
            "{]",
            r#"{"a"}"#,
            r#"{"a":1,}"#,
            "{1:1}",
            r#"{"a":1}{"#,
            r#"{"a":01}"#,
        ] {
            assert_eq!(members(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_list_that_is_too_long_is_given_up() {
        assert_eq!(items("[1, 2]", 2), Some(vec!["1", " 2"]));
        assert_eq!(items("[1, 2, 3]", 2), None);
        assert_eq!(items("[]", 0), Some(Vec::new()));
        for wrong in ["[1 2]", "[,1]", "[1,]", "[1", "{}"] {
            assert_eq!(items(wrong, 9), None, "{wrong}");
        }
    }
}
