//! Reading a request member by member, for an operation that names each thing that is wrong with one.
//!
//! What is wrong is named in the order of the TypeScript application: in each object the members that it does not have come
//! first, then its own in their order.

use std::ops::RangeInclusive;

use serde_json::{Map, Value};

use ai_usage_domain::json_input::{in_order, infinity_of, is_out_of_range};

use crate::operation::MAXIMUM_BODY_BYTES;
use crate::request::{Issue, Step};

/// Where the reading is, and what was wrong before.
///
/// A read that finds a defect notes it and gives `None`. A value that it gives is only to be used when nothing was noted at
/// all: [`Reader::finish`] sees to that.
#[derive(Debug, Default)]
pub(crate) struct Reader {
    path: Vec<Step>,
    issues: Vec<Issue>,
    /// How many bytes the issues take at least.
    told_bytes: usize,
}

impl Reader {
    pub(crate) fn finish<T>(self, value: Option<T>) -> Result<T, Vec<Issue>> {
        match value {
            Some(value) if self.issues.is_empty() => Ok(value),
            _ => Err(self.issues),
        }
    }

    /// Notes that the value here is not what was expected.
    pub(crate) fn refuse<T>(&mut self, expected: &str) -> Option<T> {
        self.note(format!("Expected {expected}"));
        None
    }

    /// Notes what is wrong with the value here, in words of its own.
    pub(crate) fn reject<T>(&mut self, message: &str) -> Option<T> {
        self.note(message.to_owned());
        None
    }

    /// A list can have a defect in each of its millions of entries. A refusal that names more than an answer may hold is
    /// withheld, so the rest of them is never told.
    fn note(&mut self, message: String) {
        if self.told_bytes > MAXIMUM_BODY_BYTES {
            return;
        }
        let steps = self.path.iter().map(|step| match step {
            Step::Member(name) => r#""","#.len() + name.len(),
            Step::Index(index) => ",".len() + index.checked_ilog10().map_or(1, |digits| digits as usize + 1),
        });
        self.told_bytes += r#"{"path":[],"message":""}"#.len() + steps.sum::<usize>() + message.len();
        let path = self.path.clone();
        self.issues.push(Issue { path, message });
    }

    /// The members of an object that has no others than `names`.
    pub(crate) fn object(&mut self, value: Value, names: &[&str]) -> Option<Map<String, Value>> {
        if is_out_of_range(&value) {
            return self.refuse("object");
        }
        let Value::Object(members) = value else {
            return self.refuse("object");
        };
        self.known(&members, names);
        Some(members)
    }

    /// Notes each member that is not one of `names`.
    pub(crate) fn known(&mut self, members: &Map<String, Value>, names: &[&str]) {
        for (name, _) in in_order(members) {
            if !names.contains(&name.as_str()) {
                self.at(Step::Member(name.clone()), |reader| {
                    reader.note("Expected no excess property".to_owned());
                });
            }
        }
    }

    pub(crate) fn member<T>(
        &mut self,
        members: &mut Map<String, Value>,
        name: &str,
        read: impl FnOnce(&mut Self, Value) -> Option<T>,
    ) -> Option<T> {
        let value = members.remove(name);
        self.at(Step::Member(name.to_owned()), |reader| match value {
            Some(value) => read(reader, value),
            None => {
                reader.note("Missing key".to_owned());
                None
            }
        })
    }

    /// `Some(None)` when it is left out. A null is a value like another.
    pub(crate) fn optional_member<T>(
        &mut self,
        members: &mut Map<String, Value>,
        name: &str,
        read: impl FnOnce(&mut Self, Value) -> Option<T>,
    ) -> Option<Option<T>> {
        match members.remove(name) {
            Some(value) => self
                .at(Step::Member(name.to_owned()), |reader| read(reader, value))
                .map(Some),
            None => Some(None),
        }
    }

    /// A list of at most `maximum` entries. Its length only counts when they are all right.
    pub(crate) fn list<T>(
        &mut self,
        value: Value,
        maximum: usize,
        read: impl FnMut(&mut Self, Value) -> Option<T>,
    ) -> Option<Vec<T>> {
        let entries = self.entries(value, read)?;
        self.is_at_most(maximum, entries.len()).then_some(entries)
    }

    /// Notes a length that is greater.
    pub(crate) fn is_at_most(&mut self, maximum: usize, length: usize) -> bool {
        if length > maximum {
            self.note(format!("Expected a value with a length of at most {maximum}"));
        }
        length <= maximum
    }

    /// A list of any length.
    pub(crate) fn entries<T>(
        &mut self,
        value: Value,
        mut read: impl FnMut(&mut Self, Value) -> Option<T>,
    ) -> Option<Vec<T>> {
        let Value::Array(values) = value else {
            return self.refuse("array");
        };
        let count = values.len();
        let read: Vec<T> = (0..)
            .zip(values)
            .filter_map(|(index, value)| self.at(Step::Index(index), |reader| read(reader, value)))
            .collect();
        (read.len() == count).then_some(read)
    }

    /// The entries of a list of which no more is told than the first one that is wrong.
    pub(crate) fn entries_to_a_defect<T>(
        &mut self,
        values: Vec<Value>,
        read: impl Fn(&mut Self, Value) -> Option<T>,
    ) -> Option<Vec<T>> {
        (0..)
            .zip(values)
            .map(|(index, value)| {
                self.at(Step::Index(index), |reader| {
                    reader.without_defect(|reader| read(reader, value))
                })
            })
            .collect()
    }

    /// What was read, unless something was wrong with it. A member that is not known does not keep the others from being read.
    pub(crate) fn without_defect<T>(&mut self, read: impl FnOnce(&mut Self) -> Option<T>) -> Option<T> {
        let before = self.issues.len();
        let value = read(self)?;
        (self.issues.len() == before).then_some(value)
    }

    pub(crate) fn text(&mut self, value: Value) -> Option<String> {
        let Value::String(text) = value else {
            return self.refuse("string");
        };
        Some(text)
    }

    /// A text of at least `minimum` and at most `maximum` UTF-16 units.
    pub(crate) fn bounded_text(&mut self, value: Value, minimum: usize, maximum: usize) -> Option<String> {
        let text = self.text(value)?;
        let length = text.encode_utf16().count();
        if length < minimum {
            return self.refuse(&format!("a value with a length of at least {minimum}"));
        }
        if length > maximum {
            return self.refuse(&format!("a value with a length of at most {maximum}"));
        }
        Some(text)
    }

    /// The same, or a null.
    pub(crate) fn text_or_null(&mut self, value: Value, minimum: usize, maximum: usize) -> Option<Option<String>> {
        match value {
            Value::Null => Some(None),
            Value::String(_) => self.bounded_text(value, minimum, maximum).map(Some),
            Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_) => self.refuse("string | null"),
        }
    }

    /// A text of at least one unit that names something the engine then acts on. Half of a character reads as U+FFFD, so a
    /// name with one could stand for another.
    pub(crate) fn name(&mut self, value: Value, maximum: usize) -> Option<String> {
        let name = self.bounded_text(value, 1, maximum)?;
        if name.contains(char::REPLACEMENT_CHARACTER) {
            return self.refuse("a name without U+FFFD, which is also what half of a character reads as");
        }
        Some(name)
    }

    /// The same, in a member that may be null or left out.
    pub(crate) fn loose_name(&mut self, value: Value, maximum: usize) -> Option<Option<String>> {
        match value {
            Value::Null => Some(None),
            Value::String(_) => self.name(value, maximum).map(Some),
            Value::Bool(_) | Value::Number(_) | Value::Array(_) | Value::Object(_) => {
                self.refuse("string | null | undefined")
            }
        }
    }

    /// A text of at least one unit that is only read, in a member that may be left out.
    pub(crate) fn optional_text(&mut self, value: Value, maximum: usize) -> Option<String> {
        if value.is_string() {
            return self.bounded_text(value, 1, maximum);
        }
        self.refuse("string | undefined")
    }

    /// A whole number of the range. All that is wrong with another one is told.
    pub(crate) fn whole_within(&mut self, value: &Value, range: RangeInclusive<u32>) -> Option<u32> {
        let number = self.number(value)?;
        let (least, greatest) = (*range.start(), *range.end());
        if number.fract() != 0.0 {
            self.note("Expected an integer".to_owned());
        }
        if number < f64::from(least) {
            return self.refuse(&format!("a value greater than or equal to {least}"));
        }
        if number > f64::from(greatest) {
            return self.refuse(&format!("a value less than or equal to {greatest}"));
        }
        range.into_iter().find(|whole| f64::from(*whole) == number)
    }

    /// JSON may write a number that no double holds.
    pub(crate) fn number(&mut self, value: &Value) -> Option<f64> {
        match infinity_of(value).or_else(|| value.as_f64()) {
            Some(number) => Some(number),
            None => self.refuse("number"),
        }
    }

    fn at<T>(&mut self, step: Step, read: impl FnOnce(&mut Self) -> T) -> T {
        self.path.push(step);
        let value = read(self);
        self.path.pop();
        value
    }
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::json_input::from_str;

    use super::*;

    #[test]
    fn a_number_that_no_double_holds_is_past_every_bound_on_its_side() {
        let told = |number: &str| {
            let mut reader = Reader::default();
            let read = reader.whole_within(&from_str(number).unwrap(), 1..=100);
            let issues = reader.finish(read).unwrap_err();
            issues.into_iter().map(|issue| issue.message).collect::<Vec<_>>()
        };
        let past = |bound: &str| ["Expected an integer".to_owned(), format!("Expected a value {bound}")];
        assert_eq!(told("1e999"), past("less than or equal to 100"));
        assert_eq!(told("-1e999"), past("greater than or equal to 1"));
    }

    #[test]
    fn a_refusal_tells_little_more_than_an_answer_holds() {
        let mut reader = Reader::default();
        let mut members = Map::from_iter([("harness".to_owned(), Value::from(vec![0; 300_000]))]);
        let read = reader.member(&mut members, "harness", |reader, value| {
            reader.list(value, 100, Reader::text)
        });
        let issues = reader.finish(read).unwrap_err();
        let bytes = serde_json::to_vec(&issues).unwrap().len();
        assert!(
            (MAXIMUM_BODY_BYTES..MAXIMUM_BODY_BYTES + 100).contains(&bytes),
            "{bytes}"
        );
    }
}
