//! Work that a client hands to another account: the rules for it, and what became of it.
//!
//! Nothing here starts a delegation: only a client of the tool server or of the command line does. What an account is, is
//! told by the name that its owner gives it and by a digest. Lengths are counted in UTF-16 units.

mod commands;
mod jobs;
mod save;
mod settings;
mod simulate;

use ai_usage_domain::{delegation, executor};

pub use self::commands::*;
pub use self::jobs::*;
pub use self::save::*;
pub use self::settings::*;
pub use self::simulate::*;
use crate::refusal::Family;
use crate::word::Word;

// `ToSchema` reads the types of members as they are written, and takes an alias for a type with a name.
type ExecutorHarness = Word<executor::ExecutorHarness>;
type RouteContext = Word<delegation::RouteContext>;
type TaskCategory = Word<delegation::TaskCategory>;

/// How each read of this module can fail.
const READ_FAMILIES: &[(Family, u16)] = &[
    (Family::ForbiddenDemo, 500),
    (Family::IncompatibleStore, 500),
    (Family::Unavailable, 500),
];

/// How each command of this module can fail.
const COMMAND_FAMILIES: &[(Family, u16)] = &[
    (Family::EngineUnavailable, 500),
    (Family::Forbidden, 500),
    (Family::ForbiddenDemo, 500),
    (Family::InvalidInputWithIssues, 500),
    (Family::Unavailable, 500),
];

/// The same, for one that writes over something that may have changed.
const WRITE_FAMILIES: &[(Family, u16)] = &[
    (Family::ConflictWithRevision, 500),
    (Family::EngineUnavailable, 500),
    (Family::Forbidden, 500),
    (Family::ForbiddenDemo, 500),
    (Family::InvalidInputWithIssues, 500),
    (Family::Unavailable, 500),
];
