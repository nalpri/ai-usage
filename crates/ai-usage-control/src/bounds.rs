//! The limits both sides hold each other to. Sizes are in bytes of UTF-8. A document is judged by its size before
//! anything in it is read.

const KIBIBYTE: usize = 1024;

/// The largest integer JavaScript holds exactly, which bounds every generation and sequence.
pub const LARGEST_INTEGER: u64 = (1 << 53) - 1;

/// A command and its request. A campaign may have a key of 64 KiB.
pub const COMMAND: usize = 68 * KIBIBYTE;
/// The answer to a command or to a cancellation.
pub const COMMAND_RESULT: usize = 8 * KIBIBYTE;
/// How a command ended, on its own or in the event that carries it.
pub const COMPLETION: usize = SNAPSHOT;
pub const ERROR_RESPONSE: usize = 4 * KIBIBYTE;
pub const FOREGROUND_OUTCOME: usize = STATUS + COMPLETION + 4 * KIBIBYTE;
pub const RENDEZVOUS: usize = 4 * KIBIBYTE;
pub const SNAPSHOT: usize = 64 * KIBIBYTE;
pub const STATUS: usize = SNAPSHOT + 32 * KIBIBYTE;
/// One source of a snapshot, where it travels alone, and the event of a publication.
pub const SOURCE_ENTRY: usize = 4 * KIBIBYTE;
pub const PUBLICATION_EVENT: usize = 4 * KIBIBYTE;
pub const SNAPSHOT_EVENT: usize = SNAPSHOT + 2 * KIBIBYTE;
/// The largest event there is.
pub const STATUS_EVENT: usize = SNAPSHOT + 34 * KIBIBYTE;
/// The qualification of a review's route, or of a delegation.
pub const QUALIFICATION: usize = 48 * KIBIBYTE;

pub const FILE_PATH: usize = 4 * KIBIBYTE;
/// Messages, and the names people give.
pub const MESSAGE: usize = 240;
/// The message of a review or of a delegation, which may name a checkout.
pub const REVIEW_MESSAGE: usize = KIBIBYTE;
/// The identifiers of Sessions, candidates, attempts and jobs.
pub const REVIEW_IDENTIFIER: usize = 512;
pub const DELEGATION_REVISION: usize = 64;
pub const MACHINE_IDENTIFIER: usize = 160;
pub const SMALLEST_TOKEN: usize = 32;
pub const LARGEST_TOKEN: usize = 256;

pub const CONFIGURATION_ISSUES: usize = 64;
pub const PROJECT_ALIASES: usize = 500;
pub const PROJECT_ALIAS_MATCHES: usize = 500;
pub const PROJECT_GROUPS: usize = 256;
/// The processes an answer about a held reservation names.
pub const RESERVATION_PROCESSES: usize = 16;

/// What one merge may bring, and what one source may read.
pub const PORTABLE_ROWS: u64 = 50_000;
pub const PORTABLE_BYTES: u64 = 64 * 1024 * 1024;
