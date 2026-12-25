//! What the engine writes about Work by itself: which Sessions worked on which branch, and the tasks that hold those
//! branches and the pull requests that were found. The operator writes the tasks too, and nothing here renames, ends, joins or removes one.

mod branches;
mod pull_requests;
mod session_branches;
mod threads;

pub use branches::{BranchFacts, WorkBranches, has_reconciled_branches, reconcile_branches};
pub use pull_requests::{Declarations, Waiting, attach_sessions, end_waits, follow, waiting_for_reviews};
pub(crate) use threads::open_pull_request_keys;
