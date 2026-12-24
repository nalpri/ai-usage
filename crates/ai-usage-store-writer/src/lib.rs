//! Writing the usage database: the writer lease, migrations, transactions, publication, retention and backup. The Rust
//! counterpart of the `writer` entry of `packages/usage-store`.
//!
//! Only `ai-usage-engine` and `ai-usage-seams` depend on this crate. Another crate may use it in its tests, to make the
//! store they read.

mod backup;
mod fleet_order;
mod lease;
mod machine;
mod migration;
mod private_store;
mod projection;
pub mod quota;
pub mod rows;
pub mod served;
mod writer;

pub use backup::{BackupKind, BackupManifest, StoreBackup, back_up};
pub use lease::{LeaseError, LeaseInspection, LeaseRequest, LeaseState, WriterLease, inspect_lease};
pub use machine::record_local_machine;
pub use writer::StoreWriter;
