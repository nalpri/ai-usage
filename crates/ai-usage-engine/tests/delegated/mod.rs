//! Work that is handed to a client: what is asked for, what the client does with it, and what an engine keeps of it.
//! Both clients are one script here.
#![allow(
    dead_code,
    unreachable_pub,
    clippy::unwrap_used,
    reason = "each test binary uses a part of it, and a fixture that cannot be made fails its test"
)]

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::Path;

use rusqlite::Connection;
use rusqlite::types::ValueRef;
use serde_json::{Map, Value, json};

/// What an engine keeps of its jobs.
pub const TABLES: [&str; 3] = ["delegation_jobs", "delegation_qualifications", "delegation_evaluations"];
/// What begins so was never given to anything.
const NOBODY: &str = "00000000-";
/// The id of a job or of a qualification that there never was.
pub const UNKNOWN: &str = "00000000-0000-4000-8000-000000000001";

/// What Codex answers when it is asked for itself. Claude Code answers the rest.
const OF_CODEX: &str = r#"case "$(basename "$0") $*" in
'codex --version') say 'codex-cli 0.164.0'; exit ;;
'codex exec --help') say '--cd --skip-git-repo-check --ignore-user-config --sandbox --config --disable --json --color --output-last-message --ignore-rules --output-schema --model'; exit ;;
'codex login status') say 'Logged in using ChatGPT'; exit ;;
esac
"#;

/// Hands in a review as the contract wants it, on behalf of Claude Code.
pub const REVIEW: &str = r#"say '{"type":"result","subtype":"success","is_error":false,"num_turns":4,"session_id":"native-engine-1","usage":{"cache_read_input_tokens":50,"input_tokens":1000,"output_tokens":200},"result":"{\"checks\":[\"read a.txt\"],\"coverage\":{\"notReviewed\":[],\"reviewed\":\"a.txt\"},\"findings\":[{\"detail\":\"A private detail.\",\"evidence\":[{\"line\":2,\"path\":\"a.txt\"}],\"severity\":\"note\",\"title\":\"A private title\"}],\"limits\":[\"no tests were run\"],\"summary\":\"A private summary.\"}"}'
"#;

/// Codex, and Claude Code as it is told to be.
pub fn both(claude: &str) -> String {
    format!("{OF_CODEX}{claude}")
}

/// Asks for a review of this commit.
pub fn request(checkout: &Path, commit: &str) -> Map<String, Value> {
    members(json!({
        "action": "read-only-review",
        "checkout": { "path": checkout },
        "constraints": ["A private constraint"],
        "criteria": ["A private criterion"],
        "objective": "A private objective",
        "schemaVersion": 1,
        "scope": { "commit": commit, "kind": "commit" },
        "taskCategory": "correctness",
    }))
}

pub fn choice(qualification_id: &str, route_id: &str) -> Map<String, Value> {
    members(json!({
        "kind": "choice",
        "qualificationId": qualification_id,
        "routeId": route_id,
        "selectorVersion": "calling-model/test",
    }))
}

fn members(value: Value) -> Map<String, Value> {
    let Value::Object(members) = value else {
        unreachable!("it is written as an object");
    };
    members
}

/// Everything in a table, in the order in which it came there.
pub fn rows(database: &Path, table: &str) -> Vec<Map<String, Value>> {
    let store = Connection::open(database).unwrap();
    let mut rows = store.prepare(&format!("SELECT * FROM {table} ORDER BY rowid")).unwrap();
    let names: Vec<String> = rows.column_names().map(str::to_owned).collect();
    let rows = rows.query_map([], |row| {
        let mut columns = Map::new();
        for (place, name) in names.iter().enumerate() {
            let value = match row.get_ref(place)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(number) => json!(number),
                ValueRef::Real(number) => json!(number),
                ValueRef::Text(text) | ValueRef::Blob(text) => json!(std::str::from_utf8(text).unwrap()),
            };
            columns.insert(name.clone(), value);
        }
        Ok(columns)
    });
    rows.unwrap().map(Result::unwrap).collect()
}

/// What is never the same twice, under names that say in which order it was seen: `<id 1>` is an id or a digest, for a
/// digest covers the path of the checkout, and so does the revision of the settings.
pub struct Names {
    ids: Vec<String>,
    root: String,
}

impl Names {
    /// For a machine that has all its files in `root`.
    pub fn new(root: &Path) -> Self {
        Self {
            ids: Vec::new(),
            root: root.to_str().unwrap().to_owned(),
        }
    }

    pub fn plain(&mut self, text: &str) -> String {
        let text = text.replace(&self.root, "<root>");
        let (mut plain, mut rest) = (String::new(), &*text);
        while !rest.is_empty() {
            if let Some((id, after)) = id_at_the_start_of(rest) {
                if id.starts_with(NOBODY) {
                    plain.push_str(id);
                } else {
                    write!(plain, "<id {}>", self.place_of(id)).unwrap();
                }
                rest = after;
            } else if let Some((before, revision, after)) = revision_soon_in(rest) {
                write!(plain, "{before}<id {}>", self.place_of(revision)).unwrap();
                rest = after;
            } else if let Some(after) = rest.strip_prefix("pid=").filter(|after| begins_with_a_digit(after)) {
                plain.push_str("pid=<pid>");
                rest = after.trim_start_matches(|digit: char| digit.is_ascii_digit());
            } else if let Some(after) = rest.strip_prefix("(pid ").filter(|after| begins_with_a_digit(after)) {
                plain.push_str("(pid <pid>)");
                rest = after.split_once(')').unwrap().1;
            } else {
                let mut letters = rest.chars();
                plain.extend(letters.next());
                rest = letters.as_str();
            }
        }
        plain
    }

    fn place_of(&mut self, id: &str) -> usize {
        let known = self.ids.iter().position(|known| known == id);
        known.map_or_else(
            || {
                self.ids.push(id.to_owned());
                self.ids.len()
            },
            |known| known + 1,
        )
    }

    pub fn plainly(&mut self, value: &Value) -> Value {
        serde_json::from_str(&self.plain(&sorted(value).to_string())).unwrap()
    }

    /// The other way round.
    pub fn real(&self, text: &str) -> String {
        let text = text.replace("<root>", &self.root);
        let ids = self.ids.iter().enumerate();
        ids.fold(text, |text, (place, id)| {
            text.replace(&format!("<id {}>", place + 1), id)
        })
    }

    pub fn really(&self, value: &Value) -> Value {
        serde_json::from_str(&self.real(&value.to_string())).unwrap()
    }
}

fn begins_with_a_digit(text: &str) -> bool {
    text.starts_with(|first: char| first.is_ascii_digit())
}

fn is_hex(byte: u8) -> bool {
    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
}

/// The revision of the settings, when the text begins with its name, between what stands before and after it. It is as
/// short as other digests that are always the same.
fn revision_soon_in(text: &str) -> Option<(&str, &str, &str)> {
    let mut names = ["policyRevision", "policy_revision"].into_iter();
    let after = names.find_map(|name| text.strip_prefix(name))?;
    let value = after.trim_start_matches(['\\', '"', ':']);
    let (revision, rest) = value.split_at_checked(16)?;
    let (before, _) = text.split_at_checked(text.len() - value.len())?;
    revision.bytes().all(is_hex).then_some((before, revision, rest))
}

/// With what comes after it.
fn id_at_the_start_of(text: &str) -> Option<(&str, &str)> {
    let is_of_an_id = |(place, byte)| {
        if matches!(place, 8 | 13 | 18 | 23) {
            byte == b'-'
        } else {
            is_hex(byte)
        }
    };
    let id = text.split_at_checked(36);
    let id = id.filter(|(id, _)| id.bytes().enumerate().all(is_of_an_id));
    let digest = || {
        text.split_at_checked(64)
            .filter(|(digest, _)| digest.bytes().all(is_hex))
    };
    id.or_else(digest)
}

/// With the members of every object in one order, so that what is seen first does not depend on who wrote it.
fn sorted(value: &Value) -> Value {
    match value {
        Value::Object(members) => {
            let members: BTreeMap<_, _> = members
                .iter()
                .map(|(name, value)| (name.clone(), sorted(value)))
                .collect();
            Value::Object(members.into_iter().collect())
        }
        Value::Array(entries) => entries.iter().map(sorted).collect(),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => value.clone(),
    }
}
