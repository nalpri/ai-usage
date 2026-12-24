//! A row as it is found in the store, and the same row after a change of one of its members.

use ai_usage_domain::json_input::ExactJson;
use ai_usage_domain::stored_row::RowStatus;
use ai_usage_store::json::{canonical, sha256_hex, stringify};
use ai_usage_store::text_order::TextOrder;
use ai_usage_store::usage_row::UsageRow;
use rusqlite::types::ValueRef;
use serde_json::{Map, Value};

use super::RowScope;

const CONTENT_HASH: &str = "contentHash";
const STATUS: &str = "status";

/// A stored row that keeps every rule. The others are left as they are: a later version may read them.
pub(super) struct Found {
    checked: UsageRow,
    /// The same JSON. Its digests stay right for a text that was cut inside a character.
    json: ExactJson,
}

/// The JSON of a row after a change, and the digest of its content.
pub(super) struct Changed {
    pub(super) json: String,
    pub(super) content_hash: String,
}

impl Found {
    pub(super) fn read(json: ValueRef<'_>, order: &TextOrder) -> Option<Self> {
        let text = json.as_str().ok()?;
        Some(Self {
            checked: UsageRow::parse(text, order)?,
            json: ExactJson::read(text).ok()?,
        })
    }

    /// Whether the row says itself that it is one of this machine and harness, with this status.
    pub(super) fn is_of(&self, scope: RowScope<'_>, status: RowStatus) -> bool {
        self.checked.status() == status.as_str()
            && self.is_from(&scope.machine.id)
            && self.source_text("harnessKey") == Some(scope.harness_key)
    }

    pub(super) fn is_from(&self, machine_id: &str) -> bool {
        self.checked.machine_id() == machine_id
    }

    pub(super) fn has_session(&self) -> bool {
        self.source_text("sourceSessionId").is_some()
    }

    pub(super) fn machine_label(&self) -> &str {
        self.source_text("machineLabel").unwrap_or_default()
    }

    /// The name of the machine as it stands beside the row.
    pub(super) fn machine_name(&self) -> String {
        self.checked.machine_name()
    }

    pub(super) fn with_status(&self, status: RowStatus) -> Changed {
        self.changed(|row| set_status(row, status))
    }

    pub(super) fn with_machine_label(&self, label: &str) -> Changed {
        self.changed(|row| set_machine_label(row, label))
    }

    /// The digest that this row has while it is active, which is what the record of its turns names.
    pub(super) fn active_hash(&self) -> String {
        self.with_status(RowStatus::Active).content_hash
    }

    /// The same digest under another name of the machine.
    pub(super) fn active_hash_labelled(&self, label: &str) -> String {
        self.changed(|row| {
            set_machine_label(row, label);
            set_status(row, RowStatus::Active);
        })
        .content_hash
    }

    fn source_text(&self, name: &str) -> Option<&str> {
        self.json.value().get("source")?.get(name)?.as_str()
    }

    /// The digest goes to the end, where the TypeScript application puts it. The other members keep their places.
    fn changed(&self, change: impl FnOnce(&mut Map<String, Value>)) -> Changed {
        let mut row = self.json.value().as_object().cloned().unwrap_or_default();
        row.shift_remove(CONTENT_HASH);
        change(&mut row);
        let mut row = Value::Object(row);
        let content_hash = sha256_hex(&self.json.spelled(&canonical(&row)));
        if let Some(members) = row.as_object_mut() {
            members.insert(CONTENT_HASH.to_owned(), content_hash.clone().into());
        }
        Changed {
            json: self.json.spelled(&stringify(&row)).into_owned(),
            content_hash,
        }
    }
}

fn set_status(row: &mut Map<String, Value>, status: RowStatus) {
    row.insert(STATUS.to_owned(), status.as_str().into());
}

fn set_machine_label(row: &mut Map<String, Value>, label: &str) {
    if let Some(Value::Object(source)) = row.get_mut("source") {
        source.insert("machineLabel".to_owned(), label.into());
    }
}
