//! What the engine writes about Work by itself: which Sessions worked on which branch, and the tasks that hold those
//! branches and the pull requests that were found. The operator writes the tasks too, by [`carry_out`]: nothing else here
//! renames, ends, joins or removes one.

mod branches;
mod commands;
mod pull_requests;
mod session_branches;
mod threads;

pub use branches::{BranchFacts, WorkBranches, has_reconciled_branches, reconcile_branches};
pub use commands::carry_out;
pub use pull_requests::{Declarations, Waiting, attach_sessions, end_waits, follow, waiting_for_reviews};
