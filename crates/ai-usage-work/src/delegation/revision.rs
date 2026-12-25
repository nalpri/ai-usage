//! The commits of a review as they were found once and for all, and how much of them a reviewer was shown.

use ai_usage_domain::delegation::{FileCoverage, FrozenBase};
use serde::Serialize;
use serde::ser::{SerializeStruct, Serializer};

/// A scope that no later commit moves. One of a commit never grows to a branch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrozenScope {
    pub base: FrozenBase,
    /// As the caller named it, for a range.
    pub base_ref: Option<String>,
    pub base_sha: String,
    /// One, for a commit.
    pub commit_count: u64,
    pub head_ref: String,
    pub head_sha: String,
}

impl FrozenScope {
    pub const fn is_range(&self) -> bool {
        matches!(self.base, FrozenBase::RangeBase)
    }
}

impl Serialize for FrozenScope {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut scope = serializer.serialize_struct("FrozenScope", 7)?;
        scope.serialize_field("base", &self.base)?;
        scope.serialize_field("baseRef", &self.base_ref)?;
        scope.serialize_field("baseSha", &self.base_sha)?;
        scope.serialize_field("commitCount", &self.commit_count)?;
        scope.serialize_field("headRef", &self.head_ref)?;
        scope.serialize_field("headSha", &self.head_sha)?;
        scope.serialize_field("kind", if self.is_range() { "range" } else { "commit" })?;
        scope.end()
    }
}

/// What a reviewer was shown of a frozen scope.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutedScope {
    /// Of the whole change, with those that are not in `files`.
    pub file_count: u64,
    pub files: Vec<ExecutedFile>,
    pub included_bytes: u64,
    pub patch_bytes: u64,
    /// Of the part that was shown.
    pub patch_sha256: String,
    #[serde(rename = "truncated")]
    pub is_truncated: bool,
    /// Whether files that Git follows had changes that nobody committed.
    #[serde(rename = "workingTreeDirty")]
    pub is_working_tree_dirty: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ExecutedFile {
    pub coverage: FileCoverage,
    pub path: String,
}
