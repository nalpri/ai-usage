//! What an operation declares, once, for its route, its description and its client.

use serde::Serialize;
use utoipa::ToSchema;

use crate::refusal::Family;
use crate::request::Request;

/// Where the operations are served.
pub const ROOT: &str = "/api/v1";
/// No request is read, and no answer sent, past this.
pub const MAXIMUM_BODY_BYTES: usize = 12 * 1024 * 1024;

pub trait Operation {
    /// `<namespace>.<procedure>`. Clients and logs name the operation by it, so it does not change.
    const ID: &'static str;
    const SUMMARY: &'static str;
    const ACCESS: Access;
    /// Why the operation may refuse, and the status it does it with, besides what any request may be refused for.
    const FAMILIES: &'static [(Family, u16)];
    /// Whether something is done with what the request names. Half of a character reads as U+FFFD, so with one in it another
    /// thing could be named, and the request is refused. An identifier is no such name: the engine draws it, and has neither.
    const ACTS_ON_NAMES: bool = false;
    /// An answer past this is a defect of the operation.
    const MAXIMUM_ANSWER_BYTES: usize = MAXIMUM_BODY_BYTES;

    type Request: Request + ToSchema;
    type Answer: Serialize + ToSchema;
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Access {
    /// Changes nothing.
    Query,
    /// Changes something, so the server wants proof that its own page asks.
    Mutation,
}

/// The route of an operation.
pub fn path_of<O: Operation>() -> String {
    format!("{ROOT}/{}", O::ID.replace('.', "/"))
}
