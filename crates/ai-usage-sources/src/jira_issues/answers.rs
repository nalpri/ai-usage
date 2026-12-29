//! What `acli` prints of one issue. It is read with patience, since nobody recorded an answer: members that are not known
//! are passed over, and the fields may be in a member of their own or beside the key. A field of another type than it has
//! spoils the answer.

use ai_usage_domain::jira_issue::{
    Comment, Issue, IssueKey, MAX_COMMENTS, MAX_EXCERPT, MAX_PERSON, MAX_SHORT, Status, StatusCategory, written_key,
};
use ai_usage_domain::json_input::{is_out_of_range, members};
use ai_usage_domain::json_output::stringify;
use ai_usage_domain::text::{CutText, cut, is_blank, single_spaced, trimmed};
use serde_json::{Map, Value};

use crate::client_answers::{instant_of, maybe_instant, whole_number};

/// The parts of the text of a comment that are read, and how deep they may lie.
const MAX_PARTS: usize = 2000;
const MAX_DEPTH: usize = 20;
/// What is read of an issue. Its fields are beside its key when it has no `fields`.
const MEMBERS: [&str; 13] = [
    "assignee",
    "comment",
    "comments",
    "fields",
    "key",
    "parent",
    "self",
    "sprint",
    "status",
    "summary",
    "updated",
    "updatedAt",
    "url",
];
/// How deep the deepest of it is: who is mentioned in the last part that is read of a comment in the fields.
const LEVELS: usize = MAX_DEPTH + 6;
/// Whoever has no name that can be told.
const SOMEONE: &str = "someone";
/// In the addresses that Jira gives for an issue whose site only `acli auth status` tells.
const SERVICES: &str = ".atl-paas.net/";
const SITES: &str = ".atlassian.net";

/// What `acli jira workitem view --json` prints.
pub(super) struct View {
    pub(super) issue: Issue,
    /// Whether the address in it is one that nobody can open.
    pub(super) needs_site: bool,
}

impl View {
    /// `None` when it is not what was asked for.
    pub(super) fn of_answer(answer: &str, key: &IssueKey) -> Option<Self> {
        // Whatever else is in it may be nested as deep as it likes.
        let view = members(answer, &MEMBERS, LEVELS).ok()?;
        let view = view.as_object()?;
        if let Some(named) = view.get("key") {
            let named = trimmed(named.as_str()?).to_uppercase();
            if named != key.as_str() {
                return None;
            }
        }
        let fields = view.get("fields").and_then(object).unwrap_or(view);
        let of = |name: &str| fields.get(name).filter(|value| !value.is_null());
        let (comments, comment_count) = match of("comment").or_else(|| of("comments")) {
            None => (Vec::new(), None),
            Some(comments) => comments_of(comments).map(|(comments, count)| (comments, Some(count)))?,
        };
        // Whatever else is under the first of these two names is one that was read.
        let address = |name: &str| view.get(name).filter(|value| !value.is_null());
        let own = address("self").and_then(Value::as_str);
        let issue = Issue {
            address: address("self")
                .or_else(|| address("url"))
                .and_then(|address| key.page_at(address.as_str()?)),
            assignee: match of("assignee") {
                None => None,
                Some(person) if person.is_string() || object(person).is_some() => {
                    Some(person_of(Some(person)).to_string())
                }
                Some(_) => return None,
            },
            comments,
            comment_count,
            is_handed_off: false,
            parent: match of("parent") {
                None => None,
                Some(Value::String(parent)) => written_key(parent),
                Some(parent) => match object(parent)?.get("key") {
                    None | Some(Value::Null) => None,
                    Some(parent) => written_key(parent.as_str()?),
                },
            },
            sprint: of("sprint").and_then(sprint_of),
            status: match of("status") {
                None => None,
                Some(status) => Some(status_of(status)?),
            },
            summary: match of("summary") {
                None => None,
                Some(summary) => Some(short(summary.as_str()?)),
            },
            updated_at: maybe_instant(of("updated").or_else(|| of("updatedAt")).map(with_colon).as_ref())?,
        };
        Some(Self {
            issue,
            needs_site: own.is_some_and(|own| own.contains(SERVICES)),
        })
    }
}

/// An object, and not what stands for a number out of range.
fn object(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object().filter(|_| !is_out_of_range(value))
}

fn short(text: &str) -> String {
    cut(text, MAX_SHORT).into_owned()
}

/// Jira writes the offset of a date without a colon: `+0200`.
fn with_colon(date: &Value) -> Value {
    let Some(text) = date.as_str() else {
        return date.clone();
    };
    let offset = text.len().checked_sub(5).and_then(|at| text.split_at_checked(at));
    let is_offset = |offset: &str| {
        let digits = offset.strip_prefix(['+', '-']);
        digits.is_some_and(|digits| digits.bytes().all(|byte| byte.is_ascii_digit()))
    };
    match offset {
        Some((time, offset)) if is_offset(offset) => {
            let (hours, minutes) = offset.split_at(3);
            format!("{time}{hours}:{minutes}").into()
        }
        _ => date.clone(),
    }
}

/// The name of a person, and never an address: of one only what is before the `@` stays.
fn person_of(person: Option<&Value>) -> CutText {
    let name = match person {
        Some(Value::String(name)) => name,
        Some(Value::Object(person)) => {
            let names = ["displayName", "name", "emailAddress"].into_iter();
            let mut names = names.filter_map(|name| person.get(name)?.as_str());
            names.next().unwrap_or_default()
        }
        _ => "",
    };
    let name = trimmed(name);
    let name = name.split('@').next().map(trimmed).unwrap_or_default();
    let name = CutText::new(name, MAX_PERSON).trimmed();
    if name.is_empty() {
        return CutText::new(SOMEONE, MAX_PERSON);
    }
    name
}

/// An object with a name, or a name alone.
fn status_of(status: &Value) -> Option<Status> {
    let (name, category) = match status {
        Value::String(name) => (&**name, StatusCategory::Unknown),
        Value::Object(status) => {
            let category = status.get("statusCategory").and_then(Value::as_object);
            (
                status.get("name")?.as_str()?,
                category.map_or(StatusCategory::Unknown, category_of),
            )
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Array(_) => return None,
    };
    Some(Status {
        name: short(name),
        category,
    })
}

/// Its key is the same in every language, and its name is not.
fn category_of(category: &Map<String, Value>) -> StatusCategory {
    let text = |name: &str| category.get(name).and_then(Value::as_str).map(str::to_lowercase);
    let by_key = text("key").and_then(|key| match &*key {
        "done" => Some(StatusCategory::Done),
        "indeterminate" => Some(StatusCategory::InProgress),
        "new" => Some(StatusCategory::Todo),
        "undefined" => Some(StatusCategory::Unknown),
        _ => None,
    });
    let by_name = || {
        text("name").and_then(|name| match &*name {
            "done" => Some(StatusCategory::Done),
            "in progress" => Some(StatusCategory::InProgress),
            "to do" => Some(StatusCategory::Todo),
            _ => None,
        })
    };
    by_key.or_else(by_name).unwrap_or(StatusCategory::Unknown)
}

/// A name, an object with one, or a list of these, whose last one is the current one.
fn sprint_of(sprint: &Value) -> Option<String> {
    if let Value::String(name) = sprint {
        return Some(short(name));
    }
    let current = sprint.as_array().map_or(Some(sprint), |sprints| sprints.last())?;
    current.as_object()?.get("name")?.as_str().map(short)
}

/// The newest comments, the newest first, and how many there are. `None` when one of them is no comment, or has no date.
fn comments_of(container: &Value) -> Option<(Vec<Comment>, u64)> {
    let (comments, total) = match container {
        Value::Array(comments) => (comments, None),
        Value::Object(container) => (container.get("comments")?.as_array()?, container.get("total")),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => return None,
    };
    let given = u64::try_from(comments.len()).ok()?;
    let comments = comments
        .iter()
        .enumerate()
        .map(|(at, comment)| comment_of(at, comment.as_object()?));
    let mut comments = comments.collect::<Option<Vec<_>>>()?;
    comments.sort_by_key(|comment| std::cmp::Reverse(comment.created_at));
    comments.truncate(MAX_COMMENTS);
    Some((comments, total.and_then(whole_number).unwrap_or(given)))
}

fn comment_of(at: usize, comment: &Map<String, Value>) -> Option<Comment> {
    let of = |name: &str| comment.get(name).filter(|value| !value.is_null());
    let created_at = with_colon(of("created").or_else(|| of("createdAt"))?);
    Some(Comment {
        author: person_of(of("author")),
        created_at: instant_of(&created_at)?,
        excerpt: excerpt_of(of("body")),
        id: match of("id") {
            Some(Value::String(id)) if !id.is_empty() => id.clone(),
            Some(number @ Value::Number(_)) => stringify(number),
            _ => format!("comment-{at}"),
        },
    })
}

fn excerpt_of(body: Option<&Value>) -> CutText {
    let text = match body {
        Some(Value::String(text)) => text.clone(),
        Some(body) => {
            let mut document = Document::default();
            document.visit(body, 0);
            document.texts.join(" ")
        }
        None => String::new(),
    };
    CutText::new(&single_spaced(&text), MAX_EXCERPT)
}

/// The texts in a document of Atlassian, as far as they are read.
#[derive(Default)]
struct Document<'a> {
    texts: Vec<&'a str>,
    parts: usize,
    /// The UTF-16 units of the texts, with a blank for each.
    units: usize,
}

impl<'a> Document<'a> {
    fn visit(&mut self, part: &'a Value, depth: usize) {
        if self.parts >= MAX_PARTS || depth > MAX_DEPTH || self.units >= MAX_EXCERPT {
            return;
        }
        self.parts += 1;
        match part {
            Value::Array(parts) => {
                for part in parts {
                    self.visit(part, depth + 1);
                }
            }
            Value::Object(part) => {
                // The name of whoever is mentioned is in the attributes.
                let mentioned = || part.get("attrs")?.as_object()?.get("text")?.as_str();
                if let Some(text) = part.get("text").and_then(Value::as_str).or_else(mentioned) {
                    self.texts.push(text);
                    self.units += text.encode_utf16().count() + 1;
                }
                // One that is not there counts as well.
                self.visit(part.get("content").unwrap_or(&Value::Null), depth + 1);
            }
            Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
        }
    }
}

/// The site that `acli jira auth status` says the login is for: a line with nothing but `Site:` and a host of Atlassian,
/// which may also stand on a later line when nothing is in between.
///
/// Each part of the text is gone over at most a few times, however often it says `Site:`.
pub(super) fn site_of(status: &str) -> Option<String> {
    let mut rest = status;
    loop {
        // The end of a line is a blank as well.
        let line = rest.trim_start_matches(is_blank);
        if let Some(host) = line.strip_prefix("Site:").and_then(host_alone) {
            return Some(format!("https://{}", host.to_ascii_lowercase()));
        }
        rest = line.get(line.find(is_line_end)?..)?;
    }
}

/// The host of Atlassian that this text begins with, after blanks. `None` when something else is on its line.
fn host_alone(text: &str) -> Option<&str> {
    let text = text.trim_start_matches(is_blank);
    let is_of_host = |character: char| character.is_ascii_alphanumeric() || matches!(character, '.' | '-');
    let (host, after) = text.split_at(text.find(|character| !is_of_host(character)).unwrap_or(text.len()));
    let after = after.trim_start_matches(|character| is_blank(character) && !is_line_end(character));
    let is_alone = after.is_empty() || after.starts_with(is_line_end);
    let is_site = host.strip_suffix(SITES).is_some_and(|name| !name.is_empty());
    (is_alone && is_site).then_some(host)
}

const fn is_line_end(character: char) -> bool {
    matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::{Duration, Instant};

    use ai_usage_domain::jira_issue::{IssueLook, comments_json};
    use ai_usage_domain::json_input;
    use serde::Deserialize;
    use serde_json::json;

    use super::super::look::why_unseen;
    use super::super::search::{Found, found_in, why_none};
    use super::*;
    use crate::http_status::stated_status;

    /// The keys that a search finds, and whether there may be more.
    type Keys = (Vec<String>, bool);

    /// Answers of `acli`, each with what the TypeScript reader makes of it.
    #[derive(Deserialize)]
    struct Answers {
        refusals: Vec<(String, Refused)>,
        searches: Vec<(String, Option<Keys>)>,
        sites: Vec<(String, Option<String>)>,
        views: Vec<(String, Value)>,
    }

    /// How a look and a search end that are refused with an answer: what each one comes to, and what it says.
    #[derive(Debug, Deserialize, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct Refused {
        /// Whether the next looks are not taken any more.
        is_for_all: bool,
        look: (String, String),
        search: (String, String),
        /// The number that both take for the status of HTTP.
        status: Option<String>,
    }

    fn read(view: &str) -> Option<Value> {
        let key = IssueKey::new("KEY-7").unwrap();
        let View { issue, needs_site } = View::of_answer(view, &key)?;
        let mut told = json!({
            "assigneeLabel": issue.assignee, "commentCount": issue.comment_count,
            "comments": comments_json(&issue.comments).unwrap(), "parentKey": issue.parent, "sprint": issue.sprint,
            "status": issue.status.as_ref().map(|status| &*status.name),
            "statusCategory": issue.status.as_ref().map(|status| status.category.as_str()), "summary": issue.summary,
            "updatedAt": issue.updated_at,
        });
        // One of these that says nothing is left out, and is no `null`.
        if let Some(address) = &issue.address {
            told["url"] = address.as_str().into();
        }
        if needs_site {
            told["browserSiteRequired"] = true.into();
        }
        let look = IssueLook {
            machine_id: "desk".to_owned(),
            key,
            looked_at: ai_usage_domain::instant::Instant::parse("2026-07-15T10:00:00.000Z").unwrap(),
            found: Ok(issue),
            message: None,
        };
        if !look.is_storable() {
            told["isTaken"] = false.into();
        }
        Some(told)
    }

    fn refused(answer: &str) -> Refused {
        let look = why_unseen(1, answer);
        let search = why_none(1, answer);
        let body = json_input::from_str::<Value>(answer).unwrap_or_default();
        Refused {
            is_for_all: look.is_for_all,
            look: (look.unseen.as_str().to_owned(), look.message),
            search: (search.outcome.as_str().to_owned(), search.message),
            status: stated_status(&body).map(|status| stringify(&status.into())),
        }
    }

    fn compare(answers: &str) {
        let answers: Answers = json_input::from_str(answers).unwrap();
        for (view, expected) in answers.views {
            assert_eq!(read(&view).unwrap_or_default(), expected, "{view}");
        }
        for (search, expected) in answers.searches {
            let expected = expected.map(|(keys, is_truncated)| Found {
                keys: keys.iter().map(|key| IssueKey::new(key).unwrap()).collect(),
                is_truncated,
            });
            assert_eq!(found_in(&search), expected, "{search}");
        }
        for (status, expected) in answers.sites {
            assert_eq!(site_of(&status), expected, "{status:?}");
        }
        for (answer, expected) in answers.refusals {
            assert_eq!(refused(&answer), expected, "{answer}");
        }
    }

    #[test]
    fn an_answer_of_acli_is_read_as_the_typescript_reader_reads_it() {
        compare(include_str!("../../tests/golden/jira-issue-answers.json"));
    }

    /// As much as `acli` may print. The engine does nothing else meanwhile.
    #[test]
    fn a_site_is_looked_for_in_no_time_whatever_the_status_says() {
        for part in [
            "Site:",
            "Site:\n",
            "Site: ",
            "\n",
            " ",
            "Site:a.atlassian.net x\n",
            "a",
            "Site:\n\n\n\n\n\n\n\n",
        ] {
            let status = part.repeat(512 * 1024 / part.len());
            let started = Instant::now();
            assert_eq!(site_of(&status), None, "{part:?}");
            // It takes a few milliseconds, and minutes when each `Site:` has the whole text read again.
            assert!(started.elapsed() < Duration::from_secs(5), "{part:?}");
        }
    }

    #[test]
    #[ignore = "needs the dependencies of the TypeScript application"]
    fn other_answers_are_read_alike() {
        let seed = std::env::var("SEED").unwrap_or_else(|_| std::process::id().to_string());
        eprintln!("SEED={seed}");
        let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/make-jira-issue-answers.js");
        let home = tempfile::TempDir::new().unwrap();
        let made = std::process::Command::new("bun")
            .arg(generator)
            .args([&seed, "3000"])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
        compare(std::str::from_utf8(&made.stdout).unwrap());
    }
}
