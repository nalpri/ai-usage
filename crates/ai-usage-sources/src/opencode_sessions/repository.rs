//! What a row says of the repository of its Session. OpenCode does not say it, so it is the one that holds the folder now.

use serde_json::{Value, json};

use crate::local_git::Repository;

/// OpenCode says nothing of branches, commits and pull requests either.
pub(super) fn versions_of(repository: &Repository) -> Value {
    json!({
        "branches": [],
        "headCommit": null,
        "partial": false,
        "pullRequests": [],
        "repository": repository.stored,
    })
}
