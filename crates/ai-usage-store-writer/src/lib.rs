//! Writing the usage database: the writer lease, migrations, transactions, publication, retention and backup. The Rust
//! counterpart of the `writer` entry of `packages/usage-store`.
//!
//! Only `ai-usage-engine` and `ai-usage-seams` depend on this crate. Another crate may use it in its tests, to make the
//! store they read.

mod backup;
pub mod checkouts;
pub mod codex_work;
pub mod delegations;
pub mod desktop_sessions;
pub mod executors;
mod fleet_order;
pub mod jira_issues;
pub mod launches;
mod lease;
pub mod merge;
mod migration;
mod private_store;
mod projection;
pub mod pull_requests;
pub mod quota;
pub mod reviews;
pub mod rows;
pub mod served;
pub mod skills;
pub mod work;
pub mod work_runs;
mod writer;

pub use backup::{BackupKind, BackupManifest, StoreBackup, back_up};
pub use lease::{LeaseError, LeaseInspection, LeaseRequest, LeaseState, WriterLease, inspect_lease};
pub use writer::StoreWriter;
