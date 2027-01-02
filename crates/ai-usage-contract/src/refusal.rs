//! How a request is refused: `{"error": {"code", "message", "data"}}`, with a status of 400 or more.
//!
//! A client acts on the code. The listener refuses with the codes of [`LISTENER`], whatever the operation. An operation
//! refuses with the [`Family`] members it declares.

use std::borrow::Cow;

use serde::ser::SerializeStruct as _;
use serde::{Serialize, Serializer};
use utoipa::PartialSchema as _;
use utoipa::openapi::schema::{AdditionalProperties, ArrayBuilder, ObjectBuilder, SchemaType, Type};
use utoipa::openapi::{Ref, RefOr, Schema};

use crate::operation::Operation;
use crate::request::Issue;

#[derive(Clone, Debug, PartialEq)]
pub struct Refusal {
    code: Code,
    status: u16,
    message: Cow<'static, str>,
    data: Data,
}

#[derive(Clone, Debug, PartialEq)]
enum Data {
    None,
    Issues(Vec<Issue>),
    Family(FamilyData),
}

/// What an operation says besides its words. What it does not say is left out.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
struct FamilyData {
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<Vec<PlacedIssue>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
}

/// Something wrong with what the client gave, that only the engine could find: its place in there, and never what it is.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct PlacedIssue {
    pub path: String,
    pub reason: String,
}

/// Declares the codes, each with its spelling.
macro_rules! codes {
    ($(#[$documentation:meta])* $name:ident {
        $($(#[$variant_documentation:meta])* $variant:ident = $text:literal),+ $(,)?
    }) => {
        $(#[$documentation])*
        #[derive(Clone, Copy, Debug, Eq, PartialEq)]
        pub enum $name {
            $($(#[$variant_documentation])* $variant),+
        }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }
        }
    };
}

codes!(
    /// Why the listener refuses a request, before or after the operation.
    ListenerCode {
        BadRequest = "BAD_REQUEST",
        CrossOriginRequest = "CrossOriginRequest",
        CsrfRejected = "CsrfRejected",
        InternalServerError = "INTERNAL_SERVER_ERROR",
        InvalidOrigin = "InvalidOrigin",
        MethodNotAllowed = "MethodNotAllowed",
        MissingHost = "MissingHost",
        NotFound = "NotFound",
        RequestTooLarge = "RequestTooLarge",
        ResponseTooLarge = "ResponseTooLarge",
        UntrustedForwardedProtocol = "UntrustedForwardedProtocol",
        UntrustedHost = "UntrustedHost",
    }
);
codes!(
    /// Why an operation refuses. A client has to handle each one the operation declares.
    ///
    /// Two of them are spelled like another one and have a place for more. An answer may only become narrower, so a place
    /// that an operation did not declare from the start needs a family of its own.
    Family {
        Conflict = "Conflict",
        /// A conflict that tells the revision to start from again: [`Refusal::at_revision`].
        ConflictWithRevision = "Conflict",
        EngineUnavailable = "EngineUnavailable",
        Forbidden = "Forbidden",
        ForbiddenDemo = "ForbiddenDemo",
        IncompatibleStore = "IncompatibleStore",
        InvalidInput = "InvalidInput",
        /// An input that the engine read and refused, with what is wrong in it: [`Refusal::with_issues`].
        InvalidInputWithIssues = "InvalidInput",
        RevisionExpired = "RevisionExpired",
        SkillsConflict = "SkillsConflict",
        Unavailable = "Unavailable",
    }
);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Code {
    Listener(ListenerCode),
    Family(Family),
}

impl Code {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Listener(code) => code.as_str(),
            Self::Family(family) => family.as_str(),
        }
    }

    /// The name of its schema in the description.
    pub(crate) fn schema_name(self) -> String {
        let name = match self {
            Self::Listener(ListenerCode::BadRequest) => "BadRequest",
            Self::Listener(ListenerCode::InternalServerError) => "InternalServerError",
            Self::Family(Family::ConflictWithRevision) => "ConflictWithRevision",
            Self::Family(Family::InvalidInputWithIssues) => "InvalidInputWithIssues",
            Self::Listener(_) | Self::Family(_) => self.as_str(),
        };
        format!("{name}Refusal")
    }

    pub(crate) fn schema(self) -> RefOr<Schema> {
        let family_data = |types: SchemaType| {
            ObjectBuilder::new()
                .schema_type(types)
                .additional_properties(Some(AdditionalProperties::FreeForm(false)))
                .property(
                    "reason",
                    ObjectBuilder::new()
                        .schema_type(Type::String)
                        .pattern(Some("^[a-z][a-z0-9-]*$"))
                        .max_length(Some(128)),
                )
        };
        let data = match self {
            // A body that is no JSON has no issue to name.
            Self::Listener(ListenerCode::BadRequest) => ObjectBuilder::new()
                .schema_type(SchemaType::from_iter([Type::Object, Type::Null]))
                .additional_properties(Some(AdditionalProperties::FreeForm(false)))
                .required("issues")
                .property("issues", ArrayBuilder::new().items(Issue::schema_reference())),
            Self::Listener(_) => ObjectBuilder::new().schema_type(Type::Null),
            // The listener says this one too, without data, when it could not run the operation.
            Self::Family(Family::Unavailable) => family_data(SchemaType::from_iter([Type::Object, Type::Null])),
            Self::Family(Family::ConflictWithRevision) => {
                family_data(Type::Object.into()).property("revision", text_within(MAX_REVISION_UNITS))
            }
            Self::Family(Family::InvalidInputWithIssues) => {
                family_data(Type::Object.into()).property("issues", PlacedIssue::described_list())
            }
            Self::Family(_) => family_data(Type::Object.into()),
        };
        // The engine says these two, and what it says is longer.
        let is_of_engine = matches!(
            self,
            Self::Family(Family::ConflictWithRevision | Family::InvalidInputWithIssues)
        );
        let message_units = if is_of_engine {
            MAX_ENGINE_UNITS
        } else {
            MAX_MESSAGE_UNITS
        };
        ObjectBuilder::new()
            .additional_properties(Some(AdditionalProperties::FreeForm(false)))
            .required("code")
            .property(
                "code",
                ObjectBuilder::new()
                    .schema_type(Type::String)
                    .enum_values(Some([self.as_str()])),
            )
            .required("message")
            .property("message", text_within(message_units))
            .required("data")
            .property("data", data)
            .into()
    }
}

const MAX_MESSAGE_UNITS: usize = 512;
/// What the engine says has at most as many bytes.
const MAX_ENGINE_UNITS: usize = 1024;
const MAX_REVISION_UNITS: usize = 64;
const MAX_ISSUES: usize = 256;

/// Describes a text that is not empty.
fn text_within(units: usize) -> ObjectBuilder {
    ObjectBuilder::new()
        .schema_type(Type::String)
        .min_length(Some(1))
        .max_length(Some(units))
}

impl PlacedIssue {
    fn described_list() -> ArrayBuilder {
        let issue = ObjectBuilder::new()
            .additional_properties(Some(AdditionalProperties::FreeForm(false)))
            .required("path")
            .property("path", text_within(MAX_ENGINE_UNITS))
            .required("reason")
            .property("reason", text_within(MAX_ENGINE_UNITS));
        ArrayBuilder::new().items(issue).max_items(Some(MAX_ISSUES))
    }
}

impl Issue {
    fn schema_reference() -> RefOr<Schema> {
        Ref::from_schema_name("Issue").into()
    }

    pub(crate) fn described() -> (String, RefOr<Schema>) {
        ("Issue".to_owned(), Self::schema())
    }
}

/// What the listener may answer to a request for any operation, by status.
pub const LISTENER: &[(u16, &[Code])] = &[
    (
        400,
        &[
            Code::Listener(ListenerCode::BadRequest),
            Code::Listener(ListenerCode::InvalidOrigin),
            Code::Listener(ListenerCode::MissingHost),
        ],
    ),
    (
        403,
        &[
            Code::Listener(ListenerCode::CrossOriginRequest),
            Code::Listener(ListenerCode::CsrfRejected),
            Code::Listener(ListenerCode::UntrustedForwardedProtocol),
            Code::Listener(ListenerCode::UntrustedHost),
        ],
    ),
    (404, &[Code::Listener(ListenerCode::NotFound)]),
    (405, &[Code::Listener(ListenerCode::MethodNotAllowed)]),
    (413, &[Code::Listener(ListenerCode::RequestTooLarge)]),
    (414, &[Code::Listener(ListenerCode::RequestTooLarge)]),
    (
        500,
        &[
            Code::Listener(ListenerCode::InternalServerError),
            Code::Family(Family::Unavailable),
        ],
    ),
    (502, &[Code::Listener(ListenerCode::ResponseTooLarge)]),
];

impl Refusal {
    const fn of_listener(status: u16, code: ListenerCode, message: &'static str) -> Self {
        Self {
            code: Code::Listener(code),
            status,
            message: Cow::Borrowed(message),
            data: Data::None,
        }
    }

    pub const fn missing_host() -> Self {
        Self::of_listener(
            400,
            ListenerCode::MissingHost,
            "Local application requests require a Host header.",
        )
    }

    pub const fn untrusted_host() -> Self {
        Self::of_listener(
            403,
            ListenerCode::UntrustedHost,
            "Requests are only accepted by the local application.",
        )
    }

    pub const fn cross_origin() -> Self {
        Self::of_listener(
            403,
            ListenerCode::CrossOriginRequest,
            "Requests are only accepted from this application.",
        )
    }

    pub const fn untrusted_forwarded_protocol() -> Self {
        Self::of_listener(
            403,
            ListenerCode::UntrustedForwardedProtocol,
            "Forwarded protocol metadata does not match the request.",
        )
    }

    /// An `Origin` that is a URL, but not one written as an origin is.
    pub const fn origin_not_canonical() -> Self {
        Self::of_listener(
            400,
            ListenerCode::InvalidOrigin,
            "The request Origin header is invalid.",
        )
    }

    pub const fn origin_unreadable() -> Self {
        Self::of_listener(
            400,
            ListenerCode::InvalidOrigin,
            "The request Origin or Host header is invalid.",
        )
    }

    pub const fn unverified_origin() -> Self {
        Self::of_listener(
            403,
            ListenerCode::CsrfRejected,
            "The request origin could not be verified.",
        )
    }

    pub const fn unknown_operation() -> Self {
        Self::of_listener(404, ListenerCode::NotFound, "The RPC operation does not exist.")
    }

    pub const fn method_not_allowed() -> Self {
        Self::of_listener(405, ListenerCode::MethodNotAllowed, "This operation requires POST.")
    }

    /// The description of the operations is no operation.
    pub const fn description_is_read() -> Self {
        Self::of_listener(405, ListenerCode::MethodNotAllowed, "The description requires GET.")
    }

    pub const fn body_too_large() -> Self {
        Self::of_listener(
            413,
            ListenerCode::RequestTooLarge,
            "The request exceeded its byte limit.",
        )
    }

    pub const fn url_too_large() -> Self {
        Self::of_listener(
            414,
            ListenerCode::RequestTooLarge,
            "The request URL exceeded its byte limit.",
        )
    }

    pub const fn answer_too_large() -> Self {
        Self::of_listener(
            502,
            ListenerCode::ResponseTooLarge,
            "The RPC response exceeded its byte limit.",
        )
    }

    /// The operation made an answer that its description does not allow.
    pub const fn invalid_answer() -> Self {
        Self::of_listener(500, ListenerCode::InternalServerError, "Output validation failed")
    }

    pub const fn malformed_body() -> Self {
        Self::of_listener(
            400,
            ListenerCode::BadRequest,
            "Malformed request. Ensure the request body is properly formatted and the 'Content-Type' header is set \
             correctly.",
        )
    }

    pub const fn invalid_request(issues: Vec<Issue>) -> Self {
        Self {
            code: Code::Listener(ListenerCode::BadRequest),
            status: 400,
            message: Cow::Borrowed("Input validation failed"),
            data: Data::Issues(issues),
        }
    }

    /// The operation could not be run at all.
    pub const fn not_run() -> Self {
        Self {
            code: Code::Family(Family::Unavailable),
            status: 500,
            message: Cow::Borrowed("The RPC operation is temporarily unavailable."),
            data: Data::None,
        }
    }

    /// What the operation `O` says of itself. A family that it does not declare is a defect of the operation.
    pub fn of_operation<O: Operation>(
        family: Family,
        message: impl Into<Cow<'static, str>>,
        reason: Option<&'static str>,
    ) -> Self {
        let data = FamilyData {
            reason,
            ..FamilyData::default()
        };
        Self::declared::<O>(family, message.into(), Data::Family(data))
    }

    /// Tells the revision that the thing has now, for a client that asked about an earlier one.
    #[must_use]
    pub fn at_revision(self, revision: String) -> Self {
        self.telling(Family::ConflictWithRevision, |data| data.revision = Some(revision))
    }

    /// Tells what is wrong with what the client gave.
    #[must_use]
    pub fn with_issues(self, issues: Vec<PlacedIssue>) -> Self {
        self.telling(Family::InvalidInputWithIssues, |data| data.issues = Some(issues))
    }

    /// Only one family has a place for it. Said of another one, it is a defect of the operation.
    fn telling(mut self, place: Family, tell: impl FnOnce(&mut FamilyData)) -> Self {
        match &mut self.data {
            Data::Family(data) if self.code == Code::Family(place) => tell(data),
            Data::Family(_) | Data::Issues(_) | Data::None => return Self::invalid_answer(),
        }
        self
    }

    /// The same for a failure that has nothing but its words. The pages take an error without data for one that nobody
    /// expected, as in the application.
    pub fn without_data<O: Operation>(family: Family, message: &'static str) -> Self {
        Self::declared::<O>(family, message.into(), Data::None)
    }

    fn declared<O: Operation>(family: Family, message: Cow<'static, str>, data: Data) -> Self {
        let declared = O::FAMILIES.iter().find(|(declared, _)| *declared == family);
        let Some((_, status)) = declared else {
            return Self::invalid_answer();
        };
        Self {
            code: Code::Family(family),
            status: *status,
            message,
            data,
        }
    }

    pub fn status(&self) -> u16 {
        self.status
    }

    pub fn code(&self) -> Code {
        self.code
    }

    /// Why, in one word, when the operation says it.
    pub fn reason(&self) -> Option<&'static str> {
        match &self.data {
            Data::Family(data) => data.reason,
            Data::Issues(_) | Data::None => None,
        }
    }

    /// Whether the operation declares it, or the client is to blame. The rest is a defect of the server.
    pub fn is_expected(&self) -> bool {
        matches!(self.data, Data::Family(_)) || self.status < 500
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl Serialize for Refusal {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut envelope = serializer.serialize_struct("Refusal", 1)?;
        envelope.serialize_field("error", &Body(self))?;
        envelope.end()
    }
}

struct Body<'a>(&'a Refusal);

impl Serialize for Body<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut body = serializer.serialize_struct("RefusalBody", 3)?;
        body.serialize_field("code", self.0.code.as_str())?;
        body.serialize_field("message", &self.0.message)?;
        body.serialize_field("data", &self.0.data)?;
        body.end()
    }
}

impl Serialize for Data {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::None => serializer.serialize_none(),
            Self::Issues(issues) => {
                let mut data = serializer.serialize_struct("Issues", 1)?;
                data.serialize_field("issues", issues)?;
                data.end()
            }
            Self::Family(data) => data.serialize(serializer),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json, to_value};

    use super::*;
    use crate::delegation::SaveSettings;

    fn of(family: Family) -> Refusal {
        Refusal::of_operation::<SaveSettings>(family, "No.", Some("a-reason"))
    }

    fn data(refusal: &Refusal) -> Value {
        to_value(refusal).unwrap()["error"]["data"].take()
    }

    #[test]
    fn a_refusal_tells_more_only_in_a_family_that_has_a_place_for_it() {
        let issues = || {
            vec![PlacedIssue {
                path: "delegation.rules.0".to_owned(),
                reason: "names nothing".to_owned(),
            }]
        };
        let [conflict, invalid] = [Family::ConflictWithRevision, Family::InvalidInputWithIssues].map(of);
        assert_eq!(data(&conflict), json!({ "reason": "a-reason" }));
        assert_eq!(
            data(&conflict.clone().at_revision("one".to_owned())),
            json!({ "reason": "a-reason", "revision": "one" })
        );
        assert_eq!(
            data(&invalid.clone().with_issues(issues())),
            json!({ "issues": [{ "path": "delegation.rules.0", "reason": "names nothing" }], "reason": "a-reason" })
        );

        assert_eq!(conflict.with_issues(issues()), Refusal::invalid_answer());
        assert_eq!(invalid.at_revision("one".to_owned()), Refusal::invalid_answer());
        assert_eq!(
            of(Family::Unavailable).at_revision("one".to_owned()),
            Refusal::invalid_answer()
        );
        // The operation does not declare the one that has no place for a revision.
        assert_eq!(of(Family::Conflict), Refusal::invalid_answer());
    }
}
