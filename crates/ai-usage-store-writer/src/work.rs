//! What the engine writes about Work by itself: which Sessions worked on which branch, and the tasks that hold those
//! branches. The operator writes the tasks too, and nothing here renames, ends, joins or removes one.

mod branches;
mod session_branches;
mod threads;

pub use branches::{BranchFacts, WorkBranches, has_reconciled_branches, reconcile_branches};
pub(crate) use threads::open_pull_request_keys;
