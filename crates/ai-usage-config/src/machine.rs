//! The identity of this machine, which every stored Session and quota observation carries.

use serde_json::{Map, Value};
use uuid::Uuid;

use crate::field::{Members, Parsed};

/// The document keeps what this version does not know.
#[derive(Clone, Debug, PartialEq)]
pub struct Machine {
    pub id: String,
    pub label: String,
    document: Map<String, Value>,
}

impl Machine {
    /// A machine that is new to ai-usage, under the name of its host.
    pub(crate) fn new(host: &str) -> Self {
        let id = Uuid::new_v4().to_string();
        let label = if host.is_empty() { "This machine" } else { host }.to_owned();
        let mut document = Map::new();
        document.insert("id".to_owned(), Value::from(id.as_str()));
        document.insert("label".to_owned(), Value::from(label.as_str()));
        Self { id, label, document }
    }

    pub(crate) fn parse(document: Map<String, Value>) -> Parsed<Self> {
        let members = Members::of_document(&document);
        let id = members.required("id")?.text_that(|id| !id.is_empty())?;
        let label = members.required("label")?.text()?.to_owned();
        Ok(Self { id, label, document })
    }

    /// The same machine under another name.
    #[must_use]
    pub fn with_label(mut self, label: &str) -> Self {
        self.document.insert("label".to_owned(), Value::from(label));
        label.clone_into(&mut self.label);
        self
    }

    /// The whole file, with the members this version does not know.
    pub fn document(&self) -> &Map<String, Value> {
        &self.document
    }
}
