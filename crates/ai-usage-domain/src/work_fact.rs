//! What GitHub, Git and Jira say of what a task is linked to. The counterpart of the external facts of
//! `packages/report-core/src/work-attention.ts`.
//!
//! Each one is what one look at one thing found. A look that failed is one too: it says why, and nothing else. So the
//! last one that succeeded stays the latest that is known, with the failure beside it.

use url::Url;

use crate::instant::Instant;
use crate::vocabulary::vocabulary;
use crate::work_link::{PullRequestKey, is_jira_issue};

/// The lengths are in UTF-16 units.
pub const MAX_DETAIL: usize = 512;
pub const MAX_ID: usize = 512;
pub const MAX_PATH: usize = 4096;
pub const MAX_SHORT: usize = 256;
/// The reviews and the changes of state that are kept of a pull request.
pub const MAX_MILESTONES: usize = 80;
pub const MAX_COMMENTS: usize = 10;
pub const MAX_COMMENT: usize = 280;
pub const MAX_PERSON: usize = 64;

/// What is common to the looks at anything.
pub trait Observation {
    fn observed_at(&self) -> Instant;

    /// Whether the look found what it looked for.
    fn is_observed(&self) -> bool;

    /// How it ended, as the store spells it.
    fn outcome(&self) -> &'static str;
}

vocabulary!(
    /// How a look at GitHub or Jira ended.
    RemoteOutcome {
        Observed = "observed",
        Unauthenticated = "unauthenticated",
        NotFound = "not-found",
        Network = "network",
        Timeout = "timeout",
        Disabled = "disabled",
        Invalid = "invalid",
    }
);

vocabulary!(PullRequestState {
    Open = "OPEN",
    Merged = "MERGED",
    Closed = "CLOSED",
});

vocabulary!(
    /// The checks of a pull request together.
    PullRequestChecks {
        Success = "success",
        Failure = "failure",
        Pending = "pending",
        Unknown = "unknown",
    }
);

vocabulary!(
    /// Why a pull request concerns the operator.
    PullRequestRole {
        Author = "author",
        ReviewRequested = "review-requested",
        TeamReviewRequested = "team-review-requested",
    }
);

vocabulary!(
    /// Whether it could be merged. To be behind the base is no conflict.
    Mergeable {
        Mergeable = "MERGEABLE",
        Conflicting = "CONFLICTING",
        Unknown = "UNKNOWN",
    }
);

vocabulary!(
    /// What the timeline of a pull request dates, but for its opening and its merge.
    MilestoneKind {
        ReadyForReview = "ready-for-review",
        ConvertedToDraft = "converted-to-draft",
        /// By one reviewer.
        Approved = "approved",
        ChangesRequested = "changes-requested",
        Closed = "closed",
        Reopened = "reopened",
    }
);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Milestone {
    /// The login, when GitHub tells one.
    pub actor: Option<String>,
    pub at: Instant,
    pub kind: MilestoneKind,
}

/// The oldest one first.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct History {
    /// Whether these are all.
    pub is_complete: bool,
    pub items: Vec<Milestone>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PullRequestObservation {
    pub machine_id: String,
    pub host: String,
    /// `owner/repository`, as GitHub spells it.
    pub repository: String,
    pub number: u64,
    pub observed_at: Instant,
    pub outcome: RemoteOutcome,
    pub outcome_message: Option<String>,
    pub account: Option<String>,
    pub state: Option<PullRequestState>,
    pub is_draft: Option<bool>,
    pub review_decision: Option<String>,
    pub merged_at: Option<Instant>,
    pub updated_at: Option<Instant>,
    pub created_at: Option<Instant>,
    /// When it was closed without a merge.
    pub closed_at: Option<Instant>,
    pub title: Option<String>,
    pub url: Option<String>,
    pub head: Option<String>,
    pub base: Option<String>,
    pub checks: Option<PullRequestChecks>,
    pub role: Option<PullRequestRole>,
    pub mergeable: Option<Mergeable>,
    pub merge_state: Option<String>,
    /// `None` when they were not read, or not all of them could be counted.
    pub unresolved_threads: Option<u64>,
    /// Whether the branch is of a fork, whose names say nothing of this repository.
    pub is_from_fork: Option<bool>,
    /// `None` when this look did not find it out.
    pub history: Option<History>,
}

impl PullRequestObservation {
    /// The name that every key of a link to it has.
    pub fn name(&self) -> String {
        let (host, repository, number) = (&self.host, &self.repository, self.number);
        PullRequestKey {
            host,
            repository,
            number,
        }
        .name()
    }
}

vocabulary!(
    /// How a look at a directory ended.
    CheckoutOutcome {
        Observed = "observed",
        Missing = "missing",
        NotARepository = "not-a-repository",
        Timeout = "timeout",
        Denied = "denied",
        Invalid = "invalid",
    }
);

/// What Git said of a directory in which somebody worked.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CheckoutObservation {
    pub machine_id: String,
    pub path: String,
    pub observed_at: Instant,
    pub outcome: CheckoutOutcome,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    /// The commits that only this branch has, and those that only its upstream has.
    pub ahead: Option<u64>,
    pub behind: Option<u64>,
    pub staged: Option<u64>,
    pub modified: Option<u64>,
    pub untracked: Option<u64>,
    pub last_commit_at: Option<Instant>,
    pub is_dirty: Option<bool>,
    /// When one of the counts last changed, as far as the looks prove it.
    pub counts_changed_at: Option<Instant>,
}

vocabulary!(StatusCategory {
    Todo = "todo",
    InProgress = "in-progress",
    Done = "done",
    Unknown = "unknown",
});

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JiraComment {
    pub id: String,
    /// A name to show, and never an address.
    pub author: String,
    pub created_at: Instant,
    /// The start of it.
    pub excerpt: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct JiraIssueObservation {
    pub machine_id: String,
    /// `KEY-1`
    pub key: String,
    pub observed_at: Instant,
    pub outcome: RemoteOutcome,
    pub outcome_message: Option<String>,
    pub status: Option<String>,
    pub category: Option<StatusCategory>,
    pub summary: Option<String>,
    pub updated_at: Option<Instant>,
    pub assignee: Option<String>,
    pub sprint: Option<String>,
    pub parent: Option<String>,
    pub comment_count: Option<u64>,
    /// The newest one first.
    pub comments: Vec<JiraComment>,
    /// The page of the issue.
    pub url: Option<String>,
    /// Whether its status was one that the configuration names as somebody else's turn.
    pub is_handed_off: bool,
}

/// The page of an issue, on the site that Jira itself named: in the address of its interface, or of another page. `None`
/// for any other address, since a site is never guessed.
pub fn jira_page(address: &str, issue: &str) -> Option<String> {
    let mut url = Url::parse(address).ok().filter(|_| is_jira_issue(issue))?;
    let host = url.host_str()?;
    let is_of_a_site = ["http", "https"].contains(&url.scheme())
        && url.username().is_empty()
        && url.password().is_none_or(str::is_empty)
        && host != "api.atlassian.com"
        && !host.ends_with(".atl-paas.net");
    if !is_of_a_site {
        return None;
    }
    let (before, named) = url.path().rsplit_once('/')?;
    let site = before.strip_suffix("/browse").or_else(|| {
        let (before, version) = before.strip_suffix("/issue")?.rsplit_once('/')?;
        before.strip_suffix("/rest/api").filter(|_| !version.is_empty())
    })?;
    if named.is_empty() {
        return None;
    }
    let path = format!("{site}/browse/{issue}");
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Some(url.into())
}

impl Observation for PullRequestObservation {
    fn observed_at(&self) -> Instant {
        self.observed_at
    }

    fn is_observed(&self) -> bool {
        self.outcome == RemoteOutcome::Observed
    }

    fn outcome(&self) -> &'static str {
        self.outcome.as_str()
    }
}

impl Observation for CheckoutObservation {
    fn observed_at(&self) -> Instant {
        self.observed_at
    }

    fn is_observed(&self) -> bool {
        self.outcome == CheckoutOutcome::Observed
    }

    fn outcome(&self) -> &'static str {
        self.outcome.as_str()
    }
}

impl Observation for JiraIssueObservation {
    fn observed_at(&self) -> Instant {
        self.observed_at
    }

    fn is_observed(&self) -> bool {
        self.outcome == RemoteOutcome::Observed
    }

    fn outcome(&self) -> &'static str {
        self.outcome.as_str()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_of_an_issue_is_on_the_site_that_jira_named() {
        let page = |address| jira_page(address, "PLOT-7");
        for address in [
            "https://garden.example/rest/api/3/issue/10042",
            "https://GARDEN.example/browse/PLOT-6?focused=1#comments",
        ] {
            assert_eq!(
                page(address).as_deref(),
                Some("https://garden.example/browse/PLOT-7"),
                "{address}"
            );
        }
        assert_eq!(
            page("http://garden.example:8080/jira/browse/browse/PLOT-6").as_deref(),
            Some("http://garden.example:8080/jira/browse/browse/PLOT-7")
        );
        for address in [
            "",
            "garden.example/browse/PLOT-7",
            "ftp://garden.example/browse/PLOT-7",
            "https://somebody@garden.example/browse/PLOT-7",
            "https://:word@garden.example/browse/PLOT-7",
            "https://api.atlassian.com/ex/jira/1/rest/api/3/issue/10042",
            "https://pictures.atl-paas.net/browse/PLOT-7",
            "https://garden.example/browse/",
            "https://garden.example/browse/PLOT-7/",
            "https://garden.example/rest/api//issue/10042",
            "https://garden.example/PLOT-7",
        ] {
            assert_eq!(page(address), None, "{address}");
        }
        assert_eq!(jira_page("https://garden.example/browse/PLOT-7", "plot-7"), None);
    }
}
