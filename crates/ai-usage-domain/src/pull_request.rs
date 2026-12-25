//! What GitHub says of a pull request at one time: the counterpart of `PullRequestObservation` in
//! `packages/report-core/src/work-attention.ts`.
//!
//! It is what a look found, so it dates the look, not the work.

use serde::Serialize;
use url::Url;

use crate::instant::Instant;
use crate::text::{is_longer, trimmed};
use crate::work_link::is_pull_request_key;

/// The only host that pull requests are looked at on.
pub const GITHUB: &str = "github.com";
/// The pull requests that one run looks at.
pub const MAX_LINKS: usize = 40;
/// What can have happened to one, as far as it is stored: 50 reviews and 30 other events.
pub const MAX_MILESTONES: usize = 80;

/// The UTF-16 units of a title, a branch, a login and the like.
pub const MAX_NAME: usize = 256;
/// Those of what is said of a look.
pub const MAX_MESSAGE: usize = 512;
/// Those of an address.
pub const MAX_ADDRESS: usize = 4096;
/// The largest whole number that JavaScript tells from the next one.
pub const LARGEST_INTEGER: u64 = 9_007_199_254_740_991;

/// Which pull request it is.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PullRequestLink {
    /// In lower case.
    pub host: String,
    /// `owner/name`, with the capitals that whoever named it wrote.
    pub repository: String,
    pub number: u64,
}

impl PullRequestLink {
    /// `None` when these name no pull request.
    pub fn new(host: &str, repository: &str, number: u64) -> Option<Self> {
        let link = Self::listed(host, repository, number);
        link.is_sound().then_some(link)
    }

    /// As a list has it that somebody else keeps. It may name no pull request.
    pub fn listed(host: &str, repository: &str, number: u64) -> Self {
        Self {
            host: trimmed(host).to_lowercase(),
            repository: trimmed(repository).to_owned(),
            number,
        }
    }

    /// Whether there can be such a pull request.
    pub fn is_sound(&self) -> bool {
        !self.host.is_empty()
            && !is_longer(&self.host, MAX_NAME)
            && !is_longer(&self.repository, MAX_NAME)
            && is_repository(&self.repository)
            && (1..=LARGEST_INTEGER).contains(&self.number)
    }

    /// From the key of a link of a task: `host/owner/name#number`. A task may name what is no pull request of GitHub.
    pub fn of_key(key: &str) -> Option<Self> {
        if !is_pull_request_key(key) {
            return None;
        }
        let (path, number) = key.rsplit_once('#')?;
        let (host, repository) = path.split_once('/')?;
        Some(Self::listed(host, repository, number.parse().ok()?))
    }

    /// From an address that a Session recorded: `https://host/owner/name/pull/number`, and nothing after it.
    pub fn of_address(address: &str) -> Option<Self> {
        let url = Url::parse(address).ok()?;
        let has_more = !url.username().is_empty()
            || url.password().is_some_and(|password| !password.is_empty())
            || url.query().is_some_and(|query| !query.is_empty())
            || url.fragment().is_some_and(|fragment| !fragment.is_empty());
        let mut parts = url.path().strip_prefix('/')?.split('/');
        let (owner, name, kind, number) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
        let is_number = (1..=9).contains(&number.len()) && number.bytes().all(|byte| byte.is_ascii_digit());
        if url.scheme() != "https" || has_more || kind != "pull" || !is_number || parts.next().is_some() {
            return None;
        }
        Self::new(url.host_str()?, &format!("{owner}/{name}"), number.parse().ok()?)
    }

    /// Whether an address is the one of this pull request. Its host has no other capitals to tell, and no port is asked
    /// for.
    pub fn is_at(&self, address: &str) -> bool {
        let Ok(url) = Url::parse(address) else {
            return false;
        };
        let parts: Vec<&str> = url.path().split('/').collect();
        let [_, owner, name, "pull", number] = parts[..] else {
            return false;
        };
        url.scheme() == "https"
            && url.host_str() == Some(self.host.as_str())
            && format!("{owner}/{name}").eq_ignore_ascii_case(&self.repository)
            && number == self.number.to_string()
    }

    /// As a link of a task names it.
    pub fn key(&self) -> String {
        format!("{}/{}#{}", self.host, self.repository, self.number)
    }

    /// The same for every spelling of one pull request, since GitHub tells no capitals apart.
    pub fn identity(&self) -> (String, String, u64) {
        (self.host.clone(), self.repository.to_ascii_lowercase(), self.number)
    }
}

/// `owner/name`, where the owner has no mark at its ends.
fn is_repository(text: &str) -> bool {
    let is_part = |part: &str| {
        let is_plain = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-');
        !part.is_empty() && part.bytes().all(is_plain)
    };
    text.split_once('/').is_some_and(|(owner, name)| {
        let is_end = |end: Option<&u8>| end.is_some_and(u8::is_ascii_alphanumeric);
        let owned = owner.as_bytes();
        is_part(owner) && is_part(name) && is_end(owned.first()) && is_end(owned.last())
    })
}

/// Why a login has to do with a pull request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Role {
    Author,
    /// Its review is asked for.
    Reviewer,
    /// The review of a team that it is in is asked for, and not its own.
    TeamReviewer,
}

impl Role {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Author => "author",
            Self::Reviewer => "review-requested",
            Self::TeamReviewer => "team-review-requested",
        }
    }
}

/// One pull request at one time.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PullRequestLook {
    pub machine_id: String,
    pub link: PullRequestLink,
    /// `None` when no search found it.
    pub role: Option<Role>,
    /// The login of `gh` that asked. `None` for the one that is active, whichever that is.
    pub login: Option<String>,
    pub looked_at: Instant,
    pub found: Result<PullRequest, Unseen>,
    /// Why nothing is known, or which part of it.
    pub message: Option<String>,
}

impl PullRequestLook {
    pub const fn outcome(&self) -> &'static str {
        match &self.found {
            Ok(_) => "observed",
            Err(unseen) => unseen.as_str(),
        }
    }
}

/// Why nothing is known of a pull request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Unseen {
    /// Nobody asks: `gh` is not there, or the host is another one.
    Disabled,
    /// The answer is not one of its own.
    Invalid,
    Network,
    /// It is not there, or this login may not see it.
    NotFound,
    Timeout,
    Unauthenticated,
}

impl Unseen {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::Invalid => "invalid",
            Self::Network => "network",
            Self::NotFound => "not-found",
            Self::Timeout => "timeout",
            Self::Unauthenticated => "unauthenticated",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PullRequest {
    pub address: String,
    pub title: String,
    pub state: State,
    pub is_draft: bool,
    /// The branch with the change, and the one that it is meant for.
    pub head: String,
    pub base: String,
    /// Whether the change comes from another repository. `None` when GitHub does not say.
    pub is_from_fork: Option<bool>,
    pub created_at: Option<Instant>,
    pub updated_at: Instant,
    pub merged_at: Option<Instant>,
    pub closed_at: Option<Instant>,
    pub checks: Checks,
    /// In the words of GitHub, like the two below.
    pub review_decision: Option<String>,
    pub mergeable: Option<String>,
    pub merge_state: Option<String>,
    /// The threads of a review that wait for something. `None` when it is not open, or when they cannot all be counted.
    pub unresolved_threads: Option<u64>,
    /// `None` when it could not be read.
    pub history: Option<History>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum State {
    Open,
    Merged,
    Closed,
}

impl State {
    /// In the words of GitHub.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Open => "OPEN",
            Self::Merged => "MERGED",
            Self::Closed => "CLOSED",
        }
    }
}

/// What the checks of the last commit say together.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Checks {
    Success,
    /// At least one failed.
    Failure,
    /// None failed, and at least one is not done.
    Pending,
    /// There are none, or one of them says something that is not known here.
    Unknown,
}

impl Checks {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Failure => "failure",
            Self::Pending => "pending",
            Self::Unknown => "unknown",
        }
    }
}

/// What happened to a pull request between its opening and its end, the oldest first. The store holds it as JSON.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct History {
    /// Whether GitHub gave all of it, and not only the latest part.
    #[serde(rename = "complete")]
    pub is_complete: bool,
    pub items: Vec<Milestone>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Milestone {
    /// The login that did it. `None` for an account that is gone.
    pub actor: Option<String>,
    pub at: Instant,
    pub kind: MilestoneKind,
}

/// In the order that those of one moment have.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MilestoneKind {
    Approved,
    ChangesRequested,
    Closed,
    ConvertedToDraft,
    ReadyForReview,
    Reopened,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_names_a_repository_and_a_positive_number() {
        let link = PullRequestLink::new(" GitHub.com ", " Garden/allotment.rs ", 7).unwrap();
        assert_eq!(
            (&*link.host, &*link.repository, link.number),
            ("github.com", "Garden/allotment.rs", 7)
        );
        let other = PullRequestLink::listed("github.com", "garden/Allotment.rs", 7);
        assert_eq!(link.identity(), other.identity());
        // Whoever keeps a list may write such a host. It is another one, though both have one key.
        let odd = PullRequestLink::listed("github.com/garden", "allotment.rs", 7);
        assert_eq!(odd.key(), other.key().to_lowercase());
        assert_ne!(odd.identity(), other.identity());
        for (host, repository, number) in [
            ("", "garden/allotment", 1),
            ("github.com", "garden/allotment", 0),
            ("github.com", "garden/allotment", LARGEST_INTEGER + 1),
            ("github.com", "allotment", 1),
            ("github.com", "garden/", 1),
            ("github.com", "/allotment", 1),
            ("github.com", "-garden/allotment", 1),
            ("github.com", "garden./allotment", 1),
            ("github.com", "garden/allotment/plot", 1),
            ("github.com", "gar den/allotment", 1),
        ] {
            assert_eq!(
                PullRequestLink::new(host, repository, number),
                None,
                "{host} {repository} {number}"
            );
        }
        let listed = PullRequestLink::listed(" GitHub.com ", " allotment ", 7);
        assert_eq!(
            (listed.key().as_str(), listed.is_sound()),
            ("github.com/allotment#7", false)
        );
        let followed = PullRequestLink::of_key("github.com/garden-/plot#7").unwrap();
        assert_eq!(
            (followed.key().as_str(), followed.is_sound()),
            ("github.com/garden-/plot#7", false)
        );
        assert_eq!(PullRequestLink::of_key("github.com/plot#7"), None);
        let long = |units: usize| format!("g/{}", "a".repeat(units - 2));
        assert!(PullRequestLink::new(GITHUB, &long(MAX_NAME), 1).is_some());
        assert_eq!(PullRequestLink::new(GITHUB, &long(MAX_NAME + 1), 1), None);
    }

    #[test]
    fn an_address_that_says_more_than_a_pull_request_is_no_link() {
        let of = |address: &str| PullRequestLink::of_address(address).map(|link| link.key().to_lowercase());
        let garden = Some("github.com/garden/allotment#7".to_owned());
        assert_eq!(of("https://github.com/Garden/allotment/pull/7"), garden);
        assert_eq!(of("https://GitHub.com:443/garden/allotment/pull/007?#"), garden);
        for wrong in [
            "github.com/garden/allotment/pull/7",
            "http://github.com/garden/allotment/pull/7",
            "https://user@github.com/garden/allotment/pull/7",
            "https://:word@github.com/garden/allotment/pull/7",
            "https://github.com/garden/allotment/pull/7/files",
            "https://github.com/garden/allotment/pull/7/",
            "https://github.com/garden/allotment/pull/7?w=1",
            "https://github.com/garden/allotment/pull/7#top",
            "https://github.com/garden/allotment/issues/7",
            "https://github.com/garden/allotment/pull/0",
            "https://github.com/garden/allotment/pull/1234567890",
            "https://github.com/garden/allotment/pull/+7",
            "https://github.com/-garden/allotment/pull/7",
        ] {
            assert_eq!(of(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_pull_request_is_known_by_its_address() {
        let link = PullRequestLink::new(GITHUB, "Garden/allotment", 7).unwrap();
        for address in [
            "https://github.com/garden/Allotment/pull/7",
            "https://github.com/garden/allotment/pull/7?w=1#top",
        ] {
            assert!(link.is_at(address), "{address}");
        }
        for wrong in [
            "",
            "http://github.com/garden/allotment/pull/7",
            "https://example.com/garden/allotment/pull/7",
            "https://github.com/garden/allotment/pull/8",
            "https://github.com/garden/allotment/pull/07",
            "https://github.com/garden/allotment/issues/7",
            "https://github.com/garden/allotment/pull/7/files",
            "https://github.com/orchard/allotment/pull/7",
        ] {
            assert!(!link.is_at(wrong), "{wrong}");
        }
    }

    #[test]
    fn a_history_is_stored_as_the_typescript_application_writes_it() {
        let history = History {
            is_complete: true,
            items: vec![Milestone {
                actor: None,
                at: Instant::parse("2026-07-15T10:00:00.000Z").unwrap(),
                kind: MilestoneKind::ChangesRequested,
            }],
        };
        assert_eq!(
            serde_json::to_string(&history).unwrap(),
            r#"{"complete":true,"items":[{"actor":null,"at":"2026-07-15T10:00:00.000Z","kind":"changes-requested"}]}"#
        );
    }
}
