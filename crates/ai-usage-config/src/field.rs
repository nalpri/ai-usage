//! A value of a configuration file together with where it stands, so that a refusal can say which one is wrong.

use ai_usage_domain::json_input::is_out_of_range;
use serde_json::{Map, Value};

/// Where the first value that cannot be used stands, such as `github.accounts[0].owner`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct InvalidField(pub(crate) String);

pub(crate) type Parsed<T> = Result<T, InvalidField>;

const LONGEST_SHOWN_NAME: usize = 40;

/// The place of a member below `path`, for a name that the operator chose or misspelt. Such a name may be an address with
/// a password in it, and may hold a line break. Only a short one of the letters and signs of a setting is repeated. Any
/// other is told by its position in its object, such as `github.hostAliases[2]`.
pub(crate) fn shown(path: &str, name: &str, position: usize) -> String {
    let is_plain = |byte: u8| byte.is_ascii_alphabetic() || matches!(byte, b'-' | b'_' | b'.' | b'$');
    if name.is_empty() || name.len() > LONGEST_SHOWN_NAME || !name.bytes().all(is_plain) {
        format!("{path}[{position}]")
    } else {
        below(path, name)
    }
}

/// The place of a member whose name this version knows.
pub(crate) fn below(path: &str, name: &str) -> String {
    if path.is_empty() {
        name.to_owned()
    } else {
        format!("{path}.{name}")
    }
}

/// The members of an object. The object that stands for a number out of range is a number.
pub(crate) fn object_of(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

#[derive(Clone, Debug)]
pub(crate) struct Field<'a> {
    path: String,
    value: &'a Value,
}

impl<'a> Field<'a> {
    pub(crate) fn new(path: impl Into<String>, value: &'a Value) -> Self {
        Self {
            path: path.into(),
            value,
        }
    }

    pub(crate) fn refused<T>(&self) -> Parsed<T> {
        Err(InvalidField(self.path.clone()))
    }

    fn some<T>(&self, value: Option<T>) -> Parsed<T> {
        value.map_or_else(|| self.refused(), Ok)
    }

    pub(crate) fn members(&self) -> Parsed<Members<'a>> {
        let members = self.some(object_of(self.value))?;
        Ok(Members {
            path: self.path.clone(),
            members,
        })
    }

    pub(crate) fn items(&self) -> Parsed<Vec<Field<'a>>> {
        let items = self.some(self.value.as_array())?;
        Ok(items
            .iter()
            .enumerate()
            .map(|(index, value)| Field::new(format!("{}[{index}]", self.path), value))
            .collect())
    }

    /// The items of a list that holds at most `maximum` of them.
    pub(crate) fn items_up_to(&self, maximum: usize) -> Parsed<Vec<Field<'a>>> {
        let items = self.items()?;
        if items.len() > maximum {
            self.refused()
        } else {
            Ok(items)
        }
    }

    pub(crate) fn list(&self) -> Parsed<&'a [Value]> {
        self.some(self.value.as_array().map(Vec::as_slice))
    }

    pub(crate) fn text(&self) -> Parsed<&'a str> {
        self.some(self.value.as_str())
    }

    pub(crate) fn text_that(&self, is_accepted: impl FnOnce(&str) -> bool) -> Parsed<String> {
        let text = self.text()?;
        if is_accepted(text) {
            Ok(text.to_owned())
        } else {
            self.refused()
        }
    }

    pub(crate) fn texts(&self) -> Parsed<Vec<String>> {
        self.items()?
            .iter()
            .map(|item| item.text().map(str::to_owned))
            .collect()
    }

    pub(crate) fn flag(&self) -> Parsed<bool> {
        self.some(self.value.as_bool())
    }

    pub(crate) fn number(&self) -> Parsed<f64> {
        self.some(self.value.as_f64())
    }
}

/// The members of an object, which starts at `path`. The document itself starts nowhere.
#[derive(Clone, Debug)]
pub(crate) struct Members<'a> {
    path: String,
    members: &'a Map<String, Value>,
}

impl<'a> Members<'a> {
    pub(crate) fn of_document(members: &'a Map<String, Value>) -> Self {
        Self {
            path: String::new(),
            members,
        }
    }

    pub(crate) fn optional(&self, name: &str) -> Option<Field<'a>> {
        let value = self.members.get(name)?;
        Some(Field::new(below(&self.path, name), value))
    }

    pub(crate) fn required(&self, name: &str) -> Parsed<Field<'a>> {
        self.optional(name).ok_or_else(|| InvalidField(below(&self.path, name)))
    }

    pub(crate) fn entries(&self) -> impl Iterator<Item = (&'a str, Field<'a>)> {
        self.members.iter().enumerate().map(|(position, (name, value))| {
            let field = Field::new(shown(&self.path, name, position), value);
            (name.as_str(), field)
        })
    }

    /// Fails at the first member that is none of `names`.
    pub(crate) fn only(&self, names: &[&str]) -> Parsed<()> {
        let mut members = self.members.keys().enumerate();
        match members.find(|(_, name)| !names.contains(&name.as_str())) {
            Some((position, name)) => Err(InvalidField(shown(&self.path, name, position))),
            None => Ok(()),
        }
    }

    pub(crate) fn len(&self) -> usize {
        self.members.len()
    }
}

/// Reads a member when it is there.
pub(crate) fn read<'a, T>(field: Option<Field<'a>>, parse: impl FnOnce(&Field<'a>) -> Parsed<T>) -> Parsed<Option<T>> {
    field.map(|field| parse(&field)).transpose()
}
