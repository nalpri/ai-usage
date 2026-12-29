//! The `delegation` section of the settings: what a person declares of the routes, the rules and the models.
//!
//! One entry that is wrong is left out and told, and the others hold.

use ai_usage_domain::delegation::{IdentityEvidence, ModelProvider, RouteContext, RuleEffect, TaskCategory};
use ai_usage_domain::executor::ExecutorHarness;
use ai_usage_domain::json_output::{canonical, sha256_hex};
use ai_usage_domain::text::is_blank;
use ai_usage_domain::vocabulary::Vocabulary;
use jiff::tz::TimeZone;
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::request::checkout_path;
use crate::issues::{Here, Issue, Issues, has_lost_name, lost_name, moment, printable, record, unknown_members, words};

const MAX_ENTRIES: usize = 64;
const MAX_LIST: usize = 16;
const MAX_LONG_TEXT: usize = 500;
const MAX_TEXT: usize = 256;
const MAX_NEAR_RESET_MINUTES: u32 = 7 * 24 * 60;
const MAX_RESERVE_PERCENT: u32 = 90;
const ATTEMPTS: Range = Range { least: 1, most: 5 };
const CONCURRENT: Range = Range { least: 1, most: 8 };
const TTL_SECONDS: Range = Range { least: 60, most: 3_600 };

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Settings {
    pub defaults: Defaults,
    pub models: Vec<Model>,
    pub preferences: Preferences,
    pub routes: Vec<RouteDeclaration>,
    pub rules: Vec<Rule>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Defaults {
    pub identity_evidence: IdentityEvidence,
    pub max_attempts: u32,
    pub max_concurrent_per_pool: u32,
    pub qualification_ttl_seconds: u32,
    pub reserve_percent: f64,
}

impl Default for Defaults {
    fn default() -> Self {
        Self {
            identity_evidence: IdentityEvidence::Declared,
            max_attempts: 2,
            max_concurrent_per_pool: 1,
            qualification_ttl_seconds: 600,
            reserve_percent: 20.0,
        }
    }
}

/// What somebody says of the account that a route runs under.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteDeclaration {
    pub account_scope: String,
    pub context: RouteContext,
    pub harness: ExecutorHarness,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub machine_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_concurrent: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserve_percent: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Rule {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub effect: RuleEffect,
    pub id: String,
    #[serde(rename = "match")]
    pub conditions: Conditions,
    /// Of a rule that requires something, and of no other.
    #[serde(rename = "require", skip_serializing_if = "Option::is_none")]
    pub requirements: Option<Requirements>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routes: Option<RouteSelector>,
}

/// What a checkout has to be for a rule to hold. Without a condition it holds everywhere.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conditions {
    /// This directory, or one below it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkout_path: Option<String>,
    /// As `owner/name`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_author_email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub github_account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub github_owner: Option<String>,
}

/// The routes that a rule is about. A list that is not there leaves none out.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelector {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_scopes: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contexts: Option<Vec<RouteContext>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harnesses: Option<Vec<ExecutorHarness>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub providers: Option<Vec<ModelProvider>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Requirements {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity_evidence: Option<IdentityEvidence>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserve_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_concurrent: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_attempts: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    pub harnesses: Vec<ExecutorHarness>,
    pub models: Vec<String>,
    /// A quota that is given anew within this time is used first.
    pub near_reset_minutes: Option<f64>,
}

/// What somebody says of a model, and when.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub alias: Option<String>,
    pub declared_at: String,
    pub discouraged_for: Vec<TaskCategory>,
    pub harnesses: Vec<ExecutorHarness>,
    pub id: String,
    pub native_id: String,
    pub note: Option<String>,
    pub provider: ModelProvider,
    pub recommended_for: Vec<TaskCategory>,
    pub resolved_version: Option<String>,
}

struct Range {
    least: u32,
    most: u32,
}

/// An object whose members are read one after the other.
struct Members<'a> {
    members: &'a Map<String, Value>,
    path: &'a str,
}

impl Members<'_> {
    /// What is there and wrong is told, and is `None` like what is not there.
    fn optional<T>(
        &self,
        name: &str,
        issues: &mut Issues,
        read: impl FnOnce(&Value) -> Option<T>,
        reason: impl Into<String>,
    ) -> Option<T> {
        let read = read(self.members.get(name)?);
        if read.is_none() {
            issues.add(format!("{}.{name}", self.path), reason);
        }
        read
    }

    fn required<T>(
        &self,
        name: &str,
        issues: &mut Issues,
        read: impl FnOnce(&Value) -> Option<T>,
        reason: impl Into<String>,
    ) -> Option<T> {
        let read = self.members.get(name).and_then(read);
        if read.is_none() {
            issues.add(format!("{}.{name}", self.path), reason);
        }
        read
    }

    /// A text that may be left out, and may be null.
    fn text(&self, name: &str, maximum: usize, issues: &mut Issues) -> Option<String> {
        self.optional(
            name,
            issues,
            |value| or_null(value, |value| owned(value, maximum)),
            text_reason(maximum),
        )
        .flatten()
    }

    fn integer(&self, name: &str, range: &Range, issues: &mut Issues) -> Option<u32> {
        let reason = format!("must be an integer between {} and {}", range.least, range.most);
        self.optional(name, issues, |value| range.integer(value), reason)
    }

    fn percent(&self, name: &str, issues: &mut Issues) -> Option<f64> {
        let reason = format!("must be a number between 0 and {MAX_RESERVE_PERCENT}");
        let within = |value: &Value| {
            value
                .as_f64()
                .filter(|share| (0.0..=f64::from(MAX_RESERVE_PERCENT)).contains(share))
        };
        self.optional(name, issues, within, reason)
    }

    fn evidence(&self, name: &str, issues: &mut Issues) -> Option<IdentityEvidence> {
        self.optional(name, issues, word, format!("must be {}", words::<IdentityEvidence>()))
    }

    /// Each entry once, in the order in which they are named. Of those that are wrong only the first one is told.
    fn list<T: PartialEq>(
        &self,
        name: &str,
        issues: &mut Issues,
        read: impl Fn(&Value) -> Option<T>,
        reason: String,
    ) -> Option<Vec<T>> {
        let path = format!("{}.{name}", self.path);
        let Some(entries) = self.members.get(name)?.as_array() else {
            issues.add(path, "must be an array");
            return None;
        };
        if entries.len() > MAX_LIST {
            issues.add(path, format!("must list at most {MAX_LIST} entries"));
            return None;
        }
        let mut list = Vec::new();
        for (index, entry) in entries.iter().enumerate() {
            let Some(entry) = read(entry) else {
                issues.add(format!("{path}[{index}]"), reason);
                return None;
            };
            if !list.contains(&entry) {
                list.push(entry);
            }
        }
        Some(list)
    }

    fn words<T: Vocabulary + PartialEq>(&self, name: &str, issues: &mut Issues) -> Option<Vec<T>> {
        self.list(name, issues, word, format!("must be {}", words::<T>()))
    }

    /// Tells the members that nobody knows. Whether there are any.
    fn has_unknown(&self, known: &[&str], issues: &mut Issues) -> bool {
        let unknown = unknown_members(self.members, known);
        if let Some(unknown) = &unknown {
            issues.add(self.path, format!("unknown field(s): {unknown}"));
        }
        unknown.is_some()
    }
}

impl Range {
    fn integer(&self, value: &Value) -> Option<u32> {
        (self.least..=self.most).find(|number| value.as_f64() == Some(f64::from(*number)))
    }
}

fn or_null<T>(value: &Value, read: impl FnOnce(&Value) -> Option<T>) -> Option<Option<T>> {
    if value.is_null() {
        return Some(None);
    }
    read(value).map(Some)
}

fn owned(value: &Value, maximum: usize) -> Option<String> {
    printable(value, maximum).map(str::to_owned)
}

fn short(value: &Value) -> Option<String> {
    owned(value, MAX_TEXT)
}

fn word<T: Vocabulary>(value: &Value) -> Option<T> {
    T::from_text(value.as_str()?)
}

fn text_reason(maximum: usize) -> String {
    format!("must be a non-empty string of at most {maximum} characters")
}

impl Settings {
    pub fn read(section: Option<&Value>, here: Here<'_>) -> (Self, Vec<Issue>) {
        let mut issues = Issues::default();
        let Some(section) = section else {
            return (Self::default(), issues.into_vec());
        };
        let Some(section) = record(section).filter(|section| has_shape(section)) else {
            issues.add(
                "delegation",
                "must be an object with optional defaults and preferences objects and optional routes, rules and \
                 models arrays",
            );
            return (Self::default(), issues.into_vec());
        };
        let mut entries = Entries {
            issues: &mut issues,
            section,
            has_lost_name: false,
        };
        let settings = Self {
            defaults: read_defaults(section, entries.issues),
            routes: entries.read(
                "routes",
                |entry, path, issues| read_route(entry, path, here.machine, issues),
                |one, other| {
                    one.harness == other.harness
                        && one.account_scope == other.account_scope
                        && one.machine_id == other.machine_id
                },
                "(same machineId, harness and accountScope)",
                "label",
            ),
            rules: entries.read(
                "rules",
                read_rule,
                |one, other| one.id == other.id,
                "(same id)",
                "description",
            ),
            preferences: read_preferences(section, entries.issues),
            models: entries.read(
                "models",
                |entry, path, issues| read_model(entry, path, here.zone, issues),
                |one, other| one.id == other.id,
                "(same id)",
                "note",
            ),
        };
        let mut preferred = settings.preferences.models.iter();
        if entries.has_lost_name || preferred.any(|model| model.contains(char::REPLACEMENT_CHARACTER)) {
            return (Self::default(), lost_name("delegation"));
        }
        (settings, issues.into_vec())
    }
}

/// Whether each part of the section is an object or a list, as it has to be before anything in it is looked at.
pub fn has_shape(section: &Map<String, Value>) -> bool {
    section.iter().all(|(name, part)| match name.as_str() {
        "defaults" | "preferences" => record(part).is_some(),
        "models" | "routes" | "rules" => part.is_array(),
        _ => false,
    })
}

/// The lists of the section, whose entries are told apart by what they are about.
struct Entries<'a> {
    issues: &'a mut Issues,
    section: &'a Map<String, Value>,
    /// Of an entry that was read, wherever it is.
    has_lost_name: bool,
}

impl Entries<'_> {
    /// `shown` is the member that is no name.
    fn read<T>(
        &mut self,
        name: &str,
        read: impl Fn(&Value, &str, &mut Issues) -> Option<T>,
        is_same: impl Fn(&T, &T) -> bool,
        sameness: &str,
        shown: &str,
    ) -> Vec<T> {
        let mut kept: Vec<(usize, T)> = Vec::new();
        let entries = self.section.get(name).and_then(Value::as_array).into_iter().flatten();
        for (index, entry) in entries.enumerate() {
            let path = format!("delegation.{name}[{index}]");
            if index >= MAX_ENTRIES {
                self.issues
                    .add(path, format!("exceeds the {MAX_ENTRIES}-entry bound; ignored"));
                continue;
            }
            let Some(read) = read(entry, &path, self.issues) else {
                continue;
            };
            self.has_lost_name |= has_lost_name(entry, &[shown]);
            if let Some((first, _)) = kept.iter().find(|(_, other)| is_same(other, &read)) {
                self.issues
                    .add(path, format!("duplicates {name}[{first}] {sameness}; ignored"));
                continue;
            }
            kept.push((index, read));
        }
        kept.into_iter().map(|(_, entry)| entry).collect()
    }
}

/// Reads an entry, and leaves it out when something in it is wrong.
fn whole<T>(
    entry: &Value,
    path: &str,
    issues: &mut Issues,
    read: impl FnOnce(&Members<'_>, &mut Issues) -> Option<T>,
) -> Option<T> {
    let Some(members) = record(entry) else {
        issues.add(path, "must be an object");
        return None;
    };
    let before = issues.len();
    let read = read(&Members { members, path }, issues);
    read.filter(|_| issues.len() == before)
}

fn read_defaults(section: &Map<String, Value>, issues: &mut Issues) -> Defaults {
    const KNOWN: [&str; 5] = [
        "identityEvidence",
        "maxAttempts",
        "maxConcurrentPerPool",
        "qualificationTtlSeconds",
        "reservePercent",
    ];
    let otherwise = Defaults::default();
    let Some(members) = section.get("defaults").and_then(record) else {
        return otherwise;
    };
    let members = Members {
        members,
        path: "delegation.defaults",
    };
    members.has_unknown(&KNOWN, issues);
    Defaults {
        identity_evidence: members
            .evidence("identityEvidence", issues)
            .unwrap_or(otherwise.identity_evidence),
        max_attempts: members
            .integer("maxAttempts", &ATTEMPTS, issues)
            .unwrap_or(otherwise.max_attempts),
        max_concurrent_per_pool: members
            .integer("maxConcurrentPerPool", &CONCURRENT, issues)
            .unwrap_or(otherwise.max_concurrent_per_pool),
        qualification_ttl_seconds: members
            .integer("qualificationTtlSeconds", &TTL_SECONDS, issues)
            .unwrap_or(otherwise.qualification_ttl_seconds),
        reserve_percent: members
            .percent("reservePercent", issues)
            .unwrap_or(otherwise.reserve_percent),
    }
}

fn read_preferences(section: &Map<String, Value>, issues: &mut Issues) -> Preferences {
    let Some(members) = section.get("preferences").and_then(record) else {
        return Preferences::default();
    };
    let members = Members {
        members,
        path: "delegation.preferences",
    };
    members.has_unknown(&["harnesses", "models", "nearResetMinutes"], issues);
    let models = members.list("models", issues, short, text_reason(MAX_TEXT));
    let harnesses = members.words("harnesses", issues);
    let minutes = |value: &Value| {
        value
            .as_f64()
            .filter(|minutes| *minutes > 0.0 && *minutes <= f64::from(MAX_NEAR_RESET_MINUTES))
    };
    let reason = format!("must be null or a number of minutes between 0 (exclusive) and {MAX_NEAR_RESET_MINUTES}");
    let near_reset = members.optional("nearResetMinutes", issues, |value| or_null(value, minutes), reason);
    Preferences {
        harnesses: harnesses.unwrap_or_default(),
        models: models.unwrap_or_default(),
        near_reset_minutes: near_reset.flatten(),
    }
}

fn read_route(entry: &Value, path: &str, machine: Option<&str>, issues: &mut Issues) -> Option<RouteDeclaration> {
    const KNOWN: [&str; 7] = [
        "accountScope",
        "context",
        "harness",
        "label",
        "machineId",
        "maxConcurrent",
        "reservePercent",
    ];
    whole(entry, path, issues, |members, issues| {
        members.has_unknown(&KNOWN, issues);
        let harness = members.required(
            "harness",
            issues,
            word,
            format!("must be {}", words::<ExecutorHarness>()),
        );
        let account_scope = members.required("accountScope", issues, short, text_reason(MAX_TEXT));
        let context = members.required("context", issues, word, format!("must be {}", words::<RouteContext>()));
        let machine_id = if members.members.contains_key("machineId") {
            members.required("machineId", issues, short, text_reason(MAX_TEXT))
        } else {
            if machine.is_none() {
                issues.add(
                    format!("{path}.machineId"),
                    "is required because no local machine identity is known",
                );
            }
            machine.map(str::to_owned)
        };
        let label = members.text("label", MAX_TEXT, issues);
        let reserve_percent = members.percent("reservePercent", issues);
        let max_concurrent = members.integer("maxConcurrent", &CONCURRENT, issues);
        Some(RouteDeclaration {
            account_scope: account_scope?,
            context: context?,
            harness: harness?,
            label,
            machine_id: machine_id?,
            max_concurrent,
            reserve_percent,
        })
    })
}

fn read_rule(entry: &Value, path: &str, issues: &mut Issues) -> Option<Rule> {
    whole(entry, path, issues, |members, issues| {
        members.has_unknown(&["description", "effect", "id", "match", "require", "routes"], issues);
        let id = members.required("id", issues, entry_id, ID_REASON);
        let effect = members.required("effect", issues, word, format!("must be {}", words::<RuleEffect>()));
        let description = members.text("description", MAX_LONG_TEXT, issues);
        let conditions = read_conditions(members, issues);
        let routes = read_selector(members, issues);
        let requirements = read_requirements(members, issues);
        let is_required = members.members.contains_key("require");
        match effect {
            Some(RuleEffect::Require) if !is_required => {
                issues.add(format!("{path}.require"), "is required for a 'require' rule");
            }
            Some(RuleEffect::Forbid | RuleEffect::Restrict) if is_required => {
                issues.add(format!("{path}.require"), "is only read on a 'require' rule");
            }
            _ => {}
        }
        Some(Rule {
            description,
            effect: effect?,
            id: id?,
            conditions,
            requirements,
            routes,
        })
    })
}

/// A part of a rule, whose members are read only when all of them are known.
fn part<'a>(
    rule: &Members<'a>,
    name: &str,
    path: &'a str,
    what: &str,
    known: &[&str],
    issues: &mut Issues,
) -> Option<Members<'a>> {
    let Some(members) = record(rule.members.get(name)?) else {
        issues.add(path, format!("must be an object of {what}"));
        return None;
    };
    let part = Members { members, path };
    (!part.has_unknown(known, issues)).then_some(part)
}

fn read_conditions(rule: &Members<'_>, issues: &mut Issues) -> Conditions {
    const KNOWN: [&str; 5] = [
        "checkoutPath",
        "gitAuthorEmail",
        "githubAccount",
        "githubOwner",
        "repository",
    ];
    let path = format!("{}.match", rule.path);
    let Some(members) = part(rule, "match", &path, "match conditions", &KNOWN, issues) else {
        return Conditions::default();
    };
    let of_a_repository = |value: &Value| short(value).filter(|name| is_repository(name));
    let checkout_path = members.optional(
        "checkoutPath",
        issues,
        checkout_path,
        "must be an absolute path without . or .. segments",
    );
    let repository = members.optional("repository", issues, of_a_repository, "must be 'owner/name'");
    let mut text = |name: &str| members.optional(name, issues, short, text_reason(MAX_TEXT));
    Conditions {
        checkout_path,
        repository,
        git_author_email: text("gitAuthorEmail"),
        github_account: text("githubAccount"),
        github_owner: text("githubOwner"),
    }
}

fn is_repository(name: &str) -> bool {
    let is_part = |part: &str| !part.is_empty() && !part.contains(is_blank);
    name.split_once('/')
        .is_some_and(|(owner, name)| is_part(owner) && is_part(name) && !name.contains('/'))
}

fn read_selector(rule: &Members<'_>, issues: &mut Issues) -> Option<RouteSelector> {
    let path = format!("{}.routes", rule.path);
    let known = ["accountScopes", "contexts", "harnesses", "providers"];
    let members = part(rule, "routes", &path, "route selectors", &known, issues)?;
    let contexts = members.words("contexts", issues);
    let harnesses = members.words("harnesses", issues);
    let account_scopes = members.list("accountScopes", issues, short, text_reason(MAX_TEXT));
    let providers = members.words("providers", issues);
    Some(RouteSelector {
        account_scopes,
        contexts,
        harnesses,
        providers,
    })
}

fn read_requirements(rule: &Members<'_>, issues: &mut Issues) -> Option<Requirements> {
    const KNOWN: [&str; 4] = ["identityEvidence", "maxAttempts", "maxConcurrent", "reservePercent"];
    let path = format!("{}.require", rule.path);
    let members = part(rule, "require", &path, "requirements", &KNOWN, issues)?;
    if members.members.is_empty() {
        issues.add(
            path.as_str(),
            "must require at least one of identityEvidence, reservePercent, maxConcurrent, maxAttempts",
        );
    }
    Some(Requirements {
        identity_evidence: members.evidence("identityEvidence", issues),
        reserve_percent: members.percent("reservePercent", issues),
        max_concurrent: members.integer("maxConcurrent", &CONCURRENT, issues),
        max_attempts: members.integer("maxAttempts", &ATTEMPTS, issues),
    })
}

fn read_model(entry: &Value, path: &str, zone: &TimeZone, issues: &mut Issues) -> Option<Model> {
    const KNOWN: [&str; 10] = [
        "alias",
        "declaredAt",
        "discouragedFor",
        "harnesses",
        "id",
        "nativeId",
        "note",
        "provider",
        "recommendedFor",
        "resolvedVersion",
    ];
    whole(entry, path, issues, |members, issues| {
        members.has_unknown(&KNOWN, issues);
        let id = members.required("id", issues, entry_id, ID_REASON);
        let provider = members.required(
            "provider",
            issues,
            word,
            format!("must be {}", words::<ModelProvider>()),
        );
        let native_id = members.required("nativeId", issues, short, text_reason(MAX_TEXT));
        let alias = members.text("alias", MAX_TEXT, issues);
        let resolved_version = members.text("resolvedVersion", MAX_TEXT, issues);
        let note = members.text("note", MAX_LONG_TEXT, issues);
        let harnesses = members.words("harnesses", issues).unwrap_or_default();
        let recommended_for: Vec<TaskCategory> = members.words("recommendedFor", issues).unwrap_or_default();
        let discouraged_for: Vec<TaskCategory> = members.words("discouragedFor", issues).unwrap_or_default();
        let both: Vec<&str> = recommended_for
            .iter()
            .filter(|category| discouraged_for.contains(category))
            .map(|category| category.as_str())
            .collect();
        if !both.is_empty() {
            issues.add(
                format!("{path}.discouragedFor"),
                format!("repeats recommendedFor: {}", both.join(", ")),
            );
        }
        let declared_at = members.required(
            "declaredAt",
            issues,
            |value| moment(value, zone).map(|at| at.to_string()),
            "is required and must be an RFC 3339 date-time",
        );
        Some(Model {
            alias,
            declared_at: declared_at?,
            discouraged_for,
            harnesses,
            id: id?,
            native_id: native_id?,
            note,
            provider: provider?,
            recommended_for,
            resolved_version,
        })
    })
}

const ID_REASON: &str = "must match ^[a-z0-9][a-z0-9-]{0,63}$";

fn entry_id(value: &Value) -> Option<String> {
    let is_plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    let id = value.as_str()?;
    let is_id = (1..=64).contains(&id.len())
        && id.bytes().next().is_some_and(is_plain)
        && id.bytes().all(|byte| is_plain(byte) || byte == b'-');
    is_id.then(|| id.to_owned())
}

/// The revision of what decides which routes are allowed. A choice made under another one is refused.
///
/// Half of a character that becomes another half is no change here. No [`Settings`] and no declaration of an executor is
/// read from a section that holds one, so none of them has changed.
pub fn policy_revision(settings: &Map<String, Value>) -> String {
    let part = |name: &str| settings.get(name).cloned().unwrap_or(Value::Null);
    revision(&json!({ "delegation": part("delegation"), "github": part("github"), "routing": part("routing") }))
}

/// The revision of the models that somebody declared.
pub fn catalog_revision(section: Option<&Value>) -> String {
    let models = section.and_then(record).and_then(|section| section.get("models"));
    revision(models.unwrap_or(&Value::Null))
}

fn revision(value: &Value) -> String {
    let mut digest = sha256_hex(&canonical(&without_prototypes(value)));
    digest.truncate(16);
    digest
}

/// The TypeScript application sorts the members into new objects for this digest. With this name it gives such an object a
/// prototype and no member.
fn without_prototypes(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(without_prototypes).collect()),
        Value::Object(members) => {
            let kept = members.iter().filter(|(name, _)| *name != "__proto__");
            Value::Object(
                kept.map(|(name, member)| (name.clone(), without_prototypes(member)))
                    .collect(),
            )
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => value.clone(),
    }
}
