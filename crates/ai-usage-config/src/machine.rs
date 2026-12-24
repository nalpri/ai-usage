//! The identity of this machine, which every stored Session and quota observation carries.

use serde_json::{Map, Value};

use crate::field::{Members, Parsed};

/// The document keeps what this version does not know.
#[derive(Clone, Debug, PartialEq)]
pub struct Machine {
    pub id: String,
    pub label: String,
    document: Map<String, Value>,
}

impl Machine {
    pub(crate) fn parse(document: Map<String, Value>) -> Parsed<Self> {
        let members = Members::of_document(&document);
        let id = members.required("id")?.text_that(|id| !id.is_empty())?;
        let label = members.required("label")?.text()?.to_owned();
        Ok(Self { id, label, document })
    }

    /// The whole file, with the members this version does not know.
    pub fn document(&self) -> &Map<String, Value> {
        &self.document
    }
}
