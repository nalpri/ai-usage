//! A value from the wire together with where it stands, so that a refusal says which one is wrong and never repeats it.

use std::borrow::Cow;
use std::fmt;
use std::io;

use ai_usage_domain::json_input::is_out_of_range;
use serde::Serialize;
use serde_json::{Map, Value};

use crate::error::ContractError;
use crate::javascript::{is_space, units, whole};
use crate::vocabulary::Word;

/// What was expected at a place, such as `sources.0.label`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Fault {
    path: String,
    expected: Cow<'static, str>,
}

impl fmt::Display for Fault {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = if self.path.is_empty() { "(root)" } else { &self.path };
        write!(formatter, "{path} {}", self.expected)
    }
}

pub(crate) type Read<T> = Result<T, Fault>;

#[derive(Clone, Debug)]
pub(crate) struct Field<'a> {
    path: String,
    value: &'a Value,
}

impl<'a> Field<'a> {
    pub(crate) fn root(value: &'a Value) -> Self {
        Self {
            path: String::new(),
            value,
        }
    }

    pub(crate) fn value(&self) -> &'a Value {
        self.value
    }

    pub(crate) fn refused<T>(&self, expected: impl Into<Cow<'static, str>>) -> Read<T> {
        Err(Fault {
            path: self.path.clone(),
            expected: expected.into(),
        })
    }

    /// The members of an object that has none beside `names`.
    pub(crate) fn members(&self, names: &[&str]) -> Read<Members<'a>> {
        let members = self.any_members()?;
        match members.members.keys().find(|name| !names.contains(&name.as_str())) {
            Some(name) => Err(Fault {
                path: members.path_of(name),
                expected: "Expected no such member".into(),
            }),
            None => Ok(members),
        }
    }

    /// The members of an object that may have more than the ones that are read.
    pub(crate) fn any_members(&self) -> Read<Members<'a>> {
        match object_of(self.value) {
            Some(members) => Ok(Members {
                path: self.path.clone(),
                members,
            }),
            None => self.refused("Expected an object"),
        }
    }

    pub(crate) fn items(&self, maximum: usize) -> Read<Vec<Self>> {
        let Some(items) = self.value.as_array() else {
            return self.refused("Expected a list");
        };
        if items.len() > maximum {
            return self.refused(format!("Expected at most {maximum} entries"));
        }
        let place = |(index, value): (usize, &'a Value)| Self {
            path: join(&self.path, &index.to_string()),
            value,
        };
        Ok(items.iter().enumerate().map(place).collect())
    }

    pub(crate) fn text(&self) -> Read<&'a str> {
        match self.value.as_str() {
            Some(text) => Ok(text),
            None => self.refused("Expected a text"),
        }
    }
}

/// The members of an object. The object that stands for a number out of range is a number.
fn object_of(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

fn join(path: &str, name: &str) -> String {
    if path.is_empty() {
        name.to_owned()
    } else {
        format!("{path}.{name}")
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Members<'a> {
    path: String,
    members: &'a Map<String, Value>,
}

impl<'a> Members<'a> {
    fn path_of(&self, name: &str) -> String {
        join(&self.path, name)
    }

    fn field(&self, name: &str) -> Option<Field<'a>> {
        let value = self.members.get(name)?;
        Some(Field {
            path: self.path_of(name),
            value,
        })
    }

    pub(crate) fn refused<T>(&self, name: &str, expected: impl Into<Cow<'static, str>>) -> Read<T> {
        Err(Fault {
            path: self.path_of(name),
            expected: expected.into(),
        })
    }

    pub(crate) fn required<T>(&self, name: &str, read: impl FnOnce(&Field<'a>) -> Read<T>) -> Read<T> {
        match self.field(name) {
            Some(field) => read(&field),
            None => self.refused(name, "Missing"),
        }
    }

    /// A member that may be absent, and that is not `null` when it is there.
    pub(crate) fn optional<T>(&self, name: &str, read: impl FnOnce(&Field<'a>) -> Read<T>) -> Read<Option<T>> {
        self.field(name).map(|field| read(&field)).transpose()
    }

    /// A member that is there, and may be `null`.
    pub(crate) fn nullable<T>(&self, name: &str, read: impl FnOnce(&Field<'a>) -> Read<T>) -> Read<Option<T>> {
        self.required(name, |field| {
            if field.value.is_null() {
                Ok(None)
            } else {
                read(field).map(Some)
            }
        })
    }

    /// A member that may be absent or `null`.
    pub(crate) fn loose<T>(&self, name: &str, read: impl FnOnce(&Field<'a>) -> Read<T>) -> Read<Option<T>> {
        match self.field(name) {
            Some(field) if !field.value.is_null() => read(&field).map(Some),
            _ => Ok(None),
        }
    }

    /// The member that says what the object is.
    pub(crate) fn is(&self, name: &str, word: &'static str) -> Read<()> {
        self.required(name, |field| {
            if field.value.as_str() == Some(word) {
                Ok(())
            } else {
                field.refused(format!("Expected {word}"))
            }
        })
    }
}

/// Refuses at `name` unless the document holds together there.
pub(crate) fn hold(
    members: &Members<'_>,
    name: &str,
    is_coherent: bool,
    expected: impl Into<Cow<'static, str>>,
) -> Read<()> {
    if is_coherent {
        Ok(())
    } else {
        members.refused(name, expected)
    }
}

/// A text that is not empty, of at most `maximum` bytes.
pub(crate) fn text(maximum: usize) -> impl Fn(&Field<'_>) -> Read<String> {
    move |field| {
        let text = field.text()?;
        if text.is_empty() || text.len() > maximum {
            return field.refused(format!("Expected a text of 1 to {maximum} bytes"));
        }
        Ok(text.to_owned())
    }
}

/// A text with something else than spaces, of at most `maximum` UTF-16 units.
pub(crate) fn written(maximum: usize) -> impl Fn(&Field<'_>) -> Read<String> {
    move |field| {
        let text = field.text()?;
        if text.chars().all(is_space) || units(text) > maximum {
            return field.refused(format!("Expected a written text of at most {maximum} characters"));
        }
        Ok(text.to_owned())
    }
}

/// A text that is not empty, of at most `maximum` UTF-16 units.
pub(crate) fn phrase(maximum: usize) -> impl Fn(&Field<'_>) -> Read<String> {
    move |field| {
        let text = field.text()?;
        if text.is_empty() || units(text) > maximum {
            return field.refused(format!("Expected a text of 1 to {maximum} characters"));
        }
        Ok(text.to_owned())
    }
}

pub(crate) fn word<T: Word>(field: &Field<'_>) -> Read<T> {
    match T::from_text(field.text()?) {
        Some(word) => Ok(word),
        None => field.refused("Expected a known word"),
    }
}

/// An identifier with a shape of its own.
pub(crate) trait Shaped: Sized {
    const EXPECTED: &'static str;

    fn from_text(text: &str) -> Option<Self>;
}

pub(crate) fn shaped<T: Shaped>(field: &Field<'_>) -> Read<T> {
    match T::from_text(field.text()?) {
        Some(shaped) => Ok(shaped),
        None => field.refused(T::EXPECTED),
    }
}

/// A whole number between two others.
pub(crate) fn count(minimum: u64, maximum: u64) -> impl Fn(&Field<'_>) -> Read<u64> {
    move |field| {
        let whole = field.value.as_number().and_then(whole);
        match whole {
            Some(whole) if (minimum..=maximum).contains(&whole) => Ok(whole),
            _ => field.refused(format!("Expected a whole number from {minimum} to {maximum}")),
        }
    }
}

pub(crate) fn flag(field: &Field<'_>) -> Read<bool> {
    match field.value.as_bool() {
        Some(flag) => Ok(flag),
        None => field.refused("Expected true or false"),
    }
}

/// An object this protocol carries and does not read.
pub(crate) fn object(field: &Field<'_>) -> Read<Map<String, Value>> {
    match object_of(field.value) {
        Some(object) => Ok(object.clone()),
        None => field.refused("Expected an object"),
    }
}

pub(crate) fn list(field: &Field<'_>) -> Read<Vec<Value>> {
    match field.value.as_array() {
        Some(list) => Ok(list.clone()),
        None => field.refused("Expected a list"),
    }
}

/// At most `maximum` entries, each read the same way.
pub(crate) fn each<'a, T>(
    maximum: usize,
    read: impl Fn(&Field<'a>) -> Read<T>,
) -> impl FnOnce(&Field<'a>) -> Read<Vec<T>> {
    move |field| field.items(maximum)?.iter().map(read).collect()
}

/// Refuses a document that JSON would write in more than `maximum` bytes.
pub(crate) fn within_size(value: &Value, maximum: usize, subject: &str) -> Result<(), ContractError> {
    if size_of(value) <= maximum {
        Ok(())
    } else {
        Err(ContractError::invalid(format!("{subject} exceeds its byte limit.")))
    }
}

/// How many bytes the JSON of a value takes, without writing it anywhere.
pub(crate) fn size_of(value: &impl Serialize) -> usize {
    struct Counter(usize);

    impl io::Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 = self.0.saturating_add(bytes.len());
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    let mut counter = Counter(0);
    match serde_json::to_writer(&mut counter, value) {
        Ok(()) => counter.0,
        // A value that has no JSON has no size that fits.
        Err(_) => usize::MAX,
    }
}

/// Reads a document. `subject` names it in the refusal.
pub(crate) fn read<'a, T>(
    value: &'a Value,
    subject: &str,
    read: impl FnOnce(&Field<'a>) -> Read<T>,
) -> Result<T, ContractError> {
    read(&Field::root(value)).map_err(|fault| ContractError::within(subject, &fault))
}
