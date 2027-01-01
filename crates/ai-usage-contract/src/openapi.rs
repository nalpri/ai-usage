//! The OpenAPI description of the operations, made from their types.

use std::collections::BTreeMap;

use utoipa::ToSchema;
use utoipa::openapi::path::{HttpMethod, Operation as Described, OperationBuilder, PathItem, PathsBuilder};
use utoipa::openapi::request_body::RequestBodyBuilder;
use utoipa::openapi::schema::{AdditionalProperties, ComponentsBuilder, Discriminator, ObjectBuilder, OneOfBuilder};
use utoipa::openapi::{
    Content, InfoBuilder, OpenApi, OpenApiBuilder, Ref, RefOr, Required, Response, ResponseBuilder, Schema,
};

use crate::operation::{Operation, path_of};
use crate::refusal::{Code, LISTENER};
use crate::request::Issue;

/// Its major number changes when a page written for an earlier description could no longer use this one.
const VERSION: &str = "2.0.0";

/// Where the description is served.
pub const PATH: &str = "/api/v1/openapi.json";

const JSON: &str = "application/json";

/// Describes every operation.
pub fn document() -> OpenApi {
    let mut description = Description::default();
    macro_rules! describe {
        ($($namespace:ident :: $operation:ident),+ $(,)?) => {
            $(description.add::<crate::$namespace::$operation>();)+
        };
    }
    crate::for_each_operation!(describe);
    description.build()
}

#[derive(Default)]
struct Description {
    operations: Vec<(String, Described)>,
    schemas: BTreeMap<String, RefOr<Schema>>,
}

impl Description {
    fn add<O: Operation>(&mut self) {
        self.add_schemas::<O::Request>();
        self.add_schemas::<O::Answer>();
        let (issue, schema) = Issue::described();
        self.schemas.insert(issue, schema);

        let mut refusals: BTreeMap<u16, Vec<Code>> = LISTENER
            .iter()
            .map(|(status, codes)| (*status, codes.to_vec()))
            .collect();
        for (family, status) in O::FAMILIES {
            let codes = refusals.entry(*status).or_default();
            if !codes.contains(&Code::Family(*family)) {
                codes.push(Code::Family(*family));
            }
        }
        for code in refusals.values().flatten() {
            self.schemas.insert(code.schema_name(), code.schema());
        }

        let mut operation = OperationBuilder::new()
            .operation_id(Some(O::ID))
            .summary(Some(O::SUMMARY))
            .request_body(Some(
                RequestBodyBuilder::new()
                    .content(JSON, Content::new(Some(reference_to::<O::Request>())))
                    .required(Some(Required::True))
                    .build(),
            ))
            .response(
                "200",
                ResponseBuilder::new()
                    .description("The answer.")
                    .content(JSON, Content::new(Some(reference_to::<O::Answer>()))),
            );
        for (status, codes) in &refusals {
            let is_of_listener = LISTENER.contains(&(*status, codes));
            let response: RefOr<Response> = if is_of_listener {
                Ref::from_response_name(listener_response_name(*status)).into()
            } else {
                refused_with(codes).into()
            };
            operation = operation.response(status.to_string(), response);
        }
        self.operations.push((path_of::<O>(), operation.build()));
    }

    fn add_schemas<T: ToSchema>(&mut self) {
        let mut schemas = vec![(T::name().into_owned(), T::schema())];
        T::schemas(&mut schemas);
        self.schemas.extend(schemas);
    }

    fn build(self) -> OpenApi {
        let paths = self
            .operations
            .into_iter()
            .fold(PathsBuilder::new(), |paths, (path, operation)| {
                paths.path(path, PathItem::new(HttpMethod::Post, operation))
            });
        OpenApiBuilder::new()
            .info(
                InfoBuilder::new()
                    .title("AI Usage web API")
                    .description(Some(
                        "What the pages of the application ask its own server, on the loopback. It is not meant for other \
                         programs. A demo has the operations of the tasks, which are made up: each other path answers 404 \
                         without a body.",
                    ))
                    .version(VERSION),
            )
            .paths(paths)
            .components(Some(
                ComponentsBuilder::new()
                    .schemas_from_iter(self.schemas)
                    .responses_from_iter(
                        LISTENER
                            .iter()
                            .map(|(status, codes)| (listener_response_name(*status), refused_with(codes))),
                    )
                    .build(),
            ))
            .build()
    }
}

fn reference_to<T: ToSchema>() -> RefOr<Schema> {
    Ref::from_schema_name(T::name()).into()
}

/// What the listener answers with a status, for the operations that add nothing to it.
fn listener_response_name(status: u16) -> String {
    format!("Refused{status}")
}

fn refused_with(codes: &[Code]) -> Response {
    ResponseBuilder::new()
        .description("Refused.")
        .content(JSON, Content::new(Some(envelope_of(codes))))
        .build()
}

/// `{"error": ...}`, told apart by the code.
fn envelope_of(codes: &[Code]) -> Schema {
    let error = codes
        .iter()
        .fold(OneOfBuilder::new(), |variants, code| {
            variants.item(Ref::from_schema_name(code.schema_name()))
        })
        .discriminator(Some(Discriminator::with_mapping(
            "code",
            codes
                .iter()
                .map(|code| (code.as_str(), format!("#/components/schemas/{}", code.schema_name()))),
        )));
    ObjectBuilder::new()
        .additional_properties(Some(AdditionalProperties::FreeForm(false)))
        .required("error")
        .property("error", error)
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two types of one name would silently share one schema.
    #[test]
    fn a_schema_name_stands_for_one_type() {
        let mut described: BTreeMap<String, RefOr<Schema>> = BTreeMap::new();
        let mut check = |schemas: Vec<(String, RefOr<Schema>)>| {
            for (name, schema) in schemas {
                let known = described.entry(name.clone()).or_insert_with(|| schema.clone());
                assert!(*known == schema, "two types are named {name}");
            }
        };
        macro_rules! collect {
            ($($namespace:ident :: $operation:ident),+ $(,)?) => {
                $(
                    let mut schemas = vec![
                        (<crate::$namespace::$operation as Operation>::Request::name().into_owned(),
                            <<crate::$namespace::$operation as Operation>::Request as utoipa::PartialSchema>::schema()),
                        (<crate::$namespace::$operation as Operation>::Answer::name().into_owned(),
                            <<crate::$namespace::$operation as Operation>::Answer as utoipa::PartialSchema>::schema()),
                    ];
                    <crate::$namespace::$operation as Operation>::Request::schemas(&mut schemas);
                    <crate::$namespace::$operation as Operation>::Answer::schemas(&mut schemas);
                    check(schemas);
                )+
            };
        }
        crate::for_each_operation!(collect);
        assert!(!described.is_empty());
    }

    #[test]
    fn operations_have_one_identity_each() {
        let document = document();
        let mut ids: Vec<_> = document
            .paths
            .paths
            .values()
            .filter_map(|item| item.post.as_ref()?.operation_id.clone())
            .collect();
        assert_eq!(ids.len(), document.paths.paths.len());
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), document.paths.paths.len());
    }
}
