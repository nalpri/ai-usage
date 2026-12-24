//! The row of a Session as the store keeps it: with the machine it comes from, the key that names it for ever and a digest
//! that says whether something in it changed. The Rust counterpart of `packages/report-core/src/merge-bundle.ts`.

use std::borrow::Cow;

use serde::Serialize;
use serde::ser::{Error as _, SerializeMap as _, Serializer};
use serde_json::{Map, Value, json};

use crate::json_input::ExactJson;
use crate::json_output::{canonical, sha256_hex, stringify, to_string};
use crate::usage_row::members::{SourceMembers, write_derived, write_facts};
use crate::usage_row::{RowSource, UsageRow};

const CONTENT_HASH: &str = "contentHash";
const STATUS: &str = "status";

/// The machine that a row comes from.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RowMachine {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RowStatus {
    Active,
    Superseded,
    Deleted,
}

impl RowStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Superseded => "superseded",
            Self::Deleted => "deleted",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct StoredRow {
    row: UsageRow,
    row_key: String,
    source_fingerprint: String,
    content_hash: String,
    status: RowStatus,
}

impl StoredRow {
    /// What a collector read, as a row of this machine. Its RTK savings are left out: the store keeps them in a table of
    /// their own.
    ///
    /// A row that is stored already has its key and its digests, which [`StoredJson`] gives. Made again from an
    /// [`UsageRow`], they are others when a text was cut inside a character.
    pub fn new(mut row: UsageRow, machine: &RowMachine, status: RowStatus) -> Result<Self, serde_json::Error> {
        row.source.machine_id = Some(machine.id.clone());
        row.source.machine_label = Some(machine.label.clone());
        let mut stored = Self {
            row_key: row_key(&row, &machine.id),
            source_fingerprint: source_fingerprint(&row),
            row,
            content_hash: String::new(),
            status,
        };
        stored.content_hash = digest(&serde_json::to_value(Members {
            stored: &stored,
            has_content_hash: false,
        })?);
        Ok(stored)
    }

    pub const fn row(&self) -> &UsageRow {
        &self.row
    }

    /// What names the Session. It stays while the Session grows.
    pub fn row_key(&self) -> &str {
        &self.row_key
    }

    /// Changes with what the Session holds.
    pub fn source_fingerprint(&self) -> &str {
        &self.source_fingerprint
    }

    /// Changes with anything in the row.
    pub fn content_hash(&self) -> &str {
        &self.content_hash
    }

    pub const fn status(&self) -> RowStatus {
        self.status
    }

    /// The text of the row in the store.
    pub fn to_json(&self) -> Result<String, serde_json::Error> {
        to_string(&Members {
            stored: self,
            has_content_hash: true,
        })
    }
}

struct Members<'a> {
    stored: &'a StoredRow,
    has_content_hash: bool,
}

impl Serialize for Members<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let StoredRow {
            row,
            row_key,
            source_fingerprint,
            content_hash,
            status,
        } = self.stored;
        let mut to = serializer.serialize_map(None)?;
        write_facts(&mut to, row, &row.project)?;
        let source = SourceMembers {
            source: &row.source,
            resolved_root: None,
        };
        to.serialize_entry("source", &source)?;
        write_derived(&mut to, row)?;
        to.serialize_entry("sourceFingerprint", source_fingerprint)?;
        to.serialize_entry("rowKey", row_key)?;
        to.serialize_entry(STATUS, status)?;
        // Whoever changes a row takes its digest off, and puts another one at the end.
        if self.has_content_hash {
            to.serialize_entry(CONTENT_HASH, content_hash)?;
        }
        to.end()
    }
}

fn row_key(row: &UsageRow, machine_id: &str) -> String {
    let RowSource {
        harness_key,
        source_session_id,
        ..
    } = &row.source;
    let session = match source_session_id {
        Some(id) => id.clone(),
        None => digest(&lasting_identity(row)),
    };
    format!("v1:{machine_id}:{harness_key}:{session}")
}

/// What tells a row without an id from every other one, and does not change while it grows.
fn lasting_identity(row: &UsageRow) -> Value {
    json!({
        "activeDate": row.active_at(),
        "harness": row.harness,
        "model": row.model,
        "models": row.models.as_deref().unwrap_or_default(),
        "name": row.name,
        "project": row.project,
        "provider": row.provider,
        "sourcePath": row.source.path().or(row.source.artifact()),
    })
}

fn source_fingerprint(row: &UsageRow) -> String {
    let mut identity = lasting_identity(row);
    identity["date"] = json!(row.date);
    identity["endDate"] = json!(row.end_date);
    identity["tokenTotal"] = json!(row.token_total());
    identity["vcs"] = json!(row.source.vcs);
    digest(&identity)
}

fn digest(value: &Value) -> String {
    sha256_hex(&canonical(value))
}

/// A row that is stored already, whatever version of the application wrote it: its members as they are, but for the digest
/// it carries. Whoever stored it before may have cut a text inside a character, which its digest knows.
#[derive(Clone, Debug)]
pub struct StoredJson {
    exact: ExactJson,
    members: Map<String, Value>,
}

impl StoredJson {
    /// Reads the text of a row that was checked: `ai_usage_store::usage_row` knows the rules.
    pub fn read(json: &str) -> Result<Self, serde_json::Error> {
        let exact = ExactJson::read(json)?;
        let members = exact.value().as_object();
        let mut members = members
            .cloned()
            .ok_or_else(|| serde_json::Error::custom("a row that is no object"))?;
        members.shift_remove(CONTENT_HASH);
        Ok(Self { exact, members })
    }

    pub fn set_status(&mut self, status: RowStatus) {
        self.members.insert(STATUS.to_owned(), status.as_str().into());
    }

    /// Gives the row another name of its machine.
    pub fn set_machine_label(&mut self, label: &str) {
        let label = self.exact.adopted(label.into());
        if let Some(Value::Object(source)) = self.members.get_mut("source") {
            source.insert("machineLabel".to_owned(), label);
        }
    }

    /// What names the Session, as it was stored.
    pub fn row_key(&self) -> Cow<'_, str> {
        self.text_of("rowKey")
    }

    pub fn source_fingerprint(&self) -> Cow<'_, str> {
        self.text_of("sourceFingerprint")
    }

    fn text_of(&self, name: &str) -> Cow<'_, str> {
        let text = self.members.get(name).and_then(Value::as_str);
        self.exact.stored(text.unwrap_or_default())
    }

    pub fn content_hash(&self) -> String {
        self.digest(&self.members)
    }

    /// The digest that the row has, or had, while it is active. The records of the turns of a Session name it.
    pub fn active_content_hash(&self) -> String {
        let mut active = self.members.clone();
        active.insert(STATUS.to_owned(), RowStatus::Active.as_str().into());
        self.digest(&active)
    }

    /// The text of the row after a change, with its digest at the end.
    pub fn to_json(&self) -> String {
        let mut row = self.members.clone();
        row.insert(CONTENT_HASH.to_owned(), self.content_hash().into());
        self.exact.spelled(&stringify(&Value::Object(row))).into_owned()
    }

    fn digest(&self, members: &Map<String, Value>) -> String {
        let text = canonical(&Value::Object(members.clone()));
        sha256_hex(&self.exact.spelled(&text))
    }
}
