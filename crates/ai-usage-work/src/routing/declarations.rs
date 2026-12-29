//! The accounts that the settings declare for reviews: which client, whose account, which models, and for what.
//!
//! A wrong entry is told with its place and left out. Its neighbours stay.

use std::collections::HashSet;

use ai_usage_domain::executor::{ExecutorHarness, FINGERPRINT_DIGITS, is_fingerprint};
use ai_usage_domain::instant::Instant;
use ai_usage_domain::text::trimmed;
use jiff::tz::TimeZone;
use serde_json::{Map, Value, json};

use crate::issues::{Here, Issue, Issues, LOST_TEXT, has_lost_text, moment, printable, record, unknown_members};

const MAX_ENTRIES: usize = 64;
const MAX_ALTERNATES: usize = 8;
const MAX_TARGETS: usize = 32;
/// In UTF-16 units, as every length of a text here.
const MAX_TEXT: usize = 256;
const REVIEW: &str = "read-only-review";
const REVIEW_CAPABLE: &str = "review-capable";

const KNOWN: [&str; 13] = [
    "accountFingerprint",
    "accountScope",
    "alternateModels",
    "authorization",
    "capabilities",
    "declaredAt",
    "effort",
    "harness",
    "machineId",
    "model",
    "quality",
    "subscription",
    "targets",
];

/// One account of a client on one machine. It is known by these three.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Declaration {
    /// The digest of the account that the client is to be signed in to.
    pub account_fingerprint: Option<String>,
    pub account_scope: String,
    /// More models of the same account, the preferred one first. They share its limits.
    pub alternate_models: Vec<String>,
    /// Whether its owner says that it can review without writing.
    pub can_review: bool,
    pub declared_at: Instant,
    pub effort: Option<String>,
    pub harness: ExecutorHarness,
    /// Whether it may review at all. An account can be declared to say that it may not.
    pub is_allowed: bool,
    /// Whether it is paid by the month, and not by what a review uses.
    pub is_subscription: bool,
    pub machine_id: String,
    pub model: Option<String>,
    pub targets: Vec<DeclaredTarget>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DeclaredTarget {
    AnyLocalSession,
    /// What has the name of this project.
    Project(String),
}

impl Declaration {
    /// The entries of `routing.executors`, and what is wrong with the others.
    pub fn read_all(entries: &[Value], here: Here<'_>) -> (Vec<Self>, Vec<Issue>) {
        let mut issues = Issues::default();
        // Those that are too many are left out anyway, whatever they say.
        if entries.iter().take(MAX_ENTRIES).any(has_lost_text) {
            issues.add("routing.executors", LOST_TEXT);
            return (Vec::new(), issues.into_vec());
        }
        let mut kept: Vec<(usize, Self)> = Vec::new();
        for (index, entry) in entries.iter().enumerate() {
            let path = format!("routing.executors[{index}]");
            if index >= MAX_ENTRIES {
                issues.add(path, format!("exceeds the {MAX_ENTRIES}-entry bound; ignored"));
                continue;
            }
            let before = issues.len();
            let declaration = Self::read(entry, &path, here, &mut issues);
            let Some(declaration) = declaration.filter(|_| issues.len() == before) else {
                continue;
            };
            if let Some((first, _)) = kept.iter().find(|(_, other)| other.id() == declaration.id()) {
                issues.add(
                    path,
                    format!("duplicates executors[{first}] (same machineId, harness and accountScope); ignored"),
                );
                continue;
            }
            kept.push((index, declaration));
        }
        let declarations = kept.into_iter().map(|(_, declaration)| declaration).collect();
        (declarations, issues.into_vec())
    }

    /// Everything that is wrong is told, in the order of the TypeScript application, before the entry is left out.
    fn read(entry: &Value, path: &str, here: Here<'_>, issues: &mut Issues) -> Option<Self> {
        let Some(members) = record(entry) else {
            issues.add(path, "must be an object");
            return None;
        };
        if let Some(unknown) = unknown_members(members, &KNOWN) {
            issues.add(path, format!("unknown field(s): {unknown}"));
        }
        let mut entry = Entry { issues, members, path };
        let harness = entry.word("harness", "must be 'claude-code' or 'codex'", ExecutorHarness::parse);
        let account_scope = entry.text("accountScope");
        let machine_id = match (entry.members.get("machineId"), here.machine) {
            (Some(_), _) => entry.text("machineId"),
            (None, Some(machine)) => Some(machine.to_owned()),
            (None, None) => {
                entry.wrong("machineId", "is required because no local machine identity is known");
                None
            }
        };
        let is_allowed = entry.either("authorization", "allowed", "forbidden");
        let targets = entry.targets();
        let is_subscription = entry.either("subscription", "verified", "api");
        let can_review = entry.capabilities();
        let is_good_enough = entry.word("quality", "must be 'review-capable'", |word| {
            (word == REVIEW_CAPABLE).then_some(())
        });
        let model = entry.optional_text("model");
        let alternate_models = entry.alternate_models(model.as_deref());
        let effort = entry.optional_text("effort");
        let account_fingerprint = entry.fingerprint();
        let declared_at = entry.declared_at(here.zone);
        is_good_enough?;
        Some(Self {
            account_fingerprint,
            account_scope: account_scope?,
            alternate_models,
            can_review: can_review?,
            declared_at: declared_at?,
            effort,
            harness: harness?,
            is_allowed: is_allowed?,
            is_subscription: is_subscription?,
            machine_id: machine_id?,
            model,
            targets: targets?,
        })
    }

    /// As the settings write it, for the machine that it was read for.
    pub fn to_value(&self) -> Value {
        let targets: Vec<Value> = self
            .targets
            .iter()
            .map(|target| match target {
                DeclaredTarget::AnyLocalSession => json!({ "kind": "any-local-session" }),
                DeclaredTarget::Project(project) => json!({ "kind": "project", "projectLabel": project }),
            })
            .collect();
        let mut entry = json!({
            "accountScope": self.account_scope,
            "authorization": if self.is_allowed { "allowed" } else { "forbidden" },
            "capabilities": self.can_review.then_some(REVIEW).into_iter().collect::<Vec<_>>(),
            "declaredAt": self.declared_at,
            "effort": self.effort,
            "harness": self.harness,
            "machineId": self.machine_id,
            "model": self.model,
            "quality": REVIEW_CAPABLE,
            "subscription": if self.is_subscription { "verified" } else { "api" },
            "targets": targets,
        });
        // Both are left out when there is none.
        if let Some(fingerprint) = &self.account_fingerprint {
            entry["accountFingerprint"] = json!(fingerprint);
        }
        if !self.alternate_models.is_empty() {
            entry["alternateModels"] = json!(self.alternate_models);
        }
        entry
    }

    pub(super) fn id(&self) -> (&str, ExecutorHarness, &str) {
        (&self.machine_id, self.harness, &self.account_scope)
    }

    /// The preferred model first. `None` is whatever the client takes by itself.
    pub(super) fn models(&self) -> impl Iterator<Item = Option<&str>> {
        std::iter::once(self.model.as_deref()).chain(self.alternate_models.iter().map(|model| Some(model.as_str())))
    }
}

struct Entry<'a> {
    issues: &'a mut Issues,
    members: &'a Map<String, Value>,
    path: &'a str,
}

fn text_reason() -> String {
    format!("must be a non-empty string of at most {MAX_TEXT} characters")
}

impl Entry<'_> {
    fn wrong(&mut self, member: &str, reason: impl Into<String>) {
        self.issues.add(format!("{}.{member}", self.path), reason);
    }

    fn word<T>(&mut self, member: &str, reason: &str, read: impl Fn(&str) -> Option<T>) -> Option<T> {
        let read = self.members.get(member).and_then(Value::as_str).and_then(read);
        if read.is_none() {
            self.wrong(member, reason);
        }
        read
    }

    /// Whether it is the first of two words.
    fn either(&mut self, member: &str, yes: &str, no: &str) -> Option<bool> {
        self.word(member, &format!("must be '{yes}' or '{no}'"), |word| {
            (word == yes || word == no).then_some(word == yes)
        })
    }

    fn text(&mut self, member: &str) -> Option<String> {
        let text = self.members.get(member).and_then(|value| printable(value, MAX_TEXT));
        let text = text.map(str::to_owned);
        if text.is_none() {
            self.wrong(member, text_reason());
        }
        text
    }

    fn optional_text(&mut self, member: &str) -> Option<String> {
        match self.members.get(member) {
            None | Some(Value::Null) => None,
            Some(_) => self.text(member),
        }
    }

    fn targets(&mut self) -> Option<Vec<DeclaredTarget>> {
        let list = self.members.get("targets").and_then(Value::as_array);
        let Some(list) = list.filter(|list| !list.is_empty()) else {
            self.wrong("targets", "must be a non-empty array of targets");
            return None;
        };
        if list.len() > MAX_TARGETS {
            self.wrong("targets", format!("must declare at most {MAX_TARGETS} targets"));
            return None;
        }
        let read: Vec<_> = list
            .iter()
            .enumerate()
            .map(|(index, target)| self.target(index, target))
            .collect();
        read.into_iter().collect()
    }

    fn target(&mut self, index: usize, target: &Value) -> Option<DeclaredTarget> {
        let place = format!("targets[{index}]");
        let Some(members) = record(target) else {
            self.wrong(&place, "must be an object with a kind");
            return None;
        };
        let known: &[&str] = match members.get("kind").and_then(Value::as_str) {
            Some("any-local-session") => &["kind"],
            Some("project") => &["kind", "projectLabel"],
            _ => {
                self.wrong(&format!("{place}.kind"), "must be 'any-local-session' or 'project'");
                return None;
            }
        };
        if let Some(unknown) = unknown_members(members, known) {
            self.wrong(&place, format!("unknown field(s): {unknown}"));
            return None;
        }
        if known.len() == 1 {
            return Some(DeclaredTarget::AnyLocalSession);
        }
        let project = members.get("projectLabel").and_then(|value| printable(value, MAX_TEXT));
        if project.is_none() {
            self.wrong(&format!("{place}.projectLabel"), text_reason());
        }
        project.map(|project| DeclaredTarget::Project(project.to_owned()))
    }

    fn capabilities(&mut self) -> Option<bool> {
        let Some(list) = self.members.get("capabilities").and_then(Value::as_array) else {
            self.wrong("capabilities", "must be an array of capabilities ('read-only-review')");
            return None;
        };
        if let Some(index) = list.iter().position(|entry| entry != REVIEW) {
            self.wrong(&format!("capabilities[{index}]"), "must be 'read-only-review'");
            return None;
        }
        Some(!list.is_empty())
    }

    /// Two names of one model are one, however they are written.
    fn alternate_models(&mut self, model: Option<&str>) -> Vec<String> {
        const MEMBER: &str = "alternateModels";
        let Some(value) = self.members.get(MEMBER) else {
            return Vec::new();
        };
        let Some(list) = value.as_array().filter(|list| list.len() <= MAX_ALTERNATES) else {
            self.wrong(
                MEMBER,
                format!("must be an array of at most {MAX_ALTERNATES} model names"),
            );
            return Vec::new();
        };
        if !list.is_empty() && model.is_none() {
            self.wrong(MEMBER, "requires model: alternates follow the preferred model");
            return Vec::new();
        }
        let same = |model: &str| trimmed(model).to_lowercase();
        let mut seen: HashSet<String> = model.map(same).into_iter().collect();
        let mut models = Vec::new();
        for (index, entry) in list.iter().enumerate() {
            let place = format!("{MEMBER}[{index}]");
            let Some(model) = printable(entry, MAX_TEXT) else {
                self.wrong(&place, text_reason());
                return Vec::new();
            };
            if !seen.insert(same(model)) {
                self.wrong(&place, "repeats model or an earlier alternate");
                return Vec::new();
            }
            models.push(model.to_owned());
        }
        models
    }

    fn fingerprint(&mut self) -> Option<String> {
        const MEMBER: &str = "accountFingerprint";
        let value = self.members.get(MEMBER)?;
        let fingerprint = value.as_str().filter(|text| is_fingerprint(text)).map(str::to_owned);
        if fingerprint.is_none() {
            self.wrong(
                MEMBER,
                format!(
                    "must be the {FINGERPRINT_DIGITS}-character lowercase hexadecimal fingerprint the Work view shows"
                ),
            );
        }
        fingerprint
    }

    /// People write it by hand, so any date with a time is one.
    fn declared_at(&mut self, zone: &TimeZone) -> Option<Instant> {
        let at = self.members.get("declaredAt").and_then(|value| moment(value, zone));
        if at.is_none() {
            self.wrong("declaredAt", "is required and must be an RFC 3339 date-time");
        }
        at
    }
}
