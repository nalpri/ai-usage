//! A stored row, or an object of a stored JSON text, judged by the rules of its members.
//!
//! A member that breaks its rule gives `None`, and so does the whole that needs it: nothing is taken of a record that is
//! only half sound.

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::{from_str, is_out_of_range};
use ai_usage_domain::quota::instant::instant_ms_in;
use ai_usage_domain::text::{is_longer, trimmed};
use ai_usage_domain::vocabulary::Vocabulary;
use jiff::tz::TimeZone;
use rusqlite::Row;
use rusqlite::types::ValueRef;
use serde_json::{Map, Value};

/// The largest whole number that JavaScript tells from the next one.
pub(super) const LARGEST_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy)]
pub(super) struct Record<'a> {
    members: &'a Map<String, Value>,
    /// The one of this machine, for a time that names no offset.
    zone: &'a TimeZone,
}

/// The columns of a row by their names. Of two with one name, the last one counts.
pub(super) fn columns(row: &Row<'_>) -> Result<Map<String, Value>, rusqlite::Error> {
    let statement = row.as_ref();
    let mut columns = Map::new();
    for index in 0..statement.column_count() {
        let value = match row.get_ref(index)? {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(number) => Value::from(number),
            ValueRef::Real(number) => Value::from(number),
            ValueRef::Text(text) => Value::from(String::from_utf8_lossy(text)),
            // No rule takes an object without members.
            ValueRef::Blob(_) => Value::Object(Map::new()),
        };
        columns.insert(statement.column_name(index)?.to_owned(), value);
    }
    Ok(columns)
}

impl<'a> Record<'a> {
    pub(super) const fn of(members: &'a Map<String, Value>, zone: &'a TimeZone) -> Self {
        Self { members, zone }
    }

    /// An object with no other members than these.
    pub(super) fn exact(self, value: &'a Value, names: &[&str]) -> Option<Self> {
        let members = object(value)?;
        members
            .keys()
            .all(|name| names.contains(&name.as_str()))
            .then_some(Self { members, ..self })
    }

    /// An object with all these members and no other ones.
    pub(super) fn whole(self, value: &'a Value, names: &[&str]) -> Option<Self> {
        self.exact(value, names)
            .filter(|record| record.members.len() == names.len())
    }

    /// An object that may have other members than those that are read.
    pub(super) fn within(self, value: &'a Value) -> Option<Self> {
        object(value).map(|members| Self { members, ..self })
    }

    pub(super) fn get(self, name: &str) -> &'a Value {
        self.members.get(name).unwrap_or(&Value::Null)
    }

    pub(super) fn is_null(self, name: &str) -> bool {
        self.get(name).is_null()
    }

    /// A member that may be null, or not be there.
    pub(super) fn maybe<T>(self, name: &str, read: impl FnOnce(Self, &str) -> Option<T>) -> Option<Option<T>> {
        if self.is_null(name) {
            return Some(None);
        }
        read(self, name).map(Some)
    }

    /// A text that may be empty.
    pub(super) fn text(self, name: &str, most: usize) -> Option<String> {
        text_within(self.get(name), most).map(str::to_owned)
    }

    pub(super) fn maybe_text(self, name: &str, most: usize) -> Option<Option<String>> {
        self.maybe(name, |record, name| record.text(name, most))
    }

    /// A text that says something.
    pub(super) fn named(self, name: &str, most: usize) -> Option<String> {
        self.text(name, most).filter(|text| !trimmed(text).is_empty())
    }

    pub(super) fn maybe_named(self, name: &str, most: usize) -> Option<Option<String>> {
        self.maybe(name, |record, name| record.named(name, most))
    }

    pub(super) fn word<T: Vocabulary>(self, name: &str) -> Option<T> {
        T::from_text(self.get(name).as_str()?)
    }

    pub(super) fn instant(self, name: &str) -> Option<Instant> {
        Instant::from_ms(instant_ms_in(self.get(name).as_str()?, self.zone)?)
    }

    /// Zero or more.
    pub(super) fn count(self, name: &str) -> Option<u64> {
        count_of(self.get(name))
    }

    /// One or more.
    pub(super) fn positive(self, name: &str) -> Option<u64> {
        self.count(name).filter(|count| *count > 0)
    }

    pub(super) fn flag(self, name: &str) -> Option<bool> {
        self.get(name).as_bool()
    }

    /// What a column holds for yes or no.
    pub(super) fn bit(self, name: &str) -> Option<bool> {
        match self.count(name)? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }

    /// Whether a column that may be null holds a one.
    pub(super) fn is_one(self, name: &str) -> Option<bool> {
        let value = self.get(name);
        (!value.is_null()).then(|| count_of(value) == Some(1))
    }

    pub(super) fn list(self, name: &str, most: usize) -> Option<&'a [Value]> {
        let entries = self.get(name).as_array()?;
        (entries.len() <= most).then_some(entries)
    }

    /// The value of a stored JSON text. The text `null` is one that no version writes.
    pub(super) fn json(self, name: &str) -> Option<Value> {
        from_str::<Value>(self.get(name).as_str()?)
            .ok()
            .filter(|value| !value.is_null())
    }
}

/// An object, and not what stands for a number out of range.
pub(super) fn object(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

pub(super) fn text_within(value: &Value, most: usize) -> Option<&str> {
    value.as_str().filter(|text| !is_longer(text, most))
}

/// A whole number, however it is written: `2`, `2.0` and `2e0` are one.
pub(super) fn count_of(value: &Value) -> Option<u64> {
    let number = value.as_f64()?;
    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a whole number within the exact doubles"
    )]
    (number.fract() == 0.0 && (0.0..=LARGEST_INTEGER as f64).contains(&number)).then_some(number as u64)
}
