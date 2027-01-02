//! The usage row as the store holds it: one Session, or one day of a harness that knows no Session, with its counters,
//! its source, and the digests that tell one row from another.
//!
//! A row is stored as JSON and judged again each time it is read, with the rules of the version that wrote it. The digest
//! covers every member, so a row that was altered in any way is refused. The caller keeps the text it was given: a row
//! is never written again, except by the migration that [`BeforeVcs`] stands for.

mod vcs;

use std::collections::HashSet;

use ai_usage_domain::instant::Instant;
use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::json_output::{canonical, in_reading_order, pretty_within, sha256_hex, stringify};
use ai_usage_domain::stored_row::RowStatus;
use ai_usage_domain::usage_row::MAX_MODEL_SEGMENTS;
use serde_json::{Map, Value, json};

use crate::local_machine::LocalMachine;
use crate::quota_observation::instant_ms;
use crate::text_order::TextOrder;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// A stored row that keeps every rule.
#[derive(Clone, Debug)]
pub struct UsageRow {
    json: ExactJson,
}

/// A row that was written before the source control context was a part of its digest.
#[derive(Clone, Debug)]
pub struct BeforeVcs {
    /// The row as it was found, whose texts tell whether it is the one of its columns.
    pub found: UsageRow,
    pub migrated: MigratedRow,
}

/// The same row with the digests of today.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MigratedRow {
    pub source_fingerprint: String,
    pub content_hash: String,
    pub json: String,
}

/// What the RTK tool saved, which older versions wrote into the row.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RtkSavings {
    pub content_hash: String,
    pub json: String,
}

/// What the columns of the store say of a row, in the texts that SQLite holds: U+FFFD for each half of a character.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RowColumns {
    pub row_key: String,
    pub harness_key: String,
    pub source_session_id: Option<String>,
    pub source_fingerprint: String,
    pub content_hash: String,
    pub json: String,
    pub status: RowStatus,
    pub active_date: Option<String>,
    pub project: String,
    pub model: String,
    pub token_total: i64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Fingerprint {
    BeforeVcs,
    Current,
}

impl UsageRow {
    /// Reads a stored row, or `None` when it breaks a rule.
    pub fn parse(text: &str, order: &TextOrder) -> Option<Self> {
        Self::parse_with(text, Fingerprint::Current, order)
    }

    /// Reads a row of before the source control context, and gives it the digests of today.
    pub fn parse_before_vcs(text: &str, order: &TextOrder) -> Option<BeforeVcs> {
        let found = Self::parse_with(text, Fingerprint::BeforeVcs, order)?;
        if found.source().contains_key("vcs") {
            return None;
        }
        let source_fingerprint = found.fingerprint(Fingerprint::Current);
        let mut members = found.members().clone();
        // The members that change go to the end, where the TypeScript application puts them.
        members.shift_remove("contentHash");
        members.shift_remove("sourceFingerprint");
        members.insert("sourceFingerprint".to_owned(), source_fingerprint.clone().into());
        let content_hash = found.digest(&Value::Object(members.clone()));
        members.insert("contentHash".to_owned(), content_hash.clone().into());
        let json = found.json.spelled(&stringify(&Value::Object(members))).into_owned();
        Some(BeforeVcs {
            found,
            migrated: MigratedRow {
                source_fingerprint,
                content_hash,
                json,
            },
        })
    }

    fn parse_with(text: &str, fingerprint: Fingerprint, order: &TextOrder) -> Option<Self> {
        let json = ExactJson::read(text).ok()?;
        let members = json.value().as_object()?;
        if !(has_valid_members(members, order) && has_valid_totals(members)) {
            return None;
        }
        let row = Self { json };
        let is_cut = |context: &Value| has_cut_address(context, &row.json);
        (!row.source().get("vcs").is_some_and(is_cut)
            && row.text("sourceFingerprint") == row.fingerprint(fingerprint)
            && row.text("rowKey") == row.expected_key()
            && row.text("contentHash") == row.expected_content_hash())
        .then_some(row)
    }

    pub fn row_key(&self) -> &str {
        self.text("rowKey")
    }

    pub fn source_fingerprint(&self) -> &str {
        self.text("sourceFingerprint")
    }

    pub fn content_hash(&self) -> &str {
        self.text("contentHash")
    }

    /// `active`, `superseded` or `deleted`.
    pub fn status(&self) -> &str {
        self.text("status")
    }

    pub fn active_date(&self) -> Option<&str> {
        self.members().get("activeDate").and_then(Value::as_str)
    }

    /// When the work began.
    pub fn date(&self) -> Option<Instant> {
        self.instant("date")
    }

    pub fn end_date(&self) -> Option<Instant> {
        self.instant("endDate")
    }

    /// The directory that the work was done in.
    pub fn source_path(&self) -> Option<&str> {
        self.source().get("sourcePath").and_then(Value::as_str)
    }

    pub fn machine_id(&self) -> &str {
        text_in(self.source(), "machineId")
    }

    pub fn harness_key(&self) -> &str {
        text_in(self.source(), "harnessKey")
    }

    /// The name of the machine as SQLite holds it, or its identity when it has none.
    pub fn machine_name(&self) -> String {
        let label = text_in(self.source(), "machineLabel");
        let name = if label.is_empty() { self.machine_id() } else { label };
        self.json.stored(name).into_owned()
    }

    /// `None` when the row says nothing of RTK, or only a part of it, or that nothing was saved.
    pub fn rtk_savings(&self) -> Option<RtkSavings> {
        let members = self.members();
        let savings = json!({
            "rtkCommandCount": members.get("rtkCommandCount")?,
            "rtkInputTokens": members.get("rtkInputTokens")?,
            "rtkOutputTokens": members.get("rtkOutputTokens")?,
            "rtkSavedTokens": members.get("rtkSavedTokens").filter(|saved| number(Some(saved)) > 0.0)?,
        });
        let json = stringify(&savings);
        Some(RtkSavings {
            content_hash: sha256_hex(&json),
            json,
        })
    }

    /// The row as this machine gives it to another one: with the name that this machine has now and what RTK saved, and
    /// without what only this machine knows, such as the names it gives its projects. Its members have the order of the
    /// TypeScript application.
    pub(crate) fn given_by(&self, machine: &LocalMachine, savings: Option<Map<String, Value>>) -> Self {
        let mut source = taken(self.source(), &GIVEN_OF_SOURCE);
        for (name, value) in [("machineId", &machine.id), ("machineLabel", &machine.label)] {
            source.insert(name.to_owned(), self.json.adopted(value.as_str().into()));
        }
        let mut members = taken(self.members(), &GIVEN);
        members.insert("source".to_owned(), Value::Object(source));
        members.extend(savings.unwrap_or_default());
        members.extend(taken(self.members(), &GIVEN_TOTALS));
        // Older versions added signs to it.
        members.insert("sessionLabel".to_owned(), self.text("name").into());
        let mut given = Self {
            json: self.json.with_value(Value::Object(members)),
        };
        given.set("sourceFingerprint", given.fingerprint(Fingerprint::Current));
        given.set("rowKey", given.expected_key());
        // The digest covers the status, which stands after it.
        given.set("contentHash", String::new());
        given.set("status", self.text("status").to_owned());
        given.set("contentHash", given.expected_content_hash());
        given
    }

    /// Whether the row says anything of the RTK tool.
    pub(crate) fn speaks_of_savings(&self) -> bool {
        SAVINGS.iter().any(|name| self.members().contains_key(*name))
    }

    /// The row as a store keeps it. What RTK saved stands beside it, so that the row is the same whether RTK was read or
    /// not. The digest goes to the end, where the TypeScript application puts it.
    pub(crate) fn without_savings(&self) -> Self {
        let mut members = self.members().clone();
        for name in SAVINGS.iter().chain(&["contentHash"]) {
            members.shift_remove(*name);
        }
        let mut kept = Self {
            json: self.json.with_value(Value::Object(members)),
        };
        kept.set("contentHash", kept.digest(kept.json.value()));
        kept
    }

    /// What the proof of a preview says of the row: everything, with the digest of the row that is `kept`.
    pub(crate) fn text_of_proof(&self, kept: &Self, order: &TextOrder) -> String {
        let mut members = self.members().clone();
        members.insert("contentHash".to_owned(), kept.content_hash().into());
        let text = in_reading_order(&Value::Object(members), order.of_domain());
        self.json.spelled(&text).into_owned()
    }

    /// What the columns of the store say of the row. `None` when the store has no place for the total.
    pub(crate) fn columns(&self) -> Option<RowColumns> {
        let stored = |text: &str| self.json.stored(text).into_owned();
        Some(RowColumns {
            row_key: stored(self.row_key()),
            harness_key: stored(text_in(self.source(), "harnessKey")),
            source_session_id: self.source().get("sourceSessionId").and_then(Value::as_str).map(stored),
            source_fingerprint: self.source_fingerprint().to_owned(),
            content_hash: self.content_hash().to_owned(),
            json: self.json.spelled(&stringify(self.json.value())).into_owned(),
            status: match self.status() {
                "deleted" => RowStatus::Deleted,
                "superseded" => RowStatus::Superseded,
                _ => RowStatus::Active,
            },
            active_date: self.active_date().map(str::to_owned),
            project: stored(self.text("project")),
            model: stored(self.text("model")),
            token_total: exact_count(self.members().get("tokenTotal"))?,
        })
    }

    /// The key as JSON spells it, which tells two that were cut inside a character apart.
    pub(crate) fn exact_key(&self) -> String {
        self.spelled(self.row_key())
    }

    pub(crate) fn is_key_exact(&self) -> bool {
        !self.json.is_cut(self.row_key())
    }

    /// The identity and the name of the machine, as JSON spells them.
    pub(crate) fn machine_texts(&self) -> [String; 2] {
        ["machineId", "machineLabel"].map(|name| self.spelled(text_in(self.source(), name)))
    }

    pub(crate) fn has_segments(&self) -> bool {
        self.members().contains_key("modelSegments")
    }

    pub(crate) fn is_unmeasured(&self) -> bool {
        self.members().get("usageUnavailable") == Some(&Value::Bool(true))
    }

    fn spelled(&self, text: &str) -> String {
        self.json.spelled(&stringify(&text.into())).into_owned()
    }

    /// Its text, `depth` levels deep in a file that people can read.
    pub(crate) fn to_pretty_json(&self, depth: usize) -> String {
        self.json.spelled(&pretty_within(self.members(), depth)).into_owned()
    }

    fn set(&mut self, name: &str, text: String) {
        if let Value::Object(members) = self.json.value_mut() {
            members.insert(name.to_owned(), text.into());
        }
    }

    fn members(&self) -> &Map<String, Value> {
        members_of(self.json.value())
    }

    fn source(&self) -> &Map<String, Value> {
        self.members().get("source").map(members_of).unwrap_or(&NO_MEMBERS)
    }

    fn instant(&self, name: &str) -> Option<Instant> {
        Instant::from_ms(instant_ms(self.members().get(name)?.as_str()?)?)
    }

    fn text(&self, name: &str) -> &str {
        text_in(self.members(), name)
    }

    fn digest(&self, value: &Value) -> String {
        sha256_hex(&self.json.spelled(&canonical(value)))
    }

    /// What a row counts and where it comes from. It changes while a Session goes on.
    fn fingerprint(&self, version: Fingerprint) -> String {
        let mut identity = self.lasting_identity();
        for name in ["date", "endDate", "tokenTotal"] {
            identity.insert(name.to_owned(), self.members().get(name).cloned().unwrap_or_default());
        }
        if version == Fingerprint::Current {
            let vcs = self.source().get("vcs").cloned().unwrap_or_default();
            identity.insert("vcs".to_owned(), vcs);
        }
        self.digest(&Value::Object(identity))
    }

    /// The key that stays the same while a Session goes on.
    fn expected_key(&self) -> String {
        let source = self.source();
        let session = source
            .get("sourceSessionId")
            .and_then(Value::as_str)
            .map_or_else(|| self.digest(&Value::Object(self.lasting_identity())), str::to_owned);
        let (machine, harness) = (text_in(source, "machineId"), text_in(source, "harnessKey"));
        format!("v1:{machine}:{harness}:{session}")
    }

    fn lasting_identity(&self) -> Map<String, Value> {
        let source = self.source();
        let path = [source.get("sourcePath"), source.get("artifactPath")]
            .into_iter()
            .flatten()
            .find(|path| !path.is_null());
        let mut identity = Map::new();
        for name in ["activeDate", "harness", "model", "name", "project", "provider"] {
            identity.insert(name.to_owned(), self.members().get(name).cloned().unwrap_or_default());
        }
        let models = self.members().get("models").cloned();
        identity.insert("models".to_owned(), models.unwrap_or_else(|| json!([])));
        identity.insert("sourcePath".to_owned(), path.cloned().unwrap_or_default());
        identity
    }

    fn expected_content_hash(&self) -> String {
        let mut content = self.members().clone();
        content.shift_remove("contentHash");
        self.digest(&Value::Object(content))
    }
}

/// What a row says to another machine, but for its source and what follows from the rest.
const GIVEN: [&str; 30] = [
    "date",
    "endDate",
    "harness",
    "provider",
    "name",
    "origin",
    "originProvenance",
    "model",
    "modelSegments",
    "models",
    "project",
    "tokIn",
    "tokOut",
    "tokCr",
    "tokCw",
    "costActual",
    "costQuota",
    "costApprox",
    "costKnown",
    "calls",
    "durationMs",
    "turns",
    "tools",
    "linesAdded",
    "linesDeleted",
    "subagent",
    "partial",
    "usageUnavailable",
    "ambiguous",
    "titleSource",
];
const GIVEN_OF_SOURCE: [&str; 9] = [
    "harnessKey",
    "launchMode",
    "sourceSessionId",
    "delegatedSessions",
    "parentSourceSessionId",
    "rootSourceSessionId",
    "sourcePath",
    "artifactPath",
    "vcs",
];
const GIVEN_TOTALS: [&str; 5] = ["activeDate", "sessionLabel", "tokenTotal", "freshTokens", "lineDelta"];

/// These members, in this order, where they are there.
fn taken(members: &Map<String, Value>, names: &[&str]) -> Map<String, Value> {
    let member = |name: &&str| Some(((*name).to_owned(), members.get(*name)?.clone()));
    names.iter().filter_map(member).collect()
}

const SAVINGS: [&str; 4] = ["rtkCommandCount", "rtkInputTokens", "rtkOutputTokens", "rtkSavedTokens"];

/// Whether these are the counts of the RTK tool and nothing else, with something saved.
pub(crate) fn is_whole_savings(savings: &Map<String, Value>) -> bool {
    savings.len() == SAVINGS.len()
        && SAVINGS.iter().all(|name| savings.get(*name).is_some_and(is_count))
        && number(savings.get("rtkSavedTokens")) > 0.0
}

static NO_MEMBERS: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);

fn members_of(value: &Value) -> &Map<String, Value> {
    value.as_object().unwrap_or(&NO_MEMBERS)
}

fn text_in<'a>(members: &'a Map<String, Value>, name: &str) -> &'a str {
    members.get(name).and_then(Value::as_str).unwrap_or_default()
}

/// The members every version writes. The others may be absent.
pub(crate) const REQUIRED: [&str; 30] = [
    "activeDate",
    "calls",
    "contentHash",
    "costActual",
    "costApprox",
    "costKnown",
    "date",
    "durationMs",
    "endDate",
    "freshTokens",
    "harness",
    "lineDelta",
    "linesAdded",
    "linesDeleted",
    "model",
    "name",
    "project",
    "provider",
    "rowKey",
    "sessionLabel",
    "source",
    "sourceFingerprint",
    "status",
    "tokCr",
    "tokCw",
    "tokIn",
    "tokOut",
    "tokenTotal",
    "tools",
    "turns",
];

fn has_valid_members(members: &Map<String, Value>, order: &TextOrder) -> bool {
    has_each(members, &REQUIRED)
        && members.iter().all(|(name, value)| is_valid_member(name, value, order))
        // An origin that is missing is explained, one that is there is not.
        && !(members.contains_key("origin") && members.contains_key("originProvenance"))
}

pub(crate) fn is_valid_member(name: &str, value: &Value, order: &TextOrder) -> bool {
    match name {
        "activeDate" | "date" | "endDate" => value.is_null() || is_instant(value),
        "ambiguous" | "costKnown" | "partial" | "subagent" | "usageUnavailable" => value.is_boolean(),
        "calls" | "freshTokens" | "rtkCommandCount" | "rtkInputTokens" | "rtkOutputTokens" | "rtkSavedTokens"
        | "tokCr" | "tokCw" | "tokIn" | "tokOut" | "tokenTotal" | "tools" | "turns" => is_count(value),
        "lineDelta" | "linesAdded" | "linesDeleted" => value.is_null() || is_count(value),
        "costActual" | "costQuota" | "durationMs" => value.is_null() || is_amount(value),
        "costApprox" => is_amount(value),
        "contentHash" | "sourceFingerprint" => value.as_str().is_some_and(is_digest),
        "harness" | "name" | "project" | "projectGroupId" | "projectSourceId" | "provider" | "rawProject"
        | "rowKey" | "sessionLabel" => value.is_string(),
        "model" => is_filled(value),
        "modelSegments" => value.as_array().is_some_and(|segments| {
            (1..=MAX_MODEL_SEGMENTS).contains(&segments.len()) && segments.iter().all(is_model_segment)
        }),
        "models" => value
            .as_array()
            .is_some_and(|models| models.iter().all(Value::is_string)),
        "origin" => is_one_of(value, &["human", "subagent", "classifier"]),
        "originProvenance" => is_one_of(value, &["origin-unsupported", "origin-absent", "origin-degraded"]),
        "source" => value.as_object().is_some_and(|source| is_source(source, order)),
        "status" => is_one_of(value, &["active", "superseded", "deleted"]),
        "titleSource" => is_one_of(value, &["ai", "first-prompt", "agent-role", "id", "desktop"]),
        _ => false,
    }
}

fn is_model_segment(value: &Value) -> bool {
    value.as_object().is_some_and(|segment| {
        has_each(
            segment,
            &["costApprox", "costKnown", "model", "tokCr", "tokCw", "tokIn", "tokOut"],
        ) && segment.iter().all(|(name, value)| match name.as_str() {
            "costApprox" => is_amount(value),
            "costKnown" => value.is_boolean(),
            "model" => is_filled(value),
            "tokCr" | "tokCw" | "tokIn" | "tokOut" => is_count(value),
            _ => false,
        })
    })
}

fn is_source(source: &Map<String, Value>, order: &TextOrder) -> bool {
    has_source_identity(source) && source.iter().all(|(name, value)| is_source_member(name, value, order))
}

/// Whether half of a character is left where the address of a source control context is made from. The TypeScript
/// application cannot make one of it, and refuses the row.
fn has_cut_address(context: &Value, json: &ExactJson) -> bool {
    vcs::has_cut_address(context, |text| json.is_cut(text))
}

/// The source control context that a text of the store tells, with canonical addresses. `None` when it breaks a rule.
///
/// Whoever answers for a Session with one holds it to the rules twice, as the TypeScript application does: as it is told, and
/// as it is answered. An address can be longer in its canonical text.
pub(crate) fn told_context(context: &Value, json: &ExactJson, order: &TextOrder) -> Option<Value> {
    let is_context = |context: &Value| is_source_member("vcs", context, order);
    let stored = json.with_value(context.clone()).stored_value().into_owned();
    if !is_context(&stored) || has_cut_address(context, json) {
        return None;
    }
    Some(vcs::with_canonical_addresses(stored)).filter(is_context)
}

/// Whether a source has the members of every one.
pub(crate) fn has_source_identity(source: &Map<String, Value>) -> bool {
    has_each(source, &["harnessKey", "machineId", "machineLabel", "sourceSessionId"])
}

pub(crate) fn is_source_member(name: &str, value: &Value, order: &TextOrder) -> bool {
    match name {
        "artifactPath" | "parentSourceSessionId" | "rootSourceSessionId" | "sourcePath" | "sourceSessionId" => {
            value.is_null() || value.is_string()
        }
        "delegatedSessions" => value
            .as_array()
            .is_some_and(|sessions| sessions.iter().all(is_delegated_session)),
        "harnessKey" | "machineId" => is_filled(value),
        "launchMode" => is_one_of(value, &["exec", "interactive"]),
        "machineLabel" => value.is_string(),
        "vcs" => vcs::is_context(value, order),
        _ => false,
    }
}

fn is_delegated_session(value: &Value) -> bool {
    value.as_object().is_some_and(|session| {
        session.len() == 2
            && session
                .get("harness")
                .is_some_and(|harness| is_one_of(harness, &["codex"]))
            && session.get("sourceSessionId").is_some_and(Value::is_string)
    })
}

/// The members that follow from others.
pub(crate) fn has_valid_totals(row: &Map<String, Value>) -> bool {
    let of = |name: &str| number(row.get(name));
    let is_null = |name: &str| row.get(name).is_none_or(Value::is_null);
    let last_date = if is_null("endDate") { "date" } else { "endDate" };
    let line_delta = !(is_null("linesAdded") && is_null("linesDeleted"));
    row.get("activeDate") == row.get(last_date)
        && is_equal(of("freshTokens"), of("tokIn") + of("tokOut") + of("tokCw"))
        && is_equal(of("tokenTotal"), of("tokIn") + of("tokOut") + of("tokCr") + of("tokCw"))
        && is_null("lineDelta") != line_delta
        && is_equal(of("lineDelta"), of("linesAdded") + of("linesDeleted"))
        && has_coherent_models(row)
        && has_valid_segment_totals(row)
        && has_valid_label(row)
}

/// The model of a row is one of its models, and its segments name the same ones in the same order.
fn has_coherent_models(row: &Map<String, Value>) -> bool {
    let model = text_in(row, "model");
    let is_list_of_it = |models: &[&str]| {
        let mut earlier = HashSet::new();
        models.contains(&model) && models.iter().all(|name| !name.is_empty() && earlier.insert(*name))
    };
    let named: Option<Vec<&str>> = row
        .get("models")
        .and_then(Value::as_array)
        .map(|models| models.iter().filter_map(Value::as_str).collect());
    let of_segments: Option<Vec<&str>> = segments_of(row).map(|segments| {
        segments
            .iter()
            .map(|segment| text_in(members_of(segment), "model"))
            .collect()
    });
    named.as_deref().is_none_or(is_list_of_it)
        && of_segments.as_deref().is_none_or(is_list_of_it)
        && (named.is_none() || of_segments.is_none() || named == of_segments)
}

fn has_valid_segment_totals(row: &Map<String, Value>) -> bool {
    const TOKENS: [&str; 4] = ["tokCr", "tokCw", "tokIn", "tokOut"];
    let Some(segments) = segments_of(row) else {
        return true;
    };
    let sum = |name: &str| {
        segments
            .iter()
            .fold(0.0, |sum, segment| sum + number(segment.get(name)))
    };
    let is_cost_known = segments.iter().all(|segment| {
        let tokens = TOKENS.iter().fold(0.0, |sum, name| sum + number(segment.get(name)));
        is_equal(tokens, 0.0) || segment.get("costKnown") == Some(&Value::Bool(true))
    });
    is_near(sum("costApprox"), number(row.get("costApprox")))
        && row.get("costKnown") == Some(&Value::Bool(is_cost_known))
        && TOKENS.iter().all(|name| is_equal(sum(name), number(row.get(*name))))
}

/// The label is the name. Older versions added signs to it.
fn has_valid_label(row: &Map<String, Value>) -> bool {
    let (name, label) = (text_in(row, "name"), text_in(row, "sessionLabel"));
    let mut signed = name.to_owned();
    for (member, sign) in [
        ("partial", " ~"),
        ("subagent", " ↳"),
        ("ambiguous", " ?"),
        ("usageUnavailable", " (usage unavailable)"),
    ] {
        if row.get(member) == Some(&Value::Bool(true)) {
            signed.push_str(sign);
        }
    }
    label == name || label == signed
}

fn segments_of(row: &Map<String, Value>) -> Option<&Vec<Value>> {
    row.get("modelSegments").and_then(Value::as_array)
}

fn has_each(members: &Map<String, Value>, names: &[&str]) -> bool {
    names.iter().copied().all(|name| members.contains_key(name))
}

/// The number of a member, and 0 for a null.
pub(crate) fn number(value: Option<&Value>) -> f64 {
    value.and_then(Value::as_f64).unwrap_or(0.0)
}

#[expect(clippy::float_cmp, reason = "JavaScript compares these sums exactly")]
fn is_equal(left: f64, right: f64) -> bool {
    left == right
}

/// Whether two sums of costs differ by no more than their rounding.
fn is_near(left: f64, right: f64) -> bool {
    (left - right).abs() <= f64::EPSILON * left.abs().max(right.abs()).max(1.0) * 16.0
}

/// A count that JavaScript holds exactly.
fn exact_count(value: Option<&Value>) -> Option<i64> {
    let count = value.filter(|value| is_count(value))?.as_f64()?;
    // Such a count has no fraction, whatever its spelling was.
    format!("{count:.0}").parse().ok()
}

fn is_amount(value: &Value) -> bool {
    value.as_f64().is_some_and(|amount| amount >= 0.0)
}

pub(crate) fn is_count(value: &Value) -> bool {
    value
        .as_f64()
        .is_some_and(|count| (0.0..=MAX_SAFE_INTEGER).contains(&count) && is_equal(count.fract(), 0.0))
}

fn is_filled(value: &Value) -> bool {
    value.as_str().is_some_and(|text| !text.is_empty())
}

fn is_one_of(value: &Value, words: &[&str]) -> bool {
    value.as_str().is_some_and(|text| words.contains(&text))
}

fn is_instant(value: &Value) -> bool {
    value.as_str().is_some_and(|text| instant_ms(text).is_some())
}

/// A SHA-256 digest in lower-case hexadecimal.
fn is_digest(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}
