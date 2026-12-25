//! The keys of what a task of Work is linked to, and the names of branches they hold. The counterpart of
//! `parseWorkThreadLinkKey` and `isBranchRefName` in `packages/report-core/src/work-thread.ts`, and of `jiraKeysInBranch`
//! in `packages/report-core/src/work-attention-facts.ts`.
//!
//! A path or a common name is never a key: each one says where it is from.

use std::fmt;

use crate::text::{is_blank, is_longer};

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
pub fn is_pull_request_key(key: &str) -> bool {
    let parts = || {
        let (host, rest) = whole(key)?.split_once('/')?;
        let (repository, number) = rest.split_once('#')?;
        let is_positive = is_digits(number) && {
            let number = number.trim_start_matches('0').parse::<u64>().ok()?;
            (1..=LARGEST_INTEGER).contains(&number)
        };
        Some(is_host(host) && is_repository(repository) && is_positive)
    };
    parts().unwrap_or(false)
}

/// `jira:site/KEY-number`
pub fn is_jira_issue_key(key: &str) -> bool {
    let parts = || {
        let (site, issue) = whole(key)?.strip_prefix("jira:")?.split_once('/')?;
        Some(is_segment(site) && is_jira_issue(issue))
    };
    parts().unwrap_or(false)
}

/// `session:machine/harness/session`
pub fn is_session_key(key: &str) -> bool {
    let parts = || {
        let (machine, rest) = whole(key)?.strip_prefix("session:")?.split_once('/')?;
        let (harness, session) = rest.split_once('/')?;
        Some(!machine.is_empty() && !harness.is_empty() && is_segment(session))
    };
    parts().unwrap_or(false)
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

/// `KEY-number`
/// Whether it is the key of an issue. `KEY-0` stands for none.
pub(crate) fn names_an_issue(text: &str) -> bool {
    let is_none = text
        .rsplit_once('-')
        .is_none_or(|(_, number)| number.bytes().all(|digit| digit == b'0'));
    is_jira_issue(text) && !is_none
}

fn is_jira_issue(text: &str) -> bool {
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
