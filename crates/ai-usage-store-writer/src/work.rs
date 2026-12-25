//! What the engine writes about Work by itself: which Sessions worked on which branch, and the tasks that hold those
//! branches and the pull requests that were found. The operator writes the tasks too, by [`carry_out`]: nothing else here
//! renames, ends, joins or removes one.

mod branches;
mod commands;
mod intake;
mod pull_requests;
mod session_branches;
mod threads;
mod waits;

pub use branches::{BranchFacts, WorkBranches, has_reconciled_branches, reconcile_branches};
pub use commands::carry_out;
pub use intake::note_assigned;
pub use pull_requests::{Declarations, attach_sessions, follow};
pub use waits::{Waiting, end_waits_for_issues, end_waits_for_reviews, waiting_for_issues, waiting_for_reviews};
