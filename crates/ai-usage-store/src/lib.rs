//! Reading the usage database: query-only connections, decoders of every supported stored format, exact revisions and
//! bounded pages. The Rust counterpart of the `reader` entry of `packages/usage-store`.
//!
//! A reader creates, migrates, repairs and checkpoints no database. Whatever changes one belongs to
//! `ai-usage-store-writer`. [`StoreSnapshot`] says which files SQLite may add beside it.
//!
//! A request opens one [`StoreSnapshot`] and passes it to every read it makes.
//!
//! What a page shows comes from a published revision: `served` says which one can be read, and the reads of the Sessions
//! and of the support are made through it.

mod coverage;
pub mod delegations;
mod error;
pub mod executors;
pub mod local_context;
pub mod local_machine;
pub mod local_projects;
mod local_time;
pub mod machine_fleet;
pub mod merge_bundle;
pub mod native_sessions;
pub mod peer_bundle;
pub mod private_files;
pub mod projects;
pub mod quota_observation;
pub mod quota_read;
pub mod report_activity;
pub mod report_breakdown;
pub mod report_overview;
pub mod report_support;
pub mod report_warning;
pub mod reviews;
pub mod row_savings;
pub mod schema;
pub mod served;
pub mod session_anchor;
pub mod session_filter;
pub mod session_read;
pub mod session_row;
pub mod skills;
mod snapshot;
pub mod source_row;
pub mod text_order;
pub mod usage_row;
pub mod work;

use std::path::{Path, PathBuf};

pub use error::{StoreError, StoreErrorReason, StoreFailure};
pub use snapshot::{StoreSnapshot, connect_read_only, require_present, use_memory_for_sorts};

/// Where the store of a user is, unless the configuration names another place.
pub fn usage_store_path(home: &Path) -> PathBuf {
    home.join(".config/ai-usage/usage-store.sqlite")
}
