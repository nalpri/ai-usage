//! A choice between types that one member of theirs tells apart, and a member with one value.

use serde::{Serialize, Serializer};
use utoipa::openapi::schema::{ObjectBuilder, Type};
use utoipa::openapi::{RefOr, Schema};
use utoipa::{PartialSchema, ToSchema};

/// Declares the choice: the name of the member, and the type for its values, each of which is of one type.
macro_rules! choice {
    ($(#[$attribute:meta])* $name:ident by $tag:literal {
        $($($value:literal)|+ => $variant:ident($type:ty)),+ $(,)?
    }) => {
        $(#[$attribute])*
        #[derive(Clone, Debug, PartialEq, serde::Serialize)]
        #[serde(untagged)]
        pub enum $name {
            $($variant($type)),+
        }

        impl utoipa::PartialSchema for $name {
            fn schema() -> utoipa::openapi::RefOr<utoipa::openapi::Schema> {
                use utoipa::ToSchema as _;
                let variants = [$((&[$($value),+][..], <$type>::name())),+];
                let mapping = variants.iter().flat_map(|(values, name)| {
                    values.iter().map(move |value| (*value, format!("#/components/schemas/{name}")))
                });
                variants
                    .iter()
                    .fold(utoipa::openapi::schema::OneOfBuilder::new(), |choices, (_, name)| {
                        choices.item(utoipa::openapi::Ref::from_schema_name(name.as_ref()))
                    })
                    .discriminator(Some(utoipa::openapi::schema::Discriminator::with_mapping($tag, mapping)))
                    .into()
            }
        }

        impl utoipa::ToSchema for $name {
            fn schemas(schemas: &mut Vec<(String, utoipa::openapi::RefOr<utoipa::openapi::Schema>)>) {
                use utoipa::PartialSchema as _;
                $(
                    schemas.push((<$type>::name().into_owned(), <$type>::schema()));
                    <$type>::schemas(schemas);
                )+
            }
        }
    };
}
pub(crate) use choice;

/// A member that has one value, which tells the type of the object.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Is<const VALUE: bool>;

impl<const VALUE: bool> Serialize for Is<VALUE> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bool(VALUE)
    }
}

impl<const VALUE: bool> PartialSchema for Is<VALUE> {
    fn schema() -> RefOr<Schema> {
        ObjectBuilder::new()
            .schema_type(Type::Boolean)
            .enum_values(Some([VALUE]))
            .into()
    }
}

impl<const VALUE: bool> ToSchema for Is<VALUE> {}
