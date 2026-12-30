//! Work that a client hands to another account: the rules for it, and what became of it.
//!
//! Nothing here starts, stops or judges a delegation. What an account is, is told by the name that its owner gives it and
//! by a digest. Lengths are counted in UTF-16 units.

mod jobs;
mod settings;

use ai_usage_domain::{delegation, executor};

pub use self::jobs::*;
pub use self::settings::*;
use crate::refusal::Family;
use crate::word::Word;

// `ToSchema` reads the types of members as they are written, and takes an alias for a type with a name.
type ExecutorHarness = Word<executor::ExecutorHarness>;
type RouteContext = Word<delegation::RouteContext>;

/// How each read of this module can fail.
const READ_FAMILIES: &[(Family, u16)] = &[
    (Family::ForbiddenDemo, 500),
    (Family::IncompatibleStore, 500),
    (Family::Unavailable, 500),
];
