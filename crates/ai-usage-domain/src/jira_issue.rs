//! What Jira says of an issue at one time: the counterpart of `JiraIssueObservation` in
//! `packages/report-core/src/work-attention.ts`.
//!
//! It is what a look found, so it dates the look, not the work. No address of a person is in it.

use std::fmt;

use url::Url;

use crate::instant::Instant;
use crate::json_output;
use crate::text::{CutText, is_longer, trimmed};
use crate::unseen::Unseen;
use crate::work_link::{JiraIssueKey, names_an_issue};

/// The issues that one run looks at.
pub const MAX_LOOKS: usize = 20;
/// The comments that are kept of an issue, the newest ones.
pub const MAX_COMMENTS: usize = 10;
/// The UTF-16 units of a key, a status, a sprint and a summary.
pub const MAX_SHORT: usize = 256;
/// Those of what is said of a look.
pub const MAX_MESSAGE: usize = 512;
/// Those of the name of a person.
pub const MAX_PERSON: usize = 64;
/// Those of what is kept of a comment.
pub const MAX_EXCERPT: usize = 280;
/// Those of what Jira calls a comment.
const MAX_COMMENT_ID: usize = 512;
/// A machine in the services of Atlassian, whose addresses no person can open.
const SERVICES: &str = ".atl-paas.net";
const SHARED_API: &str = "api.atlassian.com";

/// `KEY-number`, as Jira writes it. `KEY-0` stands for no issue.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct IssueKey(String);

impl IssueKey {
    /// `None` when the text is no such key as it stands.
    pub fn new(text: &str) -> Option<Self> {
        let is_key = !is_longer(text, MAX_SHORT) && names_an_issue(text);
        is_key.then(|| Self(text.to_owned()))
    }

    /// From the key of a link of a task. Only the site that `acli` is signed in to can be asked.
    pub fn of_link(link: &str) -> Option<Self> {
        let link = JiraIssueKey::parse(link).filter(JiraIssueKey::is_of_default_site)?;
        Self::new(link.issue)
    }

    /// As the link of a task names it.
    pub fn link(&self) -> String {
        JiraIssueKey::of_default_site(&self.0).to_string()
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Where a person opens the issue, made of an address that Jira gave for it: the one of its page or of its API. No
    /// site is guessed, so there is none when it leads to a service that people cannot open.
    pub fn page_at(&self, address: &str) -> Option<String> {
        let mut url = Url::parse(address).ok()?;
        let has_login = !url.username().is_empty() || url.password().is_some_and(|password| !password.is_empty());
        let host = url.host_str()?;
        if !matches!(url.scheme(), "http" | "https") || has_login || host == SHARED_API || host.ends_with(SERVICES) {
            return None;
        }
        let parts: Vec<&str> = url.path().split('/').collect();
        let site = match parts[..] {
            [ref site @ .., "rest", "api", version, "issue", issue] if !version.is_empty() && !issue.is_empty() => site,
            [ref site @ .., "browse", issue] if !issue.is_empty() => site,
            _ => return None,
        };
        let page = format!("{}/browse/{self}", site.join("/"));
        url.set_path(&page);
        url.set_query(None);
        url.set_fragment(None);
        Some(url.into())
    }
}

impl fmt::Display for IssueKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// The key in a text that somebody may have written with blanks around it or in small letters. It may be longer than an
/// [`IssueKey`] can be: a look that has such a key is not stored, and one without any is.
pub fn written_key(text: &str) -> Option<String> {
    let key = trimmed(text).to_uppercase();
    names_an_issue(&key).then_some(key)
}

/// One issue at one time.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssueLook {
    pub machine_id: String,
    pub key: IssueKey,
    pub looked_at: Instant,
    pub found: Result<Issue, Unseen>,
    /// Why nothing is known.
    pub message: Option<String>,
}

impl IssueLook {
    /// Whether a reader of the store takes it. None takes one with too long a key of its parent, or with a comment whose
    /// name is too long or says nothing.
    pub fn is_storable(&self) -> bool {
        let found = self.found.as_ref().ok();
        found.is_none_or(|found| {
            let parent_has_room = found.parent.as_deref().is_none_or(|key| !is_longer(key, MAX_SHORT));
            parent_has_room && found.comments.iter().all(Comment::has_a_name)
        })
    }

    pub const fn outcome(&self) -> &'static str {
        match &self.found {
            Ok(_) => "observed",
            Err(unseen) => unseen.as_str(),
        }
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Issue {
    /// Where a person opens it. `None` when Jira does not say.
    pub address: Option<String>,
    /// The name of whoever it is given to.
    pub assignee: Option<String>,
    /// The newest ones, the newest first.
    pub comments: Vec<Comment>,
    /// How many there are. `None` when Jira does not say anything of comments.
    pub comment_count: Option<u64>,
    /// Whether the status is one that the configuration names as handed over to somebody else.
    pub is_handed_off: bool,
    /// The key of the issue that it is a part of, as [`written_key`] reads it.
    pub parent: Option<String>,
    pub sprint: Option<String>,
    pub status: Option<Status>,
    pub summary: Option<String>,
    pub updated_at: Option<Instant>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Status {
    /// In the words of the project.
    pub name: String,
    pub category: StatusCategory,
}

/// The same for every project.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StatusCategory {
    Done,
    InProgress,
    Todo,
    Unknown,
}

impl StatusCategory {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::InProgress => "in-progress",
            Self::Todo => "todo",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Comment {
    pub author: CutText,
    pub created_at: Instant,
    pub excerpt: CutText,
    pub id: String,
}

impl Comment {
    fn has_a_name(&self) -> bool {
        !is_longer(&self.id, MAX_COMMENT_ID) && !trimmed(&self.id).is_empty()
    }
}

/// The text of the comments of an issue in the store.
pub fn comments_json(comments: &[Comment]) -> Result<String, serde_json::Error> {
    let mut written = String::from("[");
    for (at, comment) in comments.iter().enumerate() {
        if at > 0 {
            written.push(',');
        }
        let [created_at, id] = [
            json_output::to_string(&comment.created_at)?,
            json_output::to_string(&comment.id)?,
        ];
        let [author, excerpt] = [comment.author.json()?, comment.excerpt.json()?];
        written.push_str(&format!(
            r#"{{"authorLabel":{author},"createdAt":{created_at},"excerpt":{excerpt},"id":{id}}}"#
        ));
    }
    written.push(']');
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_one_as_jira_writes_it() {
        for text in ["KEY-1", "K2-10", "KEY-007"] {
            assert_eq!(IssueKey::new(text).unwrap().as_str(), text);
        }
        for text in [
            "", "KEY", "K-1", "key-1", "2KEY-1", "KEY-0", "KEY-00", "KEY-1a", "KEY--1", " KEY-1", "É1-1",
        ] {
            assert_eq!(IssueKey::new(text), None, "{text}");
        }
        let long = |units: usize| format!("{}-1", "K".repeat(units - 2));
        assert!(IssueKey::new(&long(MAX_SHORT)).is_some());
        assert_eq!(IssueKey::new(&long(MAX_SHORT + 1)), None);
    }

    #[test]
    fn a_key_that_somebody_wrote_is_read_however_long_it_is() {
        for (text, key) in [
            ("\u{feff} key-1\n", Some("KEY-1")),
            ("ß-1", Some("SS-1")),
            ("KEY-0", None),
            ("KEY", None),
        ] {
            assert_eq!(written_key(text).as_deref(), key, "{text}");
        }
        let long = format!("{}-1", "K".repeat(MAX_SHORT));
        assert_eq!(written_key(&long), Some(long));
    }

    #[test]
    fn a_look_with_too_long_a_name_is_not_stored() {
        let look = |parent: usize, comment: usize| IssueLook {
            machine_id: "desk".to_owned(),
            key: IssueKey::new("KEY-1").unwrap(),
            looked_at: Instant::parse("2026-07-15T10:00:00.000Z").unwrap(),
            found: Ok(Issue {
                parent: Some(format!("{}-1", "K".repeat(parent - 2))),
                comments: vec![Comment {
                    author: CutText::new("Ann", MAX_PERSON),
                    created_at: Instant::parse("2026-07-15T10:00:00.000Z").unwrap(),
                    excerpt: CutText::new("", MAX_EXCERPT),
                    id: "x".repeat(comment),
                }],
                ..Issue::default()
            }),
            message: None,
        };
        assert!(look(MAX_SHORT, MAX_COMMENT_ID).is_storable());
        assert!(!look(MAX_SHORT + 1, MAX_COMMENT_ID).is_storable());
        assert!(!look(MAX_SHORT, MAX_COMMENT_ID + 1).is_storable());
        assert!(!look(MAX_SHORT, 0).is_storable());
    }

    #[test]
    fn only_the_links_of_the_default_site_have_a_key() {
        let key = IssueKey::new("KEY-1").unwrap();
        assert_eq!(IssueKey::of_link(&key.link()), Some(key));
        for link in ["jira:other/KEY-1", "jira:default/KEY-0", "KEY-1", "jira:default/key-1"] {
            assert_eq!(IssueKey::of_link(link), None, "{link}");
        }
    }

    #[test]
    fn a_page_is_at_the_site_that_jira_names() {
        let key = IssueKey::new("KEY-1").unwrap();
        for (address, page) in [
            (
                "https://jira.example.com/rest/api/2/issue/10001",
                "https://jira.example.com/browse/KEY-1",
            ),
            (
                "http://jira.example.com:80/browse/KEY-9?a=b#c",
                "http://jira.example.com/browse/KEY-1",
            ),
            (
                "https://Example.com/a/rest/api/3/issue/1",
                "https://example.com/a/browse/KEY-1",
            ),
            (
                "https://example.com/browse/browse/KEY-1",
                "https://example.com/browse/browse/KEY-1",
            ),
            ("https://example.com//browse/KEY-1", "https://example.com//browse/KEY-1"),
            ("https://@example.com/browse/KEY-1", "https://example.com/browse/KEY-1"),
        ] {
            assert_eq!(key.page_at(address).as_deref(), Some(page), "{address}");
        }
        for address in [
            "jira.example.com/browse/KEY-1",
            "ftp://jira.example.com/browse/KEY-1",
            "https://me@jira.example.com/browse/KEY-1",
            "https://:word@jira.example.com/browse/KEY-1",
            "https://api.atlassian.com/ex/jira/1/rest/api/3/issue/1",
            "https://garden.atl-paas.net/rest/api/3/issue/1",
            "https://jira.example.com/rest/api/2/issue/",
            "https://jira.example.com/rest/api//issue/1",
            "https://jira.example.com/browse/KEY-1/more",
            "https://jira.example.com/xbrowse/KEY-1",
            "https://jira.example.com",
        ] {
            assert_eq!(key.page_at(address), None, "{address}");
        }
    }

    #[test]
    fn comments_are_written_as_javascript_writes_them() {
        let comment = |author: &str, excerpt: &str| Comment {
            author: CutText::new(author, 3),
            created_at: Instant::parse("2026-07-15T10:00:00.000Z").unwrap(),
            excerpt: CutText::new(excerpt, 3),
            id: "1\"".to_owned(),
        };
        assert_eq!(comments_json(&[]).unwrap(), "[]");
        let written = comments_json(&[comment("Ann", "a\n\u{e9}"), comment("ab🌷", "🌷🌷")]).unwrap();
        let rest = r#""createdAt":"2026-07-15T10:00:00.000Z","excerpt":"#;
        let expected = format!(
            r#"[{{"authorLabel":"Ann",{rest}"a\né","id":"1\""}},{{"authorLabel":"ab\ud83c",{rest}"🌷\ud83c","id":"1\""}}]"#
        );
        assert_eq!(written, expected);
    }
}
