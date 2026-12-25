//! A word of a closed list of the domain, which the wire spells alike.

use std::any::type_name;
use std::borrow::Cow;

use ai_usage_domain::vocabulary::Vocabulary;
use serde::{Serialize, Serializer};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

/// The description names it as the domain does, and lists its words.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Word<V>(pub V);

impl<V: Vocabulary> Serialize for Word<V> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0.text())
    }
}

impl<V: Vocabulary> PartialSchema for Word<V> {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::String)
            .enum_values(Some(V::ALL.iter().map(|word| word.text())))
            .into()
    }
}

impl<V: Vocabulary> ToSchema for Word<V> {
    fn name() -> Cow<'static, str> {
        let path = type_name::<V>();
        path.rsplit("::").next().unwrap_or(path).into()
    }
}
