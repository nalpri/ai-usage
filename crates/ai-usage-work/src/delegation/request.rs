//! What a caller asks to have reviewed, and which route it chose: read strictly, within bounds, before anything else
//! looks at it, and digested so that the engine tells the same work from another request.
//!
//! What a caller says of itself is kept with the request. It is no part of the digest, and it allows nothing.

use ai_usage_domain::delegation::TaskCategory;
use ai_usage_domain::json_output::{canonical, sha256_hex};
use serde_json::{Map, Value, json};

use crate::issues::{Issue, Issues, printable, record, text_reason, unknown_members, words};

pub(crate) const MAX_CHECKOUT_PATH: usize = 4_096;
const MAX_CLIENT_CORRELATION: usize = 128;
const MAX_CLIENT_NAME: usize = 64;
const MAX_CLIENT_SESSION: usize = 256;
const MAX_OBJECTIVE: usize = 2_000;
const MAX_REVISION: usize = 256;
const CONSTRAINTS: TextList = TextList {
    characters: 500,
    entries: 12,
};
const CRITERIA: TextList = TextList {
    characters: 500,
    entries: 12,
};

pub const SCHEMA_VERSION: u8 = 1;
/// The only thing that a worker is started for.
pub const ACTION: &str = "read-only-review";
/// Named in the contract so that a request for them is refused in words of their own.
const RESERVED_ACTIONS: [&str; 3] = ["code-change", "commit", "publish"];
/// Nothing holds changes still that nobody committed.
const RESERVED_SCOPE: &str = "working-tree";

const REQUEST_MEMBERS: [&str; 10] = [
    "action",
    "checkout",
    "client",
    "constraints",
    "criteria",
    "objective",
    "retryOf",
    "schemaVersion",
    "scope",
    "taskCategory",
];

/// A review that somebody asks for.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Request {
    /// An absolute path, without a slash that says nothing.
    pub checkout: String,
    pub client: Option<Client>,
    pub constraints: Vec<String>,
    pub criteria: Vec<String>,
    pub objective: String,
    /// The job that this one tries again.
    pub retry_of: Option<String>,
    pub scope: Scope,
    pub task_category: TaskCategory,
}

/// What a caller says of itself.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Client {
    pub correlation_id: Option<String>,
    pub name: Option<String>,
    pub session_ref: Option<String>,
}

/// The commits to look at, as the caller names them. The engine finds out which ones they are.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Scope {
    Commit { commit: String },
    Range { base: String, head: String },
}

/// Why a request is not taken.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NoRequest {
    /// Each thing that is wrong with it.
    Invalid(Vec<Issue>),
    /// It asks for something that this version knows and does not do.
    UnsupportedAction(String),
    UnsupportedScope(String),
}

impl Request {
    pub fn read(value: &Value) -> Result<Self, NoRequest> {
        let Some(members) = record(value) else {
            let mut issues = Issues::default();
            issues.add("", "must be an object");
            return Err(NoRequest::Invalid(issues.into_vec()));
        };
        let member = |name: &str| members.get(name);
        if let Some(action) = member("action")
            .and_then(Value::as_str)
            .filter(|action| RESERVED_ACTIONS.contains(action))
        {
            return Err(NoRequest::UnsupportedAction(format!(
                "Action '{action}' is not executed by this version; the supported action is '{ACTION}'."
            )));
        }
        let scope = member("scope").and_then(record);
        if scope.and_then(|scope| scope.get("kind")).and_then(Value::as_str) == Some(RESERVED_SCOPE) {
            return Err(NoRequest::UnsupportedScope(format!(
                "Scope '{RESERVED_SCOPE}' cannot be frozen for a worker; the supported scopes are 'commit', 'range' \
                 (committed objects only)."
            )));
        }

        let mut issues = Issues::default();
        if let Some(unknown) = unknown_members(members, &REQUEST_MEMBERS) {
            issues.add("", format!("unknown field(s): {unknown}"));
        }
        if member("schemaVersion").and_then(Value::as_f64) != Some(f64::from(SCHEMA_VERSION)) {
            issues.add("schemaVersion", format!("must be {SCHEMA_VERSION}"));
        }
        if member("action").and_then(Value::as_str) != Some(ACTION) {
            issues.add("action", format!("must be '{ACTION}'"));
        }
        let category = member("taskCategory")
            .and_then(Value::as_str)
            .and_then(TaskCategory::parse);
        if category.is_none() {
            issues.add("taskCategory", format!("must be one of {}", words::<TaskCategory>()));
        }
        let objective = member("objective").and_then(|objective| printable(objective, MAX_OBJECTIVE));
        if objective.is_none() {
            issues.add("objective", text_reason(MAX_OBJECTIVE));
        }
        let checkout = read_checkout(member("checkout"), &mut issues);
        let scope = match scope {
            Some(scope) => read_scope(scope, &mut issues),
            None => {
                issues.add("scope", "must be an object with a kind");
                None
            }
        };
        let criteria = CRITERIA.read(member("criteria"), "criteria", &mut issues);
        let constraints = CONSTRAINTS.read(member("constraints"), "constraints", &mut issues);
        let retry_of = member("retryOf").map(|job| job.as_str().filter(|job| is_uuid(job)));
        if retry_of == Some(None) {
            issues.add("retryOf", "must be the lowercase UUID of an earlier job");
        }
        let client = member("client").map(|client| read_client(client, &mut issues));

        let issues = issues.into_vec();
        match (category, objective, checkout, scope, criteria, constraints) {
            (Some(task_category), Some(objective), Some(path), Some(scope), Some(criteria), Some(constraints))
                if issues.is_empty() =>
            {
                Ok(Self {
                    checkout: path,
                    client,
                    constraints,
                    criteria,
                    objective: objective.to_owned(),
                    retry_of: retry_of.flatten().map(str::to_owned),
                    scope,
                    task_category,
                })
            }
            _ => Err(NoRequest::Invalid(issues)),
        }
    }

    /// As it is stored and shown.
    pub fn to_value(&self) -> Value {
        let mut request = self.work();
        if let Some(client) = &self.client {
            let said = [
                ("correlationId", &client.correlation_id),
                ("name", &client.name),
                ("sessionRef", &client.session_ref),
            ];
            let said = said
                .into_iter()
                .filter_map(|(name, text)| Some((name.to_owned(), Value::from(text.as_deref()?))));
            request["client"] = Value::Object(said.collect());
        }
        request
    }

    /// Tells the work that is asked for from any other, whoever asks for it. Two texts that differ only in half of a
    /// character are one here, and are the same bytes for whoever carries the work out.
    pub fn digest(&self) -> String {
        sha256_hex(&canonical(&self.work()))
    }

    fn work(&self) -> Value {
        let mut work = json!({
            "action": ACTION,
            "checkout": { "path": self.checkout },
            "constraints": self.constraints,
            "criteria": self.criteria,
            "objective": self.objective,
            "schemaVersion": SCHEMA_VERSION,
            "scope": match &self.scope {
                Scope::Commit { commit } => json!({ "commit": commit, "kind": "commit" }),
                Scope::Range { base, head } => json!({ "base": base, "head": head, "kind": "range" }),
            },
            "taskCategory": self.task_category,
        });
        if let Some(job) = &self.retry_of {
            work["retryOf"] = Value::from(job.as_str());
        }
        work
    }
}

fn read_checkout(value: Option<&Value>, issues: &mut Issues) -> Option<String> {
    let Some(checkout) = value.and_then(record) else {
        issues.add("checkout", "must be an object with a path");
        return None;
    };
    if let Some(unknown) = unknown_members(checkout, &["path"]) {
        issues.add("checkout", format!("unknown field(s): {unknown}"));
        return None;
    }
    let path = checkout.get("path").and_then(checkout_path);
    if path.is_none() {
        issues.add(
            "checkout.path",
            format!("must be an absolute path of at most {MAX_CHECKOUT_PATH} characters without . or .. segments"),
        );
    }
    path
}

/// An absolute path without the slashes that say nothing. One with `.` or `..` is none, because whether it is allowed is
/// told from its text.
pub(crate) fn checkout_path(value: &Value) -> Option<String> {
    let path = printable(value, MAX_CHECKOUT_PATH).filter(|path| path.starts_with('/'))?;
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    let is_plain = parts.iter().all(|part| !matches!(*part, "." | ".."));
    is_plain.then(|| format!("/{}", parts.join("/")))
}

/// Whether a path is written as [`checkout_path`] writes it, so that no other text names the same place.
pub(crate) fn is_checkout_path(path: &str) -> bool {
    checkout_path(&Value::from(path)).as_deref() == Some(path)
}

fn read_scope(scope: &Map<String, Value>, issues: &mut Issues) -> Option<Scope> {
    let revision = |name: &str, issues: &mut Issues| {
        let revision = scope.get(name).and_then(Value::as_str).filter(|text| is_revision(text));
        if revision.is_none() {
            issues.add(
                format!("scope.{name}"),
                format!(
                    "must be a Git revision of at most {MAX_REVISION} characters (letters, digits, ._/@{{}}^~+-) not \
                     starting with '-'"
                ),
            );
        }
        revision.map(str::to_owned)
    };
    let kind = scope.get("kind").and_then(Value::as_str);
    let known: &[&str] = match kind {
        Some("commit") => &["commit", "kind"],
        Some("range") => &["base", "head", "kind"],
        _ => {
            issues.add("scope.kind", "must be one of 'commit', 'range'");
            return None;
        }
    };
    let kind = kind?;
    if let Some(unknown) = unknown_members(scope, known) {
        issues.add("scope", format!("unknown field(s) for a {kind} scope: {unknown}"));
        return None;
    }
    if kind == "commit" {
        return Some(Scope::Commit {
            commit: revision("commit", issues)?,
        });
    }
    let (base, head) = (revision("base", issues), revision("head", issues));
    Some(Scope::Range {
        base: base?,
        head: head?,
    })
}

/// A revision that Git finds out about itself. It is never an option.
fn is_revision(text: &str) -> bool {
    (1..=MAX_REVISION).contains(&text.len())
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._/@{}^~+-".contains(&byte))
}

fn read_client(value: &Value, issues: &mut Issues) -> Client {
    let Some(client) = record(value) else {
        issues.add("client", "must be an object");
        return Client::default();
    };
    if let Some(unknown) = unknown_members(client, &["correlationId", "name", "sessionRef"]) {
        issues.add("client", format!("unknown field(s): {unknown}"));
        return Client::default();
    }
    let mut text = |name: &str, maximum: usize| {
        let text = printable(client.get(name)?, maximum);
        if text.is_none() {
            issues.add(format!("client.{name}"), text_reason(maximum));
        }
        text.map(str::to_owned)
    };
    Client {
        correlation_id: text("correlationId", MAX_CLIENT_CORRELATION),
        name: text("name", MAX_CLIENT_NAME),
        session_ref: text("sessionRef", MAX_CLIENT_SESSION),
    }
}

/// A list of texts, both within bounds.
pub(super) struct TextList {
    pub(super) characters: usize,
    pub(super) entries: usize,
}

impl TextList {
    /// How many there are is looked at first. Of the texts that are none only the first one is told.
    pub(super) fn read(&self, value: Option<&Value>, path: &str, issues: &mut Issues) -> Option<Vec<String>> {
        let Some(entries) = value.and_then(Value::as_array) else {
            issues.add(path, "must be an array of strings");
            return None;
        };
        if entries.len() > self.entries {
            issues.add(path, format!("must list at most {} entries", self.entries));
            return None;
        }
        let mut texts = Vec::with_capacity(entries.len());
        for (index, entry) in entries.iter().enumerate() {
            let Some(text) = printable(entry, self.characters) else {
                issues.add(format!("{path}[{index}]"), text_reason(self.characters));
                return None;
            };
            texts.push(text.to_owned());
        }
        Some(texts)
    }
}

/// Lower-case, as they are made. The same one in capitals is another text.
pub(super) fn is_uuid(text: &str) -> bool {
    const HYPHENS: [usize; 4] = [8, 13, 18, 23];
    text.len() == 36
        && text.bytes().enumerate().all(|(index, byte)| {
            if HYPHENS.contains(&index) {
                byte == b'-'
            } else {
                matches!(byte, b'0'..=b'9' | b'a'..=b'f')
            }
        })
}
