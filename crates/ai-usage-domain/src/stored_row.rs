//! The row of a Session as the store keeps it: with the machine it comes from, the key that names it for ever and a digest
//! that says whether something in it changed. The Rust counterpart of `packages/report-core/src/merge-bundle.ts`.

use serde::Serialize;
use serde::ser::{SerializeMap as _, Serializer};
use serde_json::{Map, Value, json};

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
    /// The row of this machine. Its RTK savings are left out: the store keeps them in a table of their own.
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
        if self.has_content_hash {
            to.serialize_entry(CONTENT_HASH, content_hash)?;
        }
        to.serialize_entry(STATUS, status)?;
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

/// The digest of a row that is stored already, whatever version of the application wrote it. The one it carries does not
/// count.
pub fn content_hash(stored: &Map<String, Value>) -> String {
    digest(&Value::Object(without_hash(stored)))
}

/// A stored row after a change.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rewritten {
    pub json: String,
    pub content_hash: String,
}

/// The stored row with another status.
pub fn with_status(stored: &Map<String, Value>, status: RowStatus) -> Rewritten {
    let mut row = without_hash(stored);
    row.insert(STATUS.to_owned(), status.as_str().into());
    rewritten(row)
}

/// The stored row under another name of its machine.
pub fn with_machine_label(stored: &Map<String, Value>, label: &str) -> Rewritten {
    let mut row = without_hash(stored);
    if let Some(Value::Object(source)) = row.get_mut("source") {
        source.insert("machineLabel".to_owned(), label.into());
    }
    rewritten(row)
}

/// The digest that the row has, or had, while it is active. The records of the turns of a Session name it.
pub fn active_content_hash(stored: &Map<String, Value>) -> String {
    let mut row = without_hash(stored);
    row.insert(STATUS.to_owned(), RowStatus::Active.as_str().into());
    digest(&Value::Object(row))
}

fn without_hash(stored: &Map<String, Value>) -> Map<String, Value> {
    let mut row = stored.clone();
    row.shift_remove(CONTENT_HASH);
    row
}

fn rewritten(mut row: Map<String, Value>) -> Rewritten {
    let content_hash = content_hash(&row);
    row.insert(CONTENT_HASH.to_owned(), content_hash.clone().into());
    Rewritten {
        json: stringify(&Value::Object(row)),
        content_hash,
    }
}
