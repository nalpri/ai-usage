//! The bounds that the description states for the texts and the lists of an answer. The client refuses an answer past one of
//! them, so the server has to know first. What else the description says holds by the types of the answer.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{Map, Value, to_value};
use utoipa::ToSchema;
use utoipa::openapi::schema::{Array, ArrayItems, Object, OneOf, SchemaType, Type};
use utoipa::openapi::{Ref, RefOr, Schema};

/// Why an answer cannot be sent. It names the member and never holds its text.
#[derive(Debug, thiserror::Error)]
pub enum Unbound {
    #[error("{member} has {length} {unit}, and the contract allows {allowed}")]
    Member {
        /// From the answer: `.rows[3].title`.
        member: String,
        length: usize,
        unit: &'static str,
        allowed: String,
    },
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

/// Looks at every text and every list of an answer. A text is counted in UTF-16 units, so none that passes has more
/// characters than the client allows.
pub fn check<T: Serialize + ToSchema>(answer: &T) -> Result<(), Unbound> {
    let mut schemas = Vec::new();
    T::schemas(&mut schemas);
    let described = Described(schemas.into_iter().collect());
    described.value(&to_value(answer)?, &T::schema())
}

struct Described(BTreeMap<String, RefOr<Schema>>);

impl Described {
    fn value(&self, value: &Value, schema: &RefOr<Schema>) -> Result<(), Unbound> {
        match (self.resolved(schema), value) {
            (Some(Schema::Object(object)), Value::Object(members)) => self.members(members, object),
            (Some(Schema::Object(object)), Value::String(text)) => within(
                text.encode_utf16().count(),
                "units",
                object.min_length,
                object.max_length,
            ),
            (Some(Schema::Array(list)), Value::Array(items)) => self.items(items, list),
            (Some(Schema::OneOf(choice)), _) => match self.chosen(choice, value) {
                Some(variant) => self.value(value, variant),
                None => Ok(()),
            },
            _ => Ok(()),
        }
    }

    fn resolved<'schema>(&'schema self, schema: &'schema RefOr<Schema>) -> Option<&'schema Schema> {
        match schema {
            RefOr::T(schema) => Some(schema),
            RefOr::Ref(reference) => self.resolved(self.0.get(name_of(reference))?),
        }
    }

    fn members(&self, members: &Map<String, Value>, object: &Object) -> Result<(), Unbound> {
        for (name, value) in members {
            if let Some(schema) = object.properties.get(name) {
                self.value(value, schema)
                    .map_err(|unbound| unbound.within(&format!(".{name}")))?;
            }
        }
        Ok(())
    }

    fn items(&self, items: &[Value], list: &Array) -> Result<(), Unbound> {
        within(items.len(), "items", list.min_items, list.max_items)?;
        let ArrayItems::RefOrSchema(schema) = &list.items else {
            return Ok(());
        };
        for (at, item) in items.iter().enumerate() {
            self.value(item, schema)
                .map_err(|unbound| unbound.within(&format!("[{at}]")))?;
        }
        Ok(())
    }

    /// The one that the value of the tag names, which is a word or a boolean. A choice without a tag is a type or null.
    fn chosen<'schema>(&'schema self, choice: &'schema OneOf, value: &Value) -> Option<&'schema RefOr<Schema>> {
        if let Some(discriminator) = &choice.discriminator {
            let tag = match value.get(&discriminator.property_name)? {
                Value::String(word) => word.as_str(),
                Value::Bool(true) => "true",
                Value::Bool(false) => "false",
                Value::Null | Value::Number(_) | Value::Array(_) | Value::Object(_) => return None,
            };
            let named = discriminator.mapping.get(tag)?;
            let is_named =
                |variant: &&RefOr<Schema>| matches!(variant, RefOr::Ref(variant) if variant.ref_location == *named);
            return choice.items.iter().find(is_named);
        }
        let is_null = |schema: &RefOr<Schema>| matches!(self.resolved(schema), Some(Schema::Object(object)) if object.schema_type == SchemaType::Type(Type::Null));
        choice
            .items
            .iter()
            .find(|variant| !value.is_null() && !is_null(variant))
    }
}

fn name_of(reference: &Ref) -> &str {
    let location = &reference.ref_location;
    location.rsplit('/').next().unwrap_or(location)
}

fn within(length: usize, unit: &'static str, minimum: Option<usize>, maximum: Option<usize>) -> Result<(), Unbound> {
    let (minimum, maximum) = (minimum.unwrap_or(0), maximum.unwrap_or(usize::MAX));
    if (minimum..=maximum).contains(&length) {
        return Ok(());
    }
    Err(Unbound::Member {
        member: String::new(),
        length,
        unit,
        allowed: format!("{minimum} to {maximum}"),
    })
}

impl Unbound {
    fn within(self, place: &str) -> Self {
        match self {
            Self::Member {
                member,
                length,
                unit,
                allowed,
            } => Self::Member {
                member: format!("{place}{member}"),
                length,
                unit,
                allowed,
            },
            Self::Json(error) => Self::Json(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use ai_usage_domain::review::AttemptState;
    use ai_usage_domain::work_reading::RemainderSource;
    use utoipa::openapi::schema::{ArrayBuilder, ObjectBuilder};

    use super::*;
    use crate::choice::Is;
    use crate::word::Word;
    use crate::work_attempts::{
        ReviewRefusal, ReviewRefusalReason, ReviewRefusalTag, ReviewStart, StartedAttempt, StartedReview,
        UnstartedReview,
    };
    use crate::work_threads::{About, MergeConflictLeft, Remainder};

    #[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
    struct Shelf {
        #[schema(min_items = 1, max_items = 2)]
        books: Vec<Book>,
        #[schema(required)]
        last: Option<Book>,
        left: Remainder,
        #[schema(schema_with = names)]
        names: Vec<String>,
    }

    #[derive(Clone, Debug, PartialEq, Serialize, ToSchema)]
    struct Book {
        #[schema(min_length = 1, max_length = 4)]
        title: String,
        #[schema(required, max_length = 3)]
        note: Option<String>,
    }

    fn names() -> Array {
        let name = ObjectBuilder::new().schema_type(Type::String).max_length(Some(2));
        ArrayBuilder::new().items(name).build()
    }

    fn book(title: &str) -> Book {
        Book {
            title: title.to_owned(),
            note: None,
        }
    }

    fn conflict(base: &str) -> Remainder {
        let about = About {
            key: "one".to_owned(),
            observed_at: None,
            source: Word(RemainderSource::Github),
        };
        Remainder::MergeConflict(MergeConflictLeft::new(about, Some(base.to_owned())))
    }

    fn shelf() -> Shelf {
        Shelf {
            books: vec![book("four"), book("é😀b")],
            last: None,
            left: conflict("main"),
            names: vec!["ab".to_owned()],
        }
    }

    #[test]
    fn an_answer_within_its_bounds_is_sent() {
        check(&shelf()).unwrap();
    }

    #[test]
    fn a_member_past_a_bound_is_named_wherever_it_is() {
        let of = |change: &dyn Fn(&mut Shelf)| {
            let mut shelf = shelf();
            change(&mut shelf);
            check(&shelf).unwrap_err().to_string()
        };
        assert_eq!(
            of(&|shelf| shelf.books.clear()),
            ".books has 0 items, and the contract allows 1 to 2"
        );
        assert_eq!(
            of(&|shelf| shelf.books.push(book("one"))),
            ".books has 3 items, and the contract allows 1 to 2"
        );
        assert_eq!(
            of(&|shelf| shelf.books[1].title.clear()),
            ".books[1].title has 0 units, and the contract allows 1 to 4"
        );
        // Two units for one character.
        assert_eq!(
            of(&|shelf| shelf.last = Some(book("abc😀"))),
            ".last.title has 5 units, and the contract allows 1 to 4"
        );
        assert_eq!(
            of(&|shelf| shelf.books[0].note = Some("four".to_owned())),
            ".books[0].note has 4 units, and the contract allows 0 to 3"
        );
        assert_eq!(
            of(&|shelf| shelf.left = conflict(&"a".repeat(641))),
            ".left.baseRef has 641 units, and the contract allows 0 to 640"
        );
        assert_eq!(
            of(&|shelf| shelf.names.push("abc".to_owned())),
            ".names[1] has 3 units, and the contract allows 0 to 2"
        );
    }

    #[test]
    fn a_choice_by_a_boolean_has_the_bounds_of_the_one_it_is() {
        let told = |start: ReviewStart| check(&start).unwrap_err().to_string();
        let attempt = StartedAttempt {
            attempt_id: String::new(),
            reused: false,
            state: Word(AttemptState::Starting),
        };
        assert_eq!(
            told(ReviewStart::Started(StartedReview { data: attempt, ok: Is })),
            ".data.attemptId has 0 units, and the contract allows 1 to 512"
        );
        let error = ReviewRefusal {
            message: "a".repeat(513),
            reason: ReviewRefusalReason::PoolBusy,
            tag: ReviewRefusalTag::Refused,
        };
        assert_eq!(
            told(ReviewStart::Refused(UnstartedReview { error, ok: Is })),
            ".error.message has 513 units, and the contract allows 1 to 512"
        );
    }
}
