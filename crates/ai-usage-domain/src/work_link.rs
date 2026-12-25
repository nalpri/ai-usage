//! The keys of what a task of Work is linked to, and the names of branches they hold. The counterpart of
//! `parseWorkThreadLinkKey` and `isBranchRefName` in `packages/report-core/src/work-thread.ts`, and of `jiraKeysInBranch`
//! in `packages/report-core/src/work-attention-facts.ts`.
//!
//! A path or a common name is never a key: each one says where it is from.

use std::borrow::Cow;
use std::fmt;

use crate::text::{is_blank, is_longer};
use crate::work_thread::LinkKind;

/// The UTF-16 units a key can have.
pub const MAX_KEY: usize = 640;
/// The UTF-16 units the name of a branch can have.
const MAX_BRANCH: usize = 255;
/// The largest whole number that JavaScript tells from the next one.
const LARGEST_INTEGER: u64 = 9_007_199_254_740_991;

/// `branch:host/owner/repository@name`
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BranchKey<'key> {
    pub host: &'key str,
    /// `owner/repository`
    pub repository: &'key str,
    pub branch: &'key str,
}

impl<'key> BranchKey<'key> {
    pub fn parse(key: &'key str) -> Option<Self> {
        let (host, rest) = whole(key)?.strip_prefix("branch:")?.split_once('/')?;
        let (repository, branch) = rest.split_once('@')?;
        let is_one_line = !branch.is_empty() && !branch.contains(['\n', '\r', '\u{2028}', '\u{2029}']);
        (is_host(host) && is_repository(repository) && is_one_line).then_some(Self {
            host,
            repository,
            branch,
        })
    }
}

impl fmt::Display for BranchKey<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "branch:{}/{}@{}", self.host, self.repository, self.branch)
    }
}

/// `host/owner/repository#number`
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PullRequestKey<'key> {
    pub host: &'key str,
    /// `owner/repository`
    pub repository: &'key str,
    pub number: u64,
}

impl<'key> PullRequestKey<'key> {
    pub fn parse(key: &'key str) -> Option<Self> {
        let (host, rest) = whole(key)?.split_once('/')?;
        let (repository, number) = rest.split_once('#')?;
        if !(is_host(host) && is_repository(repository) && is_digits(number)) {
            return None;
        }
        let number = number.trim_start_matches('0').parse().ok()?;
        (number <= LARGEST_INTEGER).then_some(Self {
            host,
            repository,
            number,
        })
    }

    /// The name of the pull request, whichever way its key is written: one is in any case, and may have zeros in front of
    /// its number.
    pub fn name(&self) -> String {
        format!("{}/{}#{}", self.host, self.repository, self.number).to_lowercase()
    }
}

/// `jira:site/KEY-number`
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct JiraIssueKey<'key> {
    pub site: &'key str,
    /// `KEY-number`
    pub issue: &'key str,
}

impl<'key> JiraIssueKey<'key> {
    /// The site that the command line of Jira is signed in to. No other one is ever read.
    pub const DEFAULT_SITE: &'static str = "default";

    pub fn parse(key: &'key str) -> Option<Self> {
        let (site, issue) = whole(key)?.strip_prefix("jira:")?.split_once('/')?;
        (is_segment(site) && is_jira_issue(issue)).then_some(Self { site, issue })
    }

    pub const fn of_default_site(issue: &'key str) -> Self {
        Self {
            site: Self::DEFAULT_SITE,
            issue,
        }
    }

    pub fn is_of_default_site(&self) -> bool {
        self.site == Self::DEFAULT_SITE
    }
}

impl fmt::Display for JiraIssueKey<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "jira:{}/{}", self.site, self.issue)
    }
}

/// `session:machine/harness/session`
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SessionKey<'key> {
    pub machine: &'key str,
    pub harness: &'key str,
    pub session: &'key str,
}

impl<'key> SessionKey<'key> {
    pub fn parse(key: &'key str) -> Option<Self> {
        let (machine, rest) = whole(key)?.strip_prefix("session:")?.split_once('/')?;
        let (harness, session) = rest.split_once('/')?;
        (!machine.is_empty() && !harness.is_empty() && is_segment(session)).then_some(Self {
            machine,
            harness,
            session,
        })
    }
}

impl fmt::Display for SessionKey<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "session:{}/{}/{}", self.machine, self.harness, self.session)
    }
}

/// The key of a link, read by the kind of it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LinkKey<'key> {
    PullRequest(PullRequestKey<'key>),
    JiraIssue(JiraIssueKey<'key>),
    Session(SessionKey<'key>),
    Branch(BranchKey<'key>),
}

impl<'key> LinkKey<'key> {
    pub fn parse(kind: LinkKind, key: &'key str) -> Option<Self> {
        match kind {
            LinkKind::PullRequest => PullRequestKey::parse(key).map(Self::PullRequest),
            LinkKind::JiraIssue => JiraIssueKey::parse(key).map(Self::JiraIssue),
            LinkKind::Session => SessionKey::parse(key).map(Self::Session),
            LinkKind::Branch => BranchKey::parse(key).map(Self::Branch),
        }
    }
}

/// The one spelling of a key by which two of them compare. A host and a repository are the same in any case, and the name
/// of a branch is not.
pub fn canonical(kind: LinkKind, key: &str) -> Cow<'_, str> {
    match (kind, key.split_once('@')) {
        (LinkKind::PullRequest, _) => key.to_lowercase().into(),
        (LinkKind::Branch, Some((repository, branch))) => format!("{}@{branch}", repository.to_lowercase()).into(),
        (LinkKind::Branch, None) | (LinkKind::JiraIssue | LinkKind::Session, _) => key.into(),
    }
}

/// Whether Git takes it for the name of a branch. A harness may record what is none, such as `HEAD`.
pub fn is_branch_name(name: &str) -> bool {
    let is_reserved =
        |character: char| character <= ' ' || matches!(character, '\u{7f}' | '~' | '^' | ':' | '?' | '*' | '[' | '\\');
    !name.is_empty()
        && !is_longer(name, MAX_BRANCH)
        && !matches!(name, "HEAD" | "@")
        && !name.contains(is_reserved)
        && !["..", "@{", "//"].iter().any(|syntax| name.contains(syntax))
        && !name.starts_with(['/', '-'])
        && !name.ends_with(['/', '.'])
        && !name
            .split('/')
            .any(|segment| segment.starts_with('.') || segment.ends_with(".lock"))
}

/// The issues of Jira that the name of a branch has as a whole segment, each once: `fix/KEY-12/title` has one, and
/// `fix/KEY-12-title` none. `KEY-0` stands for no issue.
pub fn jira_issues_in(branch: &str) -> Vec<&str> {
    let mut issues = Vec::new();
    for segment in branch.split('/') {
        if names_an_issue(segment) && !issues.contains(&segment) {
            issues.push(segment);
        }
    }
    issues
}

fn whole(key: &str) -> Option<&str> {
    (!is_longer(key, MAX_KEY)).then_some(key)
}

/// Whether it is the key of an issue. `KEY-0` stands for none.
pub(crate) fn names_an_issue(text: &str) -> bool {
    let is_none = text
        .rsplit_once('-')
        .is_none_or(|(_, number)| number.bytes().all(|digit| digit == b'0'));
    is_jira_issue(text) && !is_none
}

/// `KEY-number`
pub fn is_jira_issue(text: &str) -> bool {
    text.split_once('-').is_some_and(|(project, number)| {
        project.len() >= 2
            && project.starts_with(|character: char| character.is_ascii_uppercase())
            && project
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
            && is_digits(number)
    })
}

fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_host(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-'))
}

fn is_repository(text: &str) -> bool {
    let is_name = |name: &str| {
        !name.is_empty()
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
    };
    text.split_once('/')
        .is_some_and(|(owner, name)| is_name(owner) && is_name(name))
}

fn is_segment(text: &str) -> bool {
    !text.is_empty() && !text.starts_with('/') && !text.contains(is_blank)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_branch_says_where_it_is_from() {
        let key = "branch:github.com/Garden/allotment@fix/a@b";
        let parsed = BranchKey::parse(key).unwrap();
        assert_eq!(
            (parsed.host, parsed.repository, parsed.branch),
            ("github.com", "Garden/allotment", "fix/a@b")
        );
        assert_eq!(parsed.to_string(), key);
        for wrong in [
            "",
            "github.com/garden/allotment@main",
            "branch:GitHub.com/garden/allotment@main",
            "branch:github.com/allotment@main",
            "branch:github.com/garden/allotment/plot@main",
            "branch:github.com/gar den/allotment@main",
            "branch:github.com/garden/allotment@",
            "branch:github.com/garden/allotment@a\nb",
            "branch:github.com/garden/allotment",
        ] {
            assert_eq!(BranchKey::parse(wrong), None, "{wrong}");
        }
        let long = format!("branch:github.com/garden/allotment@{}", "a".repeat(MAX_KEY - 35));
        assert!(BranchKey::parse(&long).is_some());
        assert!(BranchKey::parse(&format!("{long}a")).is_none());
    }

    #[test]
    fn each_kind_of_link_has_keys_of_its_own() {
        let all = [
            (LinkKind::PullRequest, "github.com/garden/allotment#12"),
            (LinkKind::JiraIssue, "jira:default/PLOT-7"),
            (LinkKind::Session, "session:desk/codex/a/b"),
            (LinkKind::Branch, "branch:github.com/garden/allotment@main"),
        ];
        for (kind, _) in all {
            let parsed = all.map(|(_, key)| LinkKey::parse(kind, key).is_some());
            assert_eq!(parsed, all.map(|(other, _)| other == kind), "{kind:?}");
        }
        assert_eq!(
            PullRequestKey::parse("github.com/garden/allotment#0012").map(|key| key.number),
            Some(12)
        );
        for wrong in [
            "github.com/garden/allotment#0",
            "github.com/garden/allotment#9007199254740992",
            "github.com/garden/allotment#1a",
            "GitHub.com/garden/allotment#1",
            "github.com/garden#1",
        ] {
            assert_eq!(PullRequestKey::parse(wrong), None, "{wrong}");
        }
        for wrong in ["jira:/PLOT-7", "jira:de fault/PLOT-7", "jira:default/plot-7", "PLOT-7"] {
            assert_eq!(JiraIssueKey::parse(wrong), None, "{wrong}");
        }
        for wrong in [
            "session:desk/codex/",
            "session:desk/codex/a b",
            "session:desk/codex//a",
            "session:/codex/a",
        ] {
            assert_eq!(SessionKey::parse(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_repository_is_the_same_in_any_case() {
        let canonical = |kind, key| canonical(kind, key).into_owned();
        assert_eq!(
            canonical(LinkKind::PullRequest, "github.com/Garden/Plot#1"),
            "github.com/garden/plot#1"
        );
        assert_eq!(
            canonical(LinkKind::Branch, "branch:github.com/Garden/Plot@Fix@A"),
            "branch:github.com/garden/plot@Fix@A"
        );
        assert_eq!(
            canonical(LinkKind::Session, "session:Desk/codex/A"),
            "session:Desk/codex/A"
        );
    }

    #[test]
    fn only_what_git_takes_is_the_name_of_a_branch() {
        for name in [
            "main",
            "fix/KEY-1/a",
            "a@b",
            "été",
            "a.b",
            "a-",
            "HEAD/a",
            &"a".repeat(255),
        ] {
            assert!(is_branch_name(name), "{name}");
        }
        for name in [
            "",
            "HEAD",
            "@",
            ".invalid",
            "a/.b",
            "a.lock",
            "a.lock/b",
            "a..b",
            "a@{1}",
            "a//b",
            "/a",
            "-a",
            "a/",
            "a.",
            "a b",
            "a\tb",
            "a\u{7f}b",
            "a~1",
            "a^",
            "a:b",
            "a?",
            "a*",
            "a[b",
            "a\\b",
            &"a".repeat(256),
        ] {
            assert!(!is_branch_name(name), "{name}");
        }
    }

    #[test]
    fn an_issue_is_a_whole_segment_of_a_branch() {
        assert_eq!(jira_issues_in("fix/KEY-12/a/B2-3/KEY-12"), ["KEY-12", "B2-3"]);
        for branch in [
            "fix/KEY-12-title",
            "KEY-0",
            "KEY-000",
            "key-1",
            "K-1",
            "2K-1",
            "KEY-",
            "KEY-1-2",
            "KEY_1",
            "",
        ] {
            assert_eq!(jira_issues_in(branch), Vec::<&str>::new(), "{branch}");
        }
        assert_eq!(jira_issues_in("KEY-010"), ["KEY-010"]);
    }
}
